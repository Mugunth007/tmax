/**
 * @file reconnect-tui.test.ts
 * @description #301 — the REAL TUI client, launched in a pseudo-terminal against a live
 * daemon, survives a transient socket outage and gives up cleanly when the daemon is gone
 * for good. reconnect-ladder.test.ts covers the pure ladder and RemoteEditor.reconnect; this
 * file drives the client's own wiring: the poll that notices the dead socket, the banner over
 * the stale frame, passenger input, the cancel, and the re-attached frame.
 *
 * The outage is real: every client connection is destroyed and the daemon's socket PATH is
 * taken away for two seconds, then put back (the listening socket stays alive — only its name
 * is gone). So connects are refused and then succeed again, like a daemon that is restarting.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { renameSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";

const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
const REPO = join(TUI, "../../..");
const COLS = 100;
const ROWS = 40;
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

describe("#301 the real TUI client across a socket outage", () => {
  let server: TmaxServer;
  let sockPath: string;
  let isoHome: string;
  let tui: PTYHandle | undefined;
  let raw: string;
  let exitCode: number | null | undefined; // undefined = still running

  const text = (): string => stripAnsi(raw.slice(-60_000));
  /** The TUI's frame on the daemon: the only one that reported the pseudo-terminal's size. */
  const tuiFramesOf = (rows: FrameRow[]): FrameRow[] =>
    rows.filter((f) => f.terminalSize?.width === COLS && f.terminalSize.height === ROWS);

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
    // Never leave the socket path renamed, a client running, or HOME pointing at a temp dir.
    if (tui) { try { tui.kill(); } catch { /* already gone */ } }
    tui = undefined;
    try { renameSync(`${sockPath}.outage`, sockPath); } catch { /* not renamed */ }
    await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.();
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
  const observer = async (): Promise<{ bufferText: () => Promise<string>; frames: () => Promise<FrameRow[]> }> => {
    const remote = new RemoteEditor(sockPath);
    await remote.start();
    const rpc = remote as unknown as { sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    return {
      // The eval RPC answers with the value itself.
      bufferText: async () => String(await rpc.sendRequest("eval", { code: "(buffer-text)" })),
      frames: async () => (await rpc.sendRequest("frames", {})) as FrameRow[],
    };
  };

  /** The outage: the name goes first, then every live connection is destroyed. */
  const cutTheSocket = (): void => {
    renameSync(sockPath, `${sockPath}.outage`);
    const anyServer = server as unknown as { clients: Map<string, { socket: { destroy(): void } }> };
    for (const client of anyServer.clients.values()) client.socket.destroy();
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

  test("a 2-second outage: the banner shows over the stale frame, input is swallowed, then the client re-attaches as a sized, ready frame", async () => {
    const before = await observer();
    launch();
    await waitFor(() => text().includes(MODE_LINE), "the first frame", 20_000);
    const firstFrames = tuiFramesOf(await before.frames());
    expect(firstFrames.length).toBe(1);

    // Input reaches the daemon through the real client before the outage.
    await typeHelloUntilItShows(before);

    const outageStart = Date.now();
    cutTheSocket();
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    // The stale frame is still on screen under the banner.
    expect(text()).toContain("hello");
    // A passenger key during the outage reaches nothing.
    tui!.write("x");
    await sleep(Math.max(0, 2_200 - (Date.now() - outageStart)));
    renameSync(`${sockPath}.outage`, sockPath);

    // Recovery: the re-attached client is a NEW frame, sized and ready (the startup lifecycle
    // repeated for it), and the daemon dropped the dead one.
    const after = await observer();
    await waitFor(async () => {
      const frames = tuiFramesOf(await after.frames());
      return frames.length === 1 && frames[0]!.ready && frames[0]!.id !== firstFrames[0]!.id;
    }, "the re-attached frame (new id, ready)", 20_000);

    // Recovery is complete only when the banner clears ON THE CLIENT: the daemon marks the
    // new frame ready while the client is still inside its last attempt, and keys typed
    // under the banner are passenger input by design. So wait for the banner, then type.
    await waitFor(() => !lastFrameStatus(text()).includes("reconnecting"), "the banner to clear", 10_000);
    // Input works again through the new socket, and the swallowed key never arrived.
    tui!.write("Aworld\x1b");
    await waitFor(async () => (await after.bufferText()).startsWith("helloworld"), "input after recovery", 10_000);
    expect(exitCode).toBeUndefined(); // the client is still running
  }, 60_000);

  test("daemon gone for good: q during the ladder cancels it, shows the disconnected banner, and q again quits", async () => {
    launch();
    await waitFor(() => text().includes(MODE_LINE), "the first frame", 20_000);
    cutTheSocket(); // the name does not come back
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    tui!.write("q"); // cancel the ladder
    await waitFor(() => text().includes(DISCONNECTED), "the disconnected banner", 8_000);
    expect(exitCode).toBeUndefined(); // cancel is not quit
    tui!.write("q"); // quit
    await waitFor(() => exitCode !== undefined, "the client to quit", 8_000);
    expect(exitCode).toBe(0);
  }, 60_000);

  /**
   * Launch clients until one is frozen INSIDE its startup window, and leave it stopped.
   * The window is a few milliseconds wide, so it is caught from the daemon's own frame
   * record: the frame exists from the first request, and `rawModeReady` turns true when the
   * LAST startup event lands — the poll loop and the key loop are installed right after.
   */
  const freezeInStartupWindow = async (): Promise<void> => {
    const observability = server as unknown as { frameObservability: Map<string, { clientType: string; rawModeReady: boolean }> };
    const frameNow = (): { clientType: string; rawModeReady: boolean } | undefined =>
      [...observability.frameObservability.values()].find((f) => f.clientType === "tui");
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      launch();
      while (Date.now() < deadline && !frameNow()) await sleep(0);
      process.kill(tui!.pid, "SIGSTOP");
      await sleep(150); // an in-flight startup event would have landed by now
      const settled = frameNow();
      if (settled && !settled.rawModeReady) return; // frozen inside the window
      // The startup had already finished: try again with a fresh client.
      process.kill(tui!.pid, "SIGCONT");
      tui!.kill();
      await waitFor(() => exitCode !== undefined, "the client to exit", 5_000);
      raw = "";
      exitCode = undefined;
      tui = undefined;
    }
    throw new Error("could not freeze a client inside its startup window");
  };

  test("a socket loss DURING the client's startup sequence is survived as well", async () => {
    await freezeInStartupWindow();
    cutTheSocket();
    process.kill(tui!.pid, "SIGCONT");
    // The startup events hit the dead socket. That must not end the client: it reaches its
    // loop, the ladder starts, and the re-attach repeats the lifecycle for the new frame.
    await waitFor(() => text().includes(RECONNECTING), "the reconnecting banner", 12_000);
    expect(exitCode).toBeUndefined();
    await sleep(1_200);
    renameSync(`${sockPath}.outage`, sockPath);
    const after = await observer();
    await waitFor(async () => {
      const frames = tuiFramesOf(await after.frames());
      return frames.length === 1 && frames[0]!.ready;
    }, "the re-attached frame (sized, ready)", 20_000);
    // …and on the client: the banner clears (keys typed under it are swallowed by design).
    await waitFor(() => !lastFrameStatus(text()).includes("reconnecting"), "the banner to clear", 10_000);
    tui!.write("ihello\x1b");
    await waitFor(async () => (await after.bufferText()).startsWith("hello"), "input after recovery", 10_000);
    expect(exitCode).toBeUndefined();
  }, 60_000);
});
