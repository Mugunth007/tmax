/**
 * @file tui-client-pty.ts
 * @description The real terminal client in a pseudo-terminal, for a test that drives the path a user
 * takes: the keys are written to the terminal of the client, and the screen is read from what the
 * client writes. The client talks to a daemon on the socket the test names (never the default socket
 * of the machine: a test makes its own, `test/fixtures/server-test-helpers.ts`).
 *
 * The construction is that of the real-path test of SPEC-422 (`search-face-422.test.ts`), kept there:
 * a shell runs the client, because the PTY helper reports the exit code 0 for every child (#351).
 */

import { join } from "node:path";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { screenCells, type Cell } from "./terminal-screen.ts";

/** A screen of the client: its rows as text, and every cell with the codes in force on it. */
export interface ScreenFrame { text: string; cells: Cell[][] }

/** What the client clears its screen with, before it draws the whole screen. */
const CLEAR_SCREEN = "\x1b[2J\x1b[H";
/** The mode line of the client, on a screen that is drawn. */
const MODE_LINE = /--(?:[A-Z]+|M-X)--/;
const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
const REPO = join(TUI, "../../..");

export interface PtyTuiClient {
  /** Write one key to the terminal of the client. */
  write(key: string): void;
  /** A mark in the output of the client: the length of its output now. */
  mark(): number;
  /** The output of the client since a mark, as the screen shows it NOW. The client redraws only the
   *  rows a key changed, so the screen is every redraw since its last clear, replayed. */
  frame(): ScreenFrame;
  /** Wait until the client wrote something since the mark and its screen is drawn and PREDICATE
   *  holds; past the deadline it throws, with the screen at the failure. */
  waitForFrame(predicate: (frame: ScreenFrame) => boolean, what: string, mark: number, deadlineMs?: number): Promise<ScreenFrame>;
  /** Wait until the client TAKES a key: `l` moves the cursor one cell right and `h` puts it back, and
   *  both are read on the mode line (`L1 C2`, then `L1 C1`). The buffer must be on the screen and the
   *  cursor on line 1, column 1. Throws when no key is taken in twenty tries. */
  takeKeys(): Promise<void>;
  /** Stop the client and wait until it is gone. */
  stop(): Promise<void>;
}

/** Put back the two variables of the environment that a test of a real client changes (`HOME`, for a private
 *  home, and `TMAX_WORKSPACE_AUTOSAVE_MS`, so that no workspace is saved while the test runs). A variable
 *  that was not set before is removed again. A test calls it after each of its rows, in a `finally`: the
 *  environment is that of the whole process, and a later test of the same process inherits it (#431). */
export function restoreClientEnv(home: string | undefined, autosave: string | undefined): void {
  if (home === undefined) delete process.env.HOME;
  else process.env.HOME = home;
  if (autosave === undefined) delete process.env.TMAX_WORKSPACE_AUTOSAVE_MS;
  else process.env.TMAX_WORKSPACE_AUTOSAVE_MS = autosave;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Start the client on the socket SOCKPATH, in a terminal of COLS by ROWS, with HOME as its home. */
export function startTuiInPty(sockPath: string, home: string, cols: number, rows: number): PtyTuiClient {
  let raw = "";
  let ended = false;
  const handle: PTYHandle = spawnPty({
    command: "/bin/sh",
    args: ["-c", [
      "exec 3<&0",
      `'${process.execPath}' '${TUI}' -s '${sockPath}' <&3 &`,
      "p=$!",
      "exec 3<&-",
      "trap 'kill -TERM \"$p\" 2>/dev/null' TERM INT HUP",
      "wait \"$p\"",
      "sleep 0.3",
    ].join("\n")],
    cwd: REPO,
    env: { TMAX_SOCKET: sockPath, HOME: home, TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647" },
    cols,
    rows,
  });
  handle.onOutput((data: string) => { raw += data; });
  handle.onExit(() => { ended = true; });
  const frame = (): ScreenFrame => {
    const at = raw.lastIndexOf(CLEAR_SCREEN);
    const screen = screenCells(raw.slice(at < 0 ? 0 : at));
    return { text: screen.map((r) => r.map((c) => c.text).join("")).join("\n"), cells: screen };
  };
  const client: PtyTuiClient = {
    write: (key: string) => { handle.write(key); },
    mark: () => raw.length,
    frame,
    waitForFrame: async (predicate, what, mark, deadlineMs = 30_000) => {
      const start = Date.now();
      while (true) {
        const current = frame();
        if (raw.length > mark && MODE_LINE.test(current.text) && predicate(current)) return current;
        if (Date.now() - start > deadlineMs) {
          throw new Error(`timed out waiting for ${what}; the screen when the wait ended:\n${current.text.split("\n").map((r) => r.trimEnd()).filter((r) => r).join("\n")}`);
        }
        await sleep(20);
      }
    },
    takeKeys: async () => {
      // The client attaches its key listener AFTER it draws its first frame: a key written in the
      // milliseconds between is dropped (the evidence script of #422 waits for a witness key for that
      // reason; under the load of the full suite the first `/` of a test was dropped there once, #431).
      let taken = false;
      for (let attempt = 0; attempt < 20 && !taken; attempt++) {
        const mark = raw.length;
        handle.write("l");
        taken = await client.waitForFrame((f) => f.text.includes("L1 C2"), "the cursor one cell right", mark, 1_500).then(() => true, () => false);
      }
      if (!taken) throw new Error("the client of the test never took a key");
      const mark = raw.length;
      handle.write("h");
      await client.waitForFrame((f) => f.text.includes("L1 C1"), "the cursor back on line 1, column 1", mark, 10_000);
    },
    stop: async () => {
      try { handle.kill(); } catch { /* already gone */ }
      const start = Date.now();
      while (!ended && Date.now() - start < 5_000) await sleep(20);
    },
  };
  return client;
}
