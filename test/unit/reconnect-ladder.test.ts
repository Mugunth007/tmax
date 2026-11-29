/**
 * @file reconnect-ladder.test.ts
 * @description #301 — the client reconnect ladder + RemoteEditor.reconnect.
 * Ladder scheduling/cancel/exhaustion with injected timers (deterministic);
 * the live reconnect against a real daemon (socket force-killed mid-stream,
 * re-attach as a NEW frame, state re-sync); the version-mismatch permanent
 * path against a stub daemon.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReconnectLadder, reconnectDelayMs, RECONNECT_TOTAL_MS, RECONNECT_ATTEMPT_DEADLINE_MS, withAttemptDeadline, fitBanner } from "../../src/client/reconnect.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";

describe("#301 ladder scheduling (injected timers)", () => {
  test("delay schedule: 250, 500, 1s, then 2s flat", () => {
    expect(reconnectDelayMs(0)).toBe(250);
    expect(reconnectDelayMs(1)).toBe(500);
    expect(reconnectDelayMs(2)).toBe(1000);
    expect(reconnectDelayMs(3)).toBe(2000);
    expect(reconnectDelayMs(4)).toBe(2000);
    expect(reconnectDelayMs(50)).toBe(2000);
  });
});

describe("#301 the schedule the ladder actually uses (injected timers)", () => {
  const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

  /** A deterministic clock. Timers are recorded and never run by themselves; `advance` fires
   *  every timer due before the target time, earliest first, and lets the promise handlers run
   *  between two timers — as the event loop would. */
  class FakeClock {
    now = 0;
    cleared: number[] = [];
    private seq = 0;
    private timers: { id: number; fn: () => void; at: number }[] = [];
    setTimeoutFn = (fn: () => void, ms: number): unknown => {
      const id = ++this.seq;
      this.timers.push({ id, fn, at: this.now + ms });
      return id;
    };
    clearTimeoutFn = (handle: unknown): void => { this.cleared.push(handle as number); };
    opts = () => ({ setTimeoutFn: this.setTimeoutFn, clearTimeoutFn: this.clearTimeoutFn });
    /** Timers still armed (not fired, not cleared). */
    get live(): number { return this.timers.filter((t) => !this.cleared.includes(t.id)).length; }
    async advance(ms: number): Promise<void> {
      const target = this.now + ms;
      for (;;) {
        this.timers = this.timers.filter((t) => !this.cleared.includes(t.id));
        this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const next = this.timers[0];
        if (!next || next.at > target) break;
        this.timers.shift();
        this.now = next.at;
        next.fn();
        await settle();
      }
      this.now = target;
    }
  }

  type Attempt = "refused" | "hang" | { refuseTimes: number; succeedAt: number };

  /** A ladder on CLOCK whose attempts behave as ATTEMPT says. Records what happened, with the time. */
  function ladderOn(clock: FakeClock, attempt: Attempt) {
    const events: string[] = [];
    const attempts: number[] = [];
    let settleHang: ((v: void) => void) | undefined;
    let failHang: ((e: Error) => void) | undefined;
    const run = (): ReturnType<typeof runReconnectLadder> => runReconnectLadder({
      onTick: (elapsed) => events.push(`tick ${elapsed} @${clock.now}`),
      attempt: () => {
        attempts.push(clock.now);
        const refused = (): Promise<void> => Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
        if (attempt === "refused") return refused();
        if (attempt === "hang") return new Promise<void>((resolve, reject) => { settleHang = resolve; failHang = reject; });
        return attempts.length <= attempt.refuseTimes ? refused() : Promise.resolve();
      },
      onSuccess: () => events.push(`success @${clock.now}`),
      onExhausted: () => events.push(`exhausted @${clock.now}`),
    }, clock.opts());
    const handle = run();
    return {
      events, attempts, handle,
      settleHang: () => settleHang?.(),
      failHang: () => failHang?.(new Error("late failure")),
    };
  }

  /** `tick N @N000` for N = 1 … 29: every elapsed second, ticked once, at that second. */
  const everySecond = (): string[] => Array.from({ length: 29 }, (_, i) => `tick ${i + 1} @${(i + 1) * 1000}`);

  test("the backoff the ladder schedules: attempts begin at 0.25 s, 0.75 s, 1.75 s, then every 2 s", async () => {
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "refused");
    await clock.advance(6000);
    expect(ladder.attempts).toEqual([250, 750, 1750, 3750, 5750]);
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/exhausted|success/));
  });

  test("red first (grading round 1): the banner is ticked once per elapsed second, AT that second — whatever the attempts do", async () => {
    // Every connect is refused the moment it begins. The attempts' own rhythm (every 2 s)
    // must not shape the banner: its clock is its own.
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "refused");
    await clock.advance(30_000);
    expect(ladder.events.filter((e) => e.startsWith("tick"))).toEqual(everySecond());
  });

  test("red first (grading round 1): a refused connect gives up AT 30 seconds — not one backoff later", async () => {
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "refused");
    await clock.advance(29_999);
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/exhausted|success/));
    await clock.advance(1);
    expect(ladder.events).toContain("exhausted @30000");
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/success/));
    // The last attempt began at 29.75 s: seventeen in all, none after the limit.
    expect(ladder.attempts).toHaveLength(17);
    expect(ladder.attempts.at(-1)).toBe(29_750);
    expect(ladder.handle.running).toBe(false);
  });

  test("red first (grading round 1): a hanging attempt delays neither the banner nor the limit, and its late success is nothing", async () => {
    // A daemon that accepts the connection and never answers: the first attempt hangs
    // (the TUI gives an attempt 2 s; the ladder itself does not know that).
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "hang");
    await clock.advance(30_000);
    expect(ladder.events.filter((e) => e.startsWith("tick"))).toEqual(everySecond());
    expect(ladder.events).toContain("exhausted @30000");
    expect(ladder.attempts).toEqual([250]);
    ladder.settleHang(); // the daemon answers after the client has given up
    await settle();
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/success/));
    expect(ladder.handle.running).toBe(false);
  });

  test("red first (grading round 1): an attempt that begins before the limit and succeeds after it is NOT a success", async () => {
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "hang");
    await clock.advance(29_900);
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/exhausted/));
    await clock.advance(100);
    expect(ladder.events).toContain("exhausted @30000");
    ladder.settleHang();
    await settle();
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/success/));
  });

  test("ECONNREFUSED-class failures take the NEXT step — never immediate permanent; then a success ends the ladder and leaves no timer behind", async () => {
    const clock = new FakeClock();
    const ladder = ladderOn(clock, { refuseTimes: 2, succeedAt: 1750 });
    await clock.advance(1750);
    expect(ladder.attempts).toEqual([250, 750, 1750]);
    expect(ladder.events).toContain("success @1750");
    expect(ladder.events).not.toContainEqual(expect.stringMatching(/exhausted/));
    expect(ladder.handle.running).toBe(false);
    // Nothing ticks afterwards, the limit never fires, and no timer stays armed.
    const before = ladder.events.length;
    await clock.advance(120_000);
    expect(ladder.events.slice(before)).toEqual([]);
    expect(clock.live).toBe(0);
  });

  test("q/Esc cancel: no further attempts, no ticks, no terminal events, no timer left behind", async () => {
    const clock = new FakeClock();
    const ladder = ladderOn(clock, "refused");
    await clock.advance(250); // the first attempt began and was refused
    expect(ladder.attempts).toEqual([250]);
    ladder.handle.cancel(); // the user pressed q
    const before = ladder.events.length;
    await clock.advance(60_000);
    expect(ladder.attempts).toEqual([250]); // no further attempts after cancel
    expect(ladder.events.slice(before)).toEqual([]); // cancelled ≠ exhausted; no ticks either
    expect(ladder.handle.running).toBe(false);
    expect(clock.live).toBe(0);
  });
});

