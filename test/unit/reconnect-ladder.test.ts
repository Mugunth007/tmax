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
import { runReconnectLadder, reconnectDelayMs, RECONNECT_TOTAL_MS, RECONNECT_ATTEMPT_DEADLINE_MS, withAttemptDeadline } from "../../src/client/reconnect.ts";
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

  test("ECONNREFUSED-class failures take the NEXT step — never immediate permanent", async () => {
    const fired: string[] = [];
    let clock = 0;
    const timers: Array<{ fn: () => void; at: number }> = [];
    const setT = (fn: () => void, ms: number) => { timers.push({ fn, at: clock + ms }); };
    const drain = async () => {
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers.splice(0, timers.findIndex((t) => t.at > clock) === -1 ? timers.length : timers.findIndex((t) => t.at > clock));
        if (!due.length) break;
        for (const t of due) t.fn();
        await Promise.resolve(); await Promise.resolve(); // let .then handlers schedule the next step
      }
    };
    let calls = 0;
    const h = runReconnectLadder({
      onTick: (e) => fired.push(`tick${e}`),
      attempt: () => { calls++; return calls < 3 ? Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })) : Promise.resolve(); },
      onSuccess: () => fired.push("success"),
      onExhausted: () => fired.push("exhausted"),
    }, { setTimeoutFn: setT, now: () => clock });
    clock = 250; await drain(); // attempt 1: refused
    clock = 750; await drain(); // attempt 2: refused
    clock = 1750; await drain(); // attempt 3: SUCCESS
    expect(calls).toBe(3);
    expect(fired).toContain("success");
    expect(fired).not.toContain("exhausted");
    expect(h.running).toBe(false);
  });

  test("30s elapsed → onExhausted; per-second ticks fire along the way", async () => {
    const fired: string[] = [];
    let clock = 0;
    const timers: Array<{ fn: () => void; at: number }> = [];
    const setT = (fn: () => void, ms: number) => { timers.push({ fn, at: clock + ms }); };
    const drain = async () => {
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const idx = timers.findIndex((t) => t.at > clock);
        const due = timers.splice(0, idx === -1 ? timers.length : idx);
        if (!due.length) break;
        for (const t of due) t.fn();
        await Promise.resolve(); await Promise.resolve();
      }
    };
    runReconnectLadder({
      onTick: (e) => fired.push(`tick${e}`),
      attempt: () => Promise.reject(new Error("connect ECONNREFUSED")),
      onSuccess: () => fired.push("success"),
      onExhausted: () => fired.push("exhausted"),
    }, { setTimeoutFn: setT, now: () => clock });
    // Stepped clock (1s at a time): every elapsed second ticks before the
    // exhaustion check lands (verify-gate r2 — zero-tick coverage gap).
    for (let t = 1000; t <= RECONNECT_TOTAL_MS; t += 1000) {
      clock = t; await drain();
    }
    // Past the deadline by more than one full 2s backoff so the pending
    // attempt's next schedule() pass actually runs the exhaustion check.
    clock = RECONNECT_TOTAL_MS + 2500; await drain();
    expect(fired).toContain("exhausted");
    expect(fired).not.toContain("success");
    for (const t of ["tick1", "tick2", "tick15", "tick16", "tick28", "tick29"]) {
      expect(fired).toContain(t);
    }
  });

  test("q/Esc cancel: no further attempts, no terminal events", async () => {
    let calls = 0;
    const fired: string[] = [];
    let clock = 0;
    const timers: Array<{ fn: () => void; at: number }> = [];
    const setT = (fn: () => void, ms: number) => { timers.push({ fn, at: clock + ms }); };
    const drain = async () => {
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const idx = timers.findIndex((t) => t.at > clock);
        const due = timers.splice(0, idx === -1 ? timers.length : idx);
        if (!due.length) break;
        for (const t of due) t.fn();
        await Promise.resolve(); await Promise.resolve();
      }
    };
    const h = runReconnectLadder({
      onTick: () => {},
      attempt: () => { calls++; return Promise.reject(new Error("refused")); },
      onSuccess: () => fired.push("success"),
      onExhausted: () => fired.push("exhausted"),
    }, { setTimeoutFn: setT, now: () => clock });
    clock = 250; await drain();
    h.cancel(); // the user pressed q
    clock = 60_000; await drain();
    expect(calls).toBe(1); // no further attempts after cancel
    expect(fired).toEqual([]); // cancelled ≠ exhausted
    expect(h.running).toBe(false);
  });
});

