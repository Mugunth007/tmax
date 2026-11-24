import { defaultSocketPath } from '../core/socket-path.ts';import { Socket } from "net";
import { userInfo } from "os";
import { jsonToEditorState } from "../server/serialize.ts";
import { PROTOCOL_VERSION } from "../server/rpc/types.ts";
import type { EditorState } from "../core/contracts/editor.ts";

const REQUEST_TIMEOUT_MS = 30_000;

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RemoteEditor {
  private socket: Socket | null = null;
  private socketPath: string;
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();
  private responseBuffer = "";
  /** The last state received from the daemon. UNSET until the first render-state reply
   *  arrives (#301): the socket can be lost mid-handshake, before any state exists. Ask
   *  `hasState` first; the TUI shows a blank screen with a banner until there is one. */
  private cachedState!: EditorState;
  /** Last `bufferRevision` seen from the daemon (issue #46). The TUI's 200ms
   *  poll diffs this instead of `JSON.stringify`-ing the whole state — O(1). */
  private _lastBufferRevision = 0;
  /** #318: last `transientRevision` (the display-layer counter) — the
   *  caller compares BOTH counters independently; a render fires when
   *  EITHER changes. (The segment itself rides the EditorState now —
   *  jsonToEditorState maps it; no parallel cache.) */
  private _lastTransientRevision = -1;
  private _frameId: string | null = null;
  private _clientId: string | null = null;
  private workspaceId?: string;
  private _everConnected = false;

  constructor(socketPath?: string, workspaceId?: string) {
    this.socketPath = socketPath || defaultSocketPath();
    this.workspaceId = workspaceId;
  }

  /** #301: has the daemon been reached — a connection made — at any point? A connection
   *  that was made and then lost, before or after the handshake's reply, is the transient
   *  loss the ladder exists for. Only a daemon that was never reached is fatal. */
  get everConnected(): boolean {
    return this._everConnected;
  }

  /** Has the daemon sent a state yet? False until the handshake's render-state reply. */
  get hasState(): boolean {
    return this.cachedState !== undefined;
  }

  /** The most recent daemon-side buffer revision (issue #46). O(1) change
   *  signal for the TUI poll loop. */
  get lastBufferRevision(): number {
    return this._lastBufferRevision;
  }

  /** #318: the transient (display-layer) revision — O(1) pair member. */
  get lastTransientRevision(): number {
    return this._lastTransientRevision;
  }

  async start(): Promise<void> {
    await this.connect();
    // Register as a new frame
    const frameResult = await this.sendRequest("connect-frame", {
      clientType: "tui",
      clientName: "tmax-tui",
      // #298: the client's launch directory — the daemon records it so fikra
      // threads resolve their project root from the CLIENT'S context, not the
      // daemon cwd.
      clientCwd: process.cwd(),
      ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
    });
    this._clientId = frameResult.clientId ?? null;
    this._frameId = frameResult.frameId;
    // Get initial state for our frame
    const stateJson = await this.sendRequest("render-state", { frameId: this._frameId });
    this.applyStateJson(stateJson as Record<string, unknown>);
  }

  /**
   * #301: re-attach to a STILL-RUNNING daemon after transient socket loss.
   * The client becomes a NEW frame (the server deletes client frames on
   * disconnect — the existing contract) and the view is reconstructed from
   * the daemon's CURRENT state (full fetch — no delta assumptions).
   * The new frame knows nothing about the terminal: it is served the
   * 22-row default and stays "not-ready" until the startup lifecycle is
   * repeated for it. TERMINAL_SIZE (the TUI's) triggers exactly that — the
   * two size-bearing startup events — before the state is fetched.
   * Throws `PROTOCOL_MISMATCH` when a successful connect yields a version
   * mismatch (permanent per the spec — no retry loop).
   */
  async reconnect(opts: { terminalSize?: { width: number; height: number } } = {}): Promise<EditorState> {
    if (this.socket) return this.cachedState; // already connected
    await this.connect();
    const frameResult = await this.sendRequest("connect-frame", {
      clientType: "tui",
      clientName: "tmax-tui",
      clientCwd: process.cwd(),
      ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
    });
    if (frameResult.protocolVersion && frameResult.protocolVersion !== PROTOCOL_VERSION) {
      // Permanent: a successful connect with a mismatched daemon — banner
      // names it; the ladder must NOT keep retrying.
      const err = new Error(`protocol version mismatch: client ${PROTOCOL_VERSION}, daemon ${String(frameResult.protocolVersion)}`) as Error & { code?: string };
      err.code = "PROTOCOL_MISMATCH";
      throw err;
    }
    this._clientId = frameResult.clientId ?? null;
    this._frameId = frameResult.frameId;
    if (opts.terminalSize) {
      // The daemon only folds these into the new frame's record: its
      // terminal size, and ready = first-render seen + raw mode ready.
      await this.sendEvent("first-render", { terminalSize: opts.terminalSize });
      await this.sendEvent("raw-mode-ready", { terminalSize: opts.terminalSize });
    }
    const stateJson = await this.sendRequest("render-state", { frameId: this._frameId });
    this.applyStateJson(stateJson as Record<string, unknown>);
    return this.cachedState;
  }

  get frameId(): string | null {
    return this._frameId;
  }

  get clientId(): string | null {
    return this._clientId;
  }

  /** False once the daemon socket has dropped (close/error) — the TUI checks
   *  this to render a disconnect banner and quit locally instead of freezing.
   *  BUG-36 / #54. */
  get isConnected(): boolean {
    return this.socket !== null;
  }

  /** #301: tear down the current connection. Used when a reconnect attempt
   *  exceeds its deadline — a daemon that accepted the connection and never
   *  answered must not keep the socket (and a half-made frame on the daemon
   *  side) once the attempt is abandoned. Every pending request then rejects
   *  through the normal lost-socket path. */
  abort(): void {
    this.socket?.destroy();
  }

  async sendEvent(event: string, params: Record<string, unknown> = {}): Promise<void> {
    await this.sendRequest("client-event", {
      event,
      clientId: this._clientId,
      frameId: this._frameId,
      clientType: "tui",
      clientName: "tmax-tui",
      ...params,
    });
  }

  async handleKey(key: string): Promise<EditorState> {
    const json = await this.sendRequest("keypress", { key, frameId: this._frameId });
    if (json.quitSignal) {
      throw new Error("EDITOR_QUIT_SIGNAL");
    }
    this.applyStateJson(json as Record<string, unknown>);
    return this.cachedState;
  }

  getEditorState(): EditorState {
    return this.cachedState;
  }

  async refreshState(): Promise<EditorState> {
    const stateJson = await this.sendRequest("render-state", { frameId: this._frameId });
    this.applyStateJson(stateJson as Record<string, unknown>);
    return this.cachedState;
  }

  /** Build the cached EditorState from a render-state response and record the
   *  daemon-side `bufferRevision` for O(1) poll change detection (issue #46). */
  private applyStateJson(stateJson: Record<string, unknown>): void {
    this.cachedState = jsonToEditorState(stateJson);
    const rev = stateJson.bufferRevision;
    this._lastBufferRevision = typeof rev === "number" ? rev : this._lastBufferRevision;
    const trev = (stateJson as { transientRevision?: unknown }).transientRevision;
    this._lastTransientRevision = typeof trev === "number" ? trev : this._lastTransientRevision;
  }

  updateTerminalSize(_width: number, _height: number): void {
    // No-op for remote — daemon manages its own terminal size
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      this.socket = socket;
      // #301 (gate r3): a fresh socket starts a fresh response stream — a
      // fragment from a mid-line socket death must NOT merge with the new
      // socket's first response (the parse failure silently dropped the
      // connect-frame reply and the re-attach hung to its 30s timeout).
      this.responseBuffer = "";
      socket.on("data", (data: Buffer) => this.onData(data));
      // Null the socket on close/error so later sendRequest calls fail FAST via
      // the !this.socket guard (was: wrote to the dead socket and waited 30s).
      // Identity-guard: only null if this is still the active socket, so a stale
      // close/error cannot clobber a newer reconnect. BUG-36 / #54.
      const onLost = (reason: Error): void => {
        if (this.socket === socket) this.socket = null;
        this.rejectAllPending(reason);
      };
      socket.on("close", () => onLost(new Error("Socket closed")));
      socket.on("error", (err) => onLost(err));
      socket.connect(this.socketPath, () => { this._everConnected = true; resolve(); });
      // Reject connect on error before connection established
      socket.once("error", reject);
    });
  }

  private rejectAllPending(reason: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(reason);
      this.pending.delete(id);
    }
  }

  private onData(data: Buffer): void {
    this.responseBuffer += data.toString();

    let newline = this.responseBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.responseBuffer.slice(0, newline).trim();
      this.responseBuffer = this.responseBuffer.slice(newline + 1);
      newline = this.responseBuffer.indexOf("\n");
      if (!line) continue;

      try {
        const response = JSON.parse(line);
        const pending = this.pending.get(response.id);
        if (!pending) continue;

        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        if (response.error) {
          // #301: the daemon's protocol gate refuses mismatched clients with
          // -32600 + data.kind='protocol_mismatch' — flatten would hide it,
          // and the reconnect ladder would retry a PERMANENT failure for its
          // full 30s. Tag the typed code so reconnect() exits immediately.
          const rpcErr = new Error(`${response.error.code}: ${response.error.message}`) as Error & { code?: string };
          const data = (response.error as { data?: { kind?: string } }).data;
          if (response.error.code === -32600 && data?.kind === "protocol_mismatch") {
            rpcErr.code = "PROTOCOL_MISMATCH";
          }
          pending.reject(rpcErr);
        } else {
          pending.resolve(response.result);
        }
      } catch {
        // Ignore malformed complete response lines.
      }
    }
  }

  private sendRequest(method: string, params: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.socket) {
        reject(new Error("Not connected"));
        return;
      }

      const id = ++this.requestId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Request timeout: ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params, protocolVersion: PROTOCOL_VERSION }) + "\n");
    });
  }
}
