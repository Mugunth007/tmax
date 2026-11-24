/**
 * @file reconnect-tui.test.ts
 * @description #301 — the REAL TUI client, launched in a pseudo-terminal against a live
 * daemon, survives a transient socket outage and gives up cleanly when the daemon is gone
 * for good. reconnect-ladder.test.ts covers the pure ladder and RemoteEditor.reconnect; this
 * file drives the client's own wiring: the poll that notices the dead socket, the banner over
 * the stale frame, passenger input, the cancel, exhaustion, the protocol-mismatch refusal, and
 * the re-attached frame.
 *
 * The outage is real: every client connection is destroyed and the daemon's socket PATH is
 * taken away for two seconds, then put back (the listening socket stays alive — only its name
 * is gone). So connects are refused and then succeed again, like a daemon that is restarting.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { renameSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
import { validateProtocolVersion } from "../../src/server/rpc/router.ts";
import { PROTOCOL_VERSION } from "../../src/server/rpc/types.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";

const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
const REPO = join(TUI, "../../..");
const COLS = 100;
const ROWS = 40;
const WIDE = { cols: 120, rows: 50 }; // a resize made DURING an outage
const MODE_LINE = "--NORMAL--";
const RECONNECTING = "reconnecting… (";
const DISCONNECTED = "daemon disconnected — press q or Esc to quit";

const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll PREDICATE until it holds; throws past the deadline (real timers, so: generous). */
async function waitFor(predicate: () => Promise<boolean> | boolean, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}

/** The status row of the LAST complete frame (a frame ends with its mode line). */
const lastFrameStatus = (text: string): string => {
  const parts = text.split(MODE_LINE);
  return parts.length >= 2 ? parts[parts.length - 2]! : "";
};

type FrameRow = {
  id: string;
  ready: boolean;
  clientType: string;
  terminalSize: { width: number; height: number } | null;
  cursorPosition: { line: number; column: number };
};

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;

