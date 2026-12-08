/**
 * @file special-forms-428-real.test.ts
 * @description #428 / SPEC-428 (RFC-052, phase 5) — THE REAL PATH: the terminal client in a pseudo-terminal of
 * 80 by 24, on a daemon of this process. `SPC h f`, then `defun` and Enter, show the page of the special form on
 * the screen; `SPC h f`, then `deftest` and Enter, show the page of a macro (the daemon loads the test framework,
 * whose defmacro forms are macros of the global scope).
 *
 * The construction is that of the real-path test of SPEC-427 (a shell runs the client in the pseudo-terminal; the
 * bindings of the daemon are awaited before the first key; each key has its pause; a page is first read on the
 * daemon, then waited for on the screen).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { join } from "node:path";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";

const REPO = join(import.meta.dir, "../..");
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** The page of defun, as the daemon holds it: the lines of the buffer `*Help*`. */
const DEFUN_PAGE = [
  "Special form: defun",
  "",
  "(defun name params [docstring] [(interactive)] body...)",
  "",
  "Define a named function in the current environment.",
  "(defun square (x)",
  "  (* x x))",
  "(square 5)  ; => 25",
  "",
  "— Manual —  T-Lisp manual, node “Special Forms”",
];

describe("#428 — the real path: the terminal client in a pseudo-terminal of 80 by 24", () => {
  const COLS = 80;
  const ROWS = 24;
  const CLEAR_SCREEN = "\x1b[2J\x1b[H";
  const MODE_LINE = /--(?:[A-Z]+|M-X)--/;
  const TUI = join(REPO, "src/client/tui-client.ts");
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let previousHome: string | undefined;
  let tuiHandle: PTYHandle | undefined;
  let raw: string;
  let ended: boolean;

  const screen = (since: number): string => (raw.slice(since).split(CLEAR_SCREEN).at(-1) ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const waitForFrame = async (predicate: (text: string) => string | null, what: string, since: number): Promise<string> => {
    let seen = "";
    try {
    await waitFor(() => {
      const text = screen(since);
      if (!MODE_LINE.test(text)) return false;
      const found = predicate(text);
      if (found === null) return false;
      seen = found;
      return true;
    }, what, 60_000);
    } catch (error) {
      // the diagnostic of a timeout (the class of the stall of a client under the load of the full suite,
      // GRADE/427/known.md): what the client sent since THEN — how many frames, and whether one of them
      // holds the text waited for
      const sent = raw.slice(since);
      const frames = sent.split(CLEAR_SCREEN).map((f) => f.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));
      const held = frames.findIndex((f) => predicate(f) !== null);
      throw new Error(`${(error as Error).message}. The client sent ${sent.length} characters in ${frames.length} frames since then; a frame holds the text waited for: ${held < 0 ? "NONE" : `frame ${held} of ${frames.length}`}; the first row of the last frame: ${JSON.stringify((frames.at(-1) ?? "").split(/\r\n|\r|\n/).find((r) => r.trim() !== "") ?? "").slice(0, 100)}`);
    }
    return seen;
  };
  /** One request to the daemon of this test, answered in the editor it owns. */
  const rpc = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => {
    const sock = connect(sockPath, () => { sock.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"); });
    let buf = "";
    sock.on("data", (d: Buffer) => {
      buf += d.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        let resp: any;
        try { resp = JSON.parse(line); } catch { continue; }
        if (resp.id === 1) { sock.destroy(); resolve(resp.result); return; }
      }
    });
    sock.on("error", reject);
    setTimeout(() => { sock.destroy(); reject(new Error(`timeout waiting for ${method}`)); }, 15_000);
  });
  /** A T-Lisp form run on the daemon; the text it answers as a string. */
  const evalOnDaemon = async (code: string): Promise<string> => {
    const result = await rpc("eval", { code });
    return typeof result === "string" ? result : String(result?.value ?? JSON.stringify(result));
  };

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i428-home-"));
    previousHome = process.env.HOME;
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("special-forms-428-real"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    raw = "";
    tuiHandle = undefined;
    ended = false;
  });

  afterEach(async () => {
    if (tuiHandle) {
      try { tuiHandle.kill(); } catch { /* already gone */ }
      tuiHandle = undefined;
      await waitFor(() => ended, "the killed client's shell to exit", 5_000).catch(() => undefined);
    }
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    if (previousHome !== undefined) process.env.HOME = previousHome;
    rmSync(isoHome, { recursive: true, force: true });
  });

  const startClient = async (): Promise<void> => {
    tuiHandle = spawnPty({
      command: "/bin/sh",
      // The PTY helper reports exit code 0 for every child (#351), so a shell runs the client
      // (the construction of test/unit/help-text-424.test.ts).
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
      env: { TMAX_SOCKET: sockPath, HOME: isoHome, TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647" },
      cols: COLS,
      rows: ROWS,
    });
    tuiHandle.onOutput((data: string) => { raw += data; });
    tuiHandle.onExit(() => { ended = true; });
    await waitForFrame(() => "", "the first frame of the client", 0);
    // the daemon loads the bindings of the editor after it answers: a key sent before they are loaded meets the
    // fallback keys, and SPC h f opens nothing (SPEC-427)
    await waitFor(async () => (await evalOnDaemon('(if (describe-function-data "editor-handle-space") t nil)')) === "true", "the bindings of the editor on the daemon", 60_000);
    await sleep(1500); // the client draws its first frame BEFORE it attaches its key listener
  };

  /** `SPC h f`, NAME typed a key at a time, Enter. Returns the screen once it shows TITLE; the page is first read
   *  on the daemon. */
  const describeOnClient = async (name: string, title: string): Promise<string> => {
    let since = raw.length;
    tuiHandle!.write(" hf"); // SPC h f
    await waitForFrame((text) => (text.includes("Describe function: ") ? text : null), "the prompt on the screen", since);
    await sleep(800);
    since = raw.length;
    for (const key of name) {
      tuiHandle!.write(key);
      await sleep(60);
    }
    await sleep(800);
    tuiHandle!.write("\r");
    await waitFor(async () => (await evalOnDaemon("(buffer-current)")) === "*Help*" && (await evalOnDaemon("(buffer-line 0)")) === title, `the page "${title}" in the buffer of the daemon`, 60_000);
    return waitForFrame((text) => (text.includes(title) ? text : null), `the page "${title}" on the screen`, since);
  };

  test("THE PROOF: SPC h f, defun, Enter: the screen of the client shows Special form: defun, its signature and the sentence of the manual", async () => {
    await startClient();
    const shown = await describeOnClient("defun", "Special form: defun");
    // on the SCREEN of the client, not only in the buffer of the daemon
    expect(shown).toContain("Special form: defun");
    expect(shown).toContain("(defun name params [docstring] [(interactive)] body...)");
    expect(shown).toContain("Define a named function in the current environment.");
    expect(shown).toContain("(defun square (x)");
    expect(shown).not.toContain("is not defined");
    // the page in the buffer of the daemon is the page of the design
    const lines = (await evalOnDaemon('(progn (buffer-switch "*Help*") (buffer-text))')).split("\n");
    expect(lines.slice(0, DEFUN_PAGE.length)).toEqual(DEFUN_PAGE);
  }, 180_000);

  test("SPC h f, deftest, Enter: the page of a macro of the global scope (the test framework of the daemon) is on the screen and in the buffer", async () => {
    await startClient();
    // the daemon loads the test framework: deftest is a macro there, and was "not defined" on main
    expect(await evalOnDaemon("(if (describe-form-data \"deftest\") t nil)")).toBe("true");
    const shown = await describeOnClient("deftest", "Macro: deftest");
    expect(shown).toContain("Macro: deftest");
    expect(shown).toContain("deftest (name params &rest body)");
    expect(shown).not.toContain("is not defined");
    const lines = (await evalOnDaemon('(progn (buffer-switch "*Help*") (buffer-text))')).split("\n");
    expect(lines.slice(0, 5)).toEqual(["Macro: deftest", "", "deftest (name params &rest body)", "", "No documentation available"]);
  }, 180_000);
});