describe("#301 the schedule the ladder actually uses (injected timers)", () => {
  /** A ladder whose every attempt fails the moment it starts. Returns what it scheduled. */
  function failingLadder(): { clock: () => number; setClock: (ms: number) => void; timers: { fn: () => void; at: number }[]; delays: number[]; fired: string[]; failPending: () => void } {
    let clock = 0;
    const timers: { fn: () => void; at: number }[] = [];
    const delays: number[] = [];
    const fired: string[] = [];
    let rejectAttempt: ((error: Error) => void) | undefined;
    runReconnectLadder({
      onTick: () => {},
      // Pending until the test rejects it, so the test chooses WHEN each failure lands.
      attempt: () => new Promise<void>((_, reject) => { rejectAttempt = reject; }),
      onSuccess: () => fired.push("success"),
      onExhausted: () => fired.push(`exhausted@${clock}`),
    }, { setTimeoutFn: (fn, ms) => { delays.push(ms); timers.push({ fn, at: clock + ms }); }, now: () => clock });
    return {
      clock: () => clock,
      setClock: (ms) => { clock = ms; },
      timers,
      delays,
      fired,
      failPending: () => { rejectAttempt!(new Error("refused")); },
    };
  }

  const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

  test("the backoff the ladder schedules: 250ms, 500ms, 1s, then 2s flat — every failure advances it", async () => {
    const ladder = failingLadder();
    for (let attempt = 1; attempt <= 8; attempt++) {
      ladder.timers.sort((a, b) => a.at - b.at);
      const next = ladder.timers.shift()!;
      ladder.setClock(next.at); // the attempt starts when its timer is due…
      next.fn();
      await settle();
      ladder.failPending();     // …and fails at that same instant
      await settle();
    }
    expect(ladder.delays.slice(0, 7)).toEqual([250, 500, 1000, 2000, 2000, 2000, 2000]);
    // So the eighth attempt starts at 0.25 + 0.5 + 1 + 2 + 2 + 2 + 2 seconds.
    expect(ladder.clock()).toBe(11_750);
    expect(ladder.fired).toEqual([]);
  });

  test("the ladder gives up AT 30 seconds, not after them", async () => {
    const ladder = failingLadder();
    for (;;) {
      ladder.timers.sort((a, b) => a.at - b.at);
      const next = ladder.timers.shift()!;
      ladder.setClock(next.at);
      next.fn();
      await settle();
      if (ladder.clock() >= 29_750) break; // the attempt that starts at 29.75 s is in flight
      ladder.failPending();
      await settle();
    }
    expect(ladder.fired).toEqual([]); // 29.75 s in: still trying
    // That attempt fails with the clock exactly at the limit.
    ladder.setClock(RECONNECT_TOTAL_MS);
    ladder.failPending();
    await settle();
    expect(ladder.fired).toEqual([`exhausted@${RECONNECT_TOTAL_MS}`]);
  });

  test("a backoff that carries the ladder past the limit buys no further attempt: none begins after 30 seconds", async () => {
    const ladder = failingLadder();
    let started = 0;
    for (;;) {
      ladder.timers.sort((a, b) => a.at - b.at);
      const next = ladder.timers.shift();
      if (!next) break;
      ladder.setClock(next.at); // an attempt's due time: one begins here, or the ladder ends here
      next.fn();
      await settle();
      if (ladder.fired.length) break;
      started++;
      ladder.failPending(); // every attempt is refused the moment it begins
      await settle();
    }
    // Attempts begin at 0.25s, 0.75s, 1.75s and then every 2s — the last at 29.75s. Its
    // backoff falls due at 31.75s, past the limit: the ladder ends there instead of beginning
    // an attempt that could then have held its whole 2s deadline on top (measured: 33.75s).
    expect(started).toBe(17);
    expect(ladder.fired).toEqual(["exhausted@31750"]);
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