describe("#301 the real TUI client across a socket outage", () => {
  let server: TmaxServer | undefined;
  let standInServer: Server | undefined;
  let sockPath: string;
  let isoHome: string;
  let tui: PTYHandle | undefined;
  let raw: string;
  let exitCode: number | null | undefined; // undefined = still running

  const text = (): string => stripAnsi(raw.slice(-60_000));

  /** The TUI's frame on the daemon: the only one that ever reported a terminal size. */
  const tuiFramesOf = (rows: FrameRow[]): FrameRow[] => rows.filter((f) => f.terminalSize !== null);

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i301-tui-home-"));
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("reconnect-tui"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    raw = "";
    tui = undefined;
    exitCode = undefined;
  });

  afterEach(async () => {
    // Never leave a listener, the socket path renamed, a client running, or HOME at a temp dir.
    if (tui) { try { tui.kill(); } catch { /* already gone */ } }
    tui = undefined;
    if (standInServer) { await new Promise<void>((resolve) => standInServer!.close(() => resolve())); standInServer = undefined; }
    try { renameSync(`${sockPath}.outage`, sockPath); } catch { /* not renamed */ }
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    rmSync(isoHome, { recursive: true, force: true });
  });

  const launch = (): void => {
    tui = spawnPty({
      command: process.execPath,
      args: [TUI, "-s", sockPath],
      cwd: REPO,
      env: { TMAX_SOCKET: sockPath, HOME: isoHome, TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647" },
      cols: COLS,
      rows: ROWS,
    });
    tui.onOutput((data) => { raw += data; });
    tui.onExit((code) => { exitCode = code; });
  };

  /**
   * A second client the TEST owns: reads the daemon's state without going through the TUI.
   * The outage kills it too, so ask for a fresh one afterwards.
   */
  const observer = async (): Promise<{ rpc: Rpc; bufferText: () => Promise<string>; frames: () => Promise<FrameRow[]> }> => {
    const remote = new RemoteEditor(sockPath);
    await remote.start();
    // Bound: sendRequest is a method (it reads this.socket), so it cannot be lifted off.
    const inner = remote as unknown as { sendRequest: Rpc };
    const rpc: Rpc = (method, params) => inner.sendRequest(method, params);
    return {
      rpc,
      // The eval RPC answers with the value itself.
      bufferText: async () => String(await rpc("eval", { code: "(buffer-text)" })),
      frames: async () => (await rpc("frames", {})) as FrameRow[],
    };
  };

  /** The outage: the name goes first, then every live connection is destroyed. */
  const cutTheSocket = (): void => {
    renameSync(sockPath, `${sockPath}.outage`);
    const anyServer = server as unknown as { clients: Map<string, { socket: { destroy(): void } }> };
    for (const client of anyServer.clients.values()) client.socket.destroy();
  };

  /** Launch the client, then wait until it has drawn its first frame and the daemon has
   *  its (sized) frame. */
  const launchUntilSized = async (obs: { frames: () => Promise<FrameRow[]> }): Promise<FrameRow> => {
    launch();
    await waitFor(() => text().includes(MODE_LINE), "the first frame", 20_000);
    await waitFor(async () => tuiFramesOf(await obs.frames()).length === 1, "the client's sized frame", 10_000);
    return tuiFramesOf(await obs.frames())[0]!;
  };

  /**
   * Type `ihello<Esc>` until it shows in the daemon's buffer, and return once exactly one
   * copy is there. The client draws its first frame BEFORE it switches the terminal to raw
   * mode and attaches its key listener, so keys typed in the first milliseconds are dropped
   * (a known limitation, outside this issue). Buffer TEXT is the witness: it is shared by
   * every client of the daemon, unlike frame-scoped state such as the cursor, and unlike a
   * render counter — an idle client repaints on every poll (#347).
   */
  const typeHelloUntilItShows = async (obs: { bufferText: () => Promise<string> }): Promise<void> => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      tui!.write("ihello\x1b");
      const arrived = await waitFor(async () => (await obs.bufferText()).startsWith("hello"), "typed text to reach the daemon", 1_500)
        .then(() => true, () => false);
      if (!arrived) continue; // dropped during startup: type again
      // A copy that was delayed rather than dropped would arrive now. It must not have.
      await sleep(300);
      expect(await obs.bufferText()).toBe("hello");
      return;
    }
    throw new Error("the client's key loop never came alive");
  };

  test("a 2-second outage: the banner shows over the stale frame and survives a resize, input is swallowed, then the client re-attaches and everything resumes", async () => {
    const before = await observer();
    const firstFrame = await launchUntilSized(before);

    // Input reaches the daemon through the real client before the outage.
    await typeHelloUntilItShows(before);

    const outageStart = Date.now();
    cutTheSocket();
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    // The stale frame is still on screen under the banner.
    expect(text()).toContain("hello");
    // A passenger key during the outage reaches nothing. (It also redraws the banner; let
    // that frame land before the resize below, so the resize has the screen to itself.)
    const beforeKey = raw.length;
    tui!.write("x");
    await waitFor(() => raw.length > beforeKey, "the passenger key's redraw", 5_000);
    await sleep(150);
    // A terminal resize during the outage redraws — and the FIRST frame it draws still
    // carries the banner: the ladder owns the screen while it runs. (A later ladder tick
    // would put the banner back by itself, so it is that first frame that is asserted.)
    const atResize = raw.length;
    tui!.resize(WIDE.cols, WIDE.rows);
    await waitFor(() => stripAnsi(raw.slice(atResize)).includes(MODE_LINE), "a frame after the resize", 5_000);
    const sinceResize = stripAnsi(raw.slice(atResize));
    expect(sinceResize.slice(0, sinceResize.indexOf(MODE_LINE))).toContain("reconnecting");
    await sleep(Math.max(0, 2_200 - (Date.now() - outageStart)));
    renameSync(`${sockPath}.outage`, sockPath);

    // Recovery: the re-attached client is a NEW frame, sized (to the NEW terminal size) and
    // ready — the startup lifecycle repeated for it — and the daemon dropped the dead one.
    const after = await observer();
    await waitFor(async () => {
      const frames = tuiFramesOf(await after.frames());
      return frames.length === 1 && frames[0]!.ready && frames[0]!.id !== firstFrame.id;
    }, "the re-attached frame (new id, ready)", 20_000);
    expect(tuiFramesOf(await after.frames())[0]!.terminalSize).toEqual({ width: WIDE.cols, height: WIDE.rows });

    // Recovery is complete only when the banner clears ON THE CLIENT: the daemon marks the
    // new frame ready while the client is still inside its last attempt, and keys typed
    // under the banner are passenger input by design. So wait for the banner, then type.
    await waitFor(() => !lastFrameStatus(text()).includes("reconnecting"), "the banner to clear", 10_000);
    // Input works again through the new socket, and the swallowed key never arrived.
    tui!.write("Aworld\x1b");
    await waitFor(async () => (await after.bufferText()).startsWith("helloworld"), "input after recovery", 10_000);
    // The poll is alive again: a change made by ANOTHER client shows up on this screen.
    await after.rpc("eval", { code: '(progn (cursor-move 0 0) (buffer-insert "POLLED-"))' });
    await waitFor(() => text().includes("POLLED-helloworld"), "another client's change to appear", 5_000);
    expect(exitCode).toBeUndefined(); // the client is still running
  }, 60_000);

  test("daemon gone for good: q during the ladder cancels it, shows the disconnected banner, and q again quits", async () => {
    await launchUntilSized(await observer());
    cutTheSocket(); // the name does not come back
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    tui!.write("q"); // cancel the ladder
    await waitFor(() => text().includes(DISCONNECTED), "the disconnected banner", 8_000);
    expect(exitCode).toBeUndefined(); // cancel is not quit
    tui!.write("q"); // quit
    await waitFor(() => exitCode !== undefined, "the client to quit", 8_000);
    expect(exitCode).toBe(0);
  }, 60_000);

  test("daemon gone for good: the ladder runs its full 30 seconds, then the disconnected banner shows and q quits", async () => {
    await launchUntilSized(await observer());
    const cutAt = Date.now();
    cutTheSocket();
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    expect(text()).not.toContain(DISCONNECTED); // not permanent yet
    await waitFor(() => text().includes(DISCONNECTED), "the disconnected banner after exhaustion", 45_000);
    expect(Date.now() - cutAt).toBeGreaterThanOrEqual(29_000);
    expect(exitCode).toBeUndefined(); // permanent is a banner, not a quit
    tui!.write("q");
    await waitFor(() => exitCode !== undefined, "the client to quit", 8_000);
    expect(exitCode).toBe(0);
  }, 90_000);

  /**
   * A stand-in daemon. It first captures what the REAL daemon answered a fresh client (the
   * handshake reply and a state), then takes the real daemon's place and replays those
   * answers. `hold` names a method whose FIRST request goes unanswered: the client stays
   * inside that await and `held` resolves once it is there (later ones are answered, so the
   * re-attach is not held up too) — which is how a test puts the client in a
   * CHOSEN moment of its startup instead of racing for it. `refusing` makes the stand-in
   * behave like a daemon that is restarting: connections are dropped, nothing answers.
   * `silent` is a daemon that is WEDGED: it accepts every connection and answers nothing.
   */
  type StandIn = {
    held: Promise<void>;
    /** The method of every request received, in order. */
    requests: string[];
    connectFrames: number;
    refusing: boolean;
    refuseWithMismatch: boolean;
    /** Wedged: every connection is accepted and nothing is answered. */
    silent: boolean;
    /** Connections accepted while wedged — one per reconnect attempt. */
    acceptedWhileSilent: number;
    /** Every live connection dies; the listener stays. */
    cut: () => void;
    /** Connections currently open to the stand-in. */
    openConnections: () => number;
  };

  const startStandIn = async (hold?: string): Promise<StandIn> => {
    const seeded = await observer();
    const connectResult = await seeded.rpc("connect-frame", { clientType: "tui", clientName: "tmax-tui", clientCwd: REPO });
    const stateResult = await seeded.rpc("render-state", { frameId: (connectResult as { frameId: string }).frameId });
    await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.();
    server = undefined;

    const live = new Set<Socket>();
    let releaseHeld = (): void => {};
    let heldOnce = false;
    const standIn: StandIn = {
      held: new Promise<void>((resolve) => { releaseHeld = resolve; }),
      requests: [],
      connectFrames: 0,
      refusing: false,
      refuseWithMismatch: false,
      silent: false,
      acceptedWhileSilent: 0,
      cut: () => { for (const socket of live) socket.destroy(); },
      openConnections: () => live.size,
    };
    standInServer = createServer((socket) => {
      if (standIn.refusing) { socket.destroy(); return; } // a daemon that is restarting
      live.add(socket);
      socket.on("close", () => live.delete(socket));
      if (standIn.silent) { standIn.acceptedWhileSilent++; return; } // wedged: accepts, never answers
      let buffer = "";
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          let request: { id?: number | string; method?: string } | undefined;
          try { request = JSON.parse(line); } catch { continue; }
          const method = String(request?.method);
          standIn.requests.push(method);
          if (method === hold && !heldOnce) { heldOnce = true; releaseHeld(); continue; } // ONE reply withheld
          const reply = (result: unknown): void => {
            socket.write(JSON.stringify({ jsonrpc: "2.0", id: request!.id, result }) + "\n");
          };
          if (method === "connect-frame") {
            standIn.connectFrames++;
            if (standIn.refuseWithMismatch) {
              // Exactly what the real gate sends: the daemon's own validator.
              const refusal = validateProtocolVersion({ ...request, protocolVersion: PROTOCOL_VERSION + 1 } as never);
              if (refusal) socket.write(JSON.stringify(refusal) + "\n");
              continue;
            }
            reply(connectResult);
          } else if (method === "render-state" || method === "keypress") {
            // As the real daemon does: these answer with a state. (Answering {ok: true}
            // hands the client a state with no cursor, and its renderer dies on it.)
            reply(stateResult);
          } else {
            reply({ ok: true });
          }
        }
      });
    });
    await new Promise<void>((resolve) => standInServer!.listen(sockPath, () => resolve()));
    return standIn;
  };

  // The client's startup has two halves, and each awaits the daemon: the handshake (connect,
  // connect-frame, render-state) and then three startup events. The poll loop and the key
  // loop exist only after both, so a socket loss in either half used to end the client.
  for (const [held, where] of [
    ["render-state", "inside its handshake"],
    ["client-event", "inside its first startup event"],
  ] as const) {
    test(`a socket loss while the client is ${where} is survived`, async () => {
      const standIn = await startStandIn(held);
      launch();
      await standIn.held;
      // The daemon "restarts": from now on nothing answers, and the live connection dies.
      standIn.refusing = true;
      standIn.cut();
      await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
      expect(exitCode).toBeUndefined(); // neither "Fatal error" nor "Cannot connect"
      standIn.refusing = false;
      // Until now the screen was blank except for the banner (no state yet, so no mode line).
      // Recovery is a REAL frame that carries no banner.
      await waitFor(() => text().includes(MODE_LINE) && !lastFrameStatus(text()).includes("reconnecting"), "a real frame without a banner", 20_000);
      expect(standIn.connectFrames).toBe(2); // the first handshake, then exactly one re-attach
      tui!.write("ihello\x1b");
      await waitFor(() => standIn.requests.includes("keypress"), "input to be forwarded again", 10_000);
      expect(exitCode).toBeUndefined();
    }, 60_000);
  }

  test("a daemon that accepts the connection and never answers: no single attempt eats the ladder's budget — the banner shows, retries continue, the client is not given up, and it recovers when the daemon answers again", async () => {
    const standIn = await startStandIn();
    launch();
    await waitFor(() => text().includes(MODE_LINE), "the first frame", 20_000);
    // The daemon wedges: from now on it accepts every connection and answers nothing, and
    // the live connection dies. The first attempt then hangs inside its handshake.
    standIn.silent = true;
    standIn.cut();
    // Without a deadline on an attempt this hang lasted the ladder's whole 30 seconds (one
    // request timeout): no banner, no retry, then "daemon disconnected".
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    await sleep(5_000);
    expect(standIn.acceptedWhileSilent).toBeGreaterThanOrEqual(2); // it kept trying
    // …and each abandoned attempt took its socket with it: only the attempt in flight
    // is open, not one lingering connection (and half-made frame) per retry.
    expect(standIn.openConnections()).toBeLessThanOrEqual(1);
    expect(text()).not.toContain(DISCONNECTED); // and is not given up yet
    expect(exitCode).toBeUndefined();
    // The daemon unwedges.
    standIn.silent = false;
    await waitFor(() => !lastFrameStatus(text()).includes("reconnecting"), "a frame without a banner", 20_000);
    const attempts = standIn.acceptedWhileSilent;
    await sleep(1_000);
    expect(standIn.acceptedWhileSilent).toBe(attempts); // recovery ends the trying
    expect(exitCode).toBeUndefined();
  }, 60_000);

  test("a daemon that refuses the re-attach with a protocol mismatch is PERMANENT at once: no retry, the banner names it, q quits", async () => {
    const standIn = await startStandIn();
    launch();
    await waitFor(() => text().includes(MODE_LINE), "the first frame", 20_000);
    standIn.refuseWithMismatch = true;
    standIn.cut();
    await waitFor(() => /protocol_mismatch|protocol version mismatch/i.test(text()), "the mismatch banner", 12_000);
    // Permanent at once: the refusal came on the ladder's first attempt, before any tick.
    expect(text()).not.toContain(RECONNECTING);
    expect(exitCode).toBeUndefined();
    await sleep(3_000); // a retry loop would have made several more attempts by now
    expect(standIn.connectFrames).toBe(2); // the first handshake + the one refused re-attach
    tui!.write("q");
    await waitFor(() => exitCode !== undefined, "the client to quit", 8_000);
    expect(exitCode).toBe(0);
  }, 60_000);
});