describe("#301 the banner in a narrow terminal", () => {
  test("red first (grading round 2): a one-column terminal still shows the banner — its first character, never nothing", () => {
    // The client swallows every key while the banner is up: a banner that is cut to nothing
    // would leave a silent, deaf client.
    expect(fitBanner("reconnecting… (3s/30s)", 1)).toBe("r");
    expect(fitBanner("daemon disconnected — press q or Esc to quit", 1)).toBe("d");
    expect(fitBanner("reconnecting…", 0)).toBe("");
  });

  test("guard: a banner that fits is shown whole; a longer one is cut to leave the last cell free", () => {
    expect(fitBanner("reconnecting…", 40)).toBe("reconnecting…");
    expect(fitBanner("x".repeat(50), 40)).toBe("x".repeat(39));
    expect(fitBanner("x".repeat(39), 40)).toBe("x".repeat(39));
  });
});

describe("#301 attempt deadline (a daemon that accepts and never answers)", () => {
  test("the deadline leaves a slow-but-healthy daemon its time, and keeps the banner moving", () => {
    // A handshake under heavy load can take a few hundred ms: abandoning one too
    // eagerly would tear down good connections and start again. Too long a deadline
    // and the banner stops moving, which is the defect the deadline exists for.
    expect(RECONNECT_ATTEMPT_DEADLINE_MS).toBeGreaterThanOrEqual(1_000);
    expect(RECONNECT_ATTEMPT_DEADLINE_MS).toBeLessThanOrEqual(5_000);
  });

  test("an attempt that settles in time resolves with its own value; the deadline never fires", async () => {
    let torn = 0;
    const value = await withAttemptDeadline(async () => "re-attached", () => { torn++; }, 20);
    expect(value).toBe("re-attached");
    await new Promise((r) => setTimeout(r, 40));
    expect(torn).toBe(0);
  });

  test("an attempt that fails in time rejects with ITS error, not the deadline's", async () => {
    let torn = 0;
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await expect(withAttemptDeadline(async () => { throw refused; }, () => { torn++; }, 20)).rejects.toBe(refused);
    await new Promise((r) => setTimeout(r, 40));
    expect(torn).toBe(0);
  });

  test("an attempt that hangs is abandoned at the deadline: its socket is torn down once, the error is typed, and a late success is ignored", async () => {
    let torn = 0;
    let settle!: (v: string) => void;
    const hang = new Promise<string>((resolve) => { settle = resolve; });
    const started = Date.now();
    const error = await withAttemptDeadline(() => hang, () => { torn++; }, 20).then(
      () => { throw new Error("a hanging attempt must not resolve"); },
      (e: unknown) => e as Error & { code?: string },
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
    expect(error.code).toBe("ATTEMPT_DEADLINE");
    expect(torn).toBe(1);
    settle("too late");
    await new Promise((r) => setTimeout(r, 10));
    expect(torn).toBe(1); // nothing else happens afterwards
  });
});

describe("#301 RemoteEditor.reconnect (live daemon)", () => {
  let server: TmaxServer;
  let sockPath: string;
  let isoHome: string;

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i301-home-"));
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("reconnect"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
  });
  afterEach(async () => {
    await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.();
    rmSync(isoHome, { recursive: true, force: true });
  });

  test("socket killed mid-stream → reconnect re-attaches as a NEW frame and re-syncs state", async () => {
    const remote = new RemoteEditor(sockPath);
    await remote.start();
    const frame1 = remote.frameId;
    expect(frame1).toBeTruthy();

    // The outage: the daemon force-closes the client's socket (the
    // transient-loss shape — daemon STAYS running and listening).
    const anyServer = server as unknown as { clients: Map<string, { socket: Socket }> };
    for (const c of anyServer.clients.values()) c.socket.destroy();
    await new Promise((r) => setTimeout(r, 200));
    expect(remote.isConnected).toBe(false);

    const state = await remote.reconnect();
    expect(remote.isConnected).toBe(true);
    expect(remote.frameId).toBeTruthy();
    expect(remote.frameId).not.toBe(frame1); // NEW frame (existing contract)
    expect(state).toBeDefined();
    // Streaming resumes: a refresh round-trips on the new socket.
    const again = await remote.refreshState();
    expect(again).toBeDefined();
  });

  test("mid-line socket death does not poison the reconnect (stale fragment cleared)", async () => {
    const remote = new RemoteEditor(sockPath);
    await remote.start();
    // Simulate a mid-line death: inject a partial response fragment into
    // the buffer, then kill the socket (the daemon stays alive).
    const anyRemote = remote as unknown as { responseBuffer: string; socket: { destroy(): void } | null };
    anyRemote.responseBuffer = '{"jsonrpc":"2.0","id":99,"result":{"partial":';
    anyRemote.socket?.destroy();
    await new Promise((r) => setTimeout(r, 150));
    expect(remote.isConnected).toBe(false);
    // The reconnect must survive the stale fragment and re-attach cleanly.
    const state = await remote.reconnect();
    expect(remote.isConnected).toBe(true);
    expect(state).toBeDefined();
    const again = await remote.refreshState();
    expect(again).toBeDefined();
  });

  test("the re-attached frame is told its terminal size and becomes READY — the startup lifecycle, repeated", async () => {
    const size = { width: 120, height: 50 };
    const remote = new RemoteEditor(sockPath);
    await remote.start();
    // What the TUI sends once at startup.
    await remote.sendEvent("first-render", { terminalSize: size });
    await remote.sendEvent("raw-mode-ready", { terminalSize: size });
    type FrameRow = { id: string; ready: boolean; rawModeReady: boolean; terminalSize: { width: number; height: number } | null };
    // The raw RPCs (private on the class — the same cast the other tests use
    // for its private fields).
    const rpc = remote as unknown as { sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const frameRow = async (): Promise<FrameRow> => {
      const rows = (await rpc.sendRequest("frames", {})) as FrameRow[];
      const row = rows.find((r) => r.id === remote.frameId);
      if (!row) throw new Error(`no frame row for ${remote.frameId}`);
      return row;
    };
    // How many rows the daemon serves THIS frame: height − status line −
    // minibuffer when it knows the terminal, else the 22-row default.
    const servedRows = async (): Promise<number> => {
      const raw = (await rpc.sendRequest("render-state", { frameId: remote.frameId })) as { visibleLines: string[] };
      return raw.visibleLines.length;
    };
    expect(await servedRows()).toBe(48);
    expect((await frameRow()).ready).toBe(true);

    const anyServer = server as unknown as { clients: Map<string, { socket: Socket }> };
    for (const c of anyServer.clients.values()) c.socket.destroy();
    await new Promise((r) => setTimeout(r, 200));
    expect(remote.isConnected).toBe(false);

    await remote.reconnect({ terminalSize: size });

    // The new frame is sized and ready like the one it replaces. It used to
    // be served the 22-row default and to stay not-ready: nothing on the
    // success path repeated the startup lifecycle for the new frame.
    expect(await servedRows()).toBe(48);
    const row = await frameRow();
    expect(row.ready).toBe(true);
    expect(row.rawModeReady).toBe(true);
    expect(row.terminalSize).toEqual(size);
  }, 30_000);

  test("version mismatch on a successful connect is PERMANENT (typed throw, no retry fuel)", async () => {
    // A stub daemon that completes the handshake with a mismatched version.
    const stubDir = mkdtempSync(join(tmpdir(), "i301-stub-"));
    const stubPath = join(stubDir, "stub.sock");
    const stub: Server = createServer((sock) => {
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString();
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");
          try {
            const req = JSON.parse(line);
            if (req.method === "connect-frame") {
              // Refuse the way the REAL gate does (router.ts: -32600 +
              // data.kind='protocol_mismatch') — not a fabricated success
              // shape (verify-gate r1 catch).
              sock.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32600, message: "Invalid Request: protocol_mismatch (client=0.0-stub, server=0.0-test)", data: { kind: "protocol_mismatch" } } }) + "\n");
            }
          } catch { /* ignore */ }
        }
      });
    });
    await new Promise<void>((r) => stub.listen(stubPath, r));
    try {
      // No start(): reconnect() runs the handshake itself; the stub's
      // mismatched protocolVersion must surface as the typed permanent.
      const remote = new RemoteEditor(stubPath);
      await expect(remote.reconnect()).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
    } finally {
      stub.close();
      rmSync(stubDir, { recursive: true, force: true });
    }
  });
});
