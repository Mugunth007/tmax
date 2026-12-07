/**
 * @file capture-size-411.test.ts
 * @description SPEC-411 piece 1 — `--size WIDTHxHEIGHT` for `tmax --capture` and
 *   `tmax --capture-html` (criteria P1-1 to P1-8). The command line is driven as a
 *   child process against a daemon this file starts on a private socket; the server
 *   door is driven by raw JSON-RPC on the same socket.
 */

import { test, expect, describe, afterAll, beforeAll } from "bun:test";
import { spawn, spawnSync, type Subprocess } from "bun";
import { Socket } from "net";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { connectWithTimeout, sweepTestSockets, testSocketPath } from "../fixtures/server-test-helpers.ts";
import { Either } from "../../src/utils/task-either.ts";
import { gutterWidth } from "../../src/frontend/render/gutter.ts";

// ── the daemon of this file ───────────────────────────────────────────────

const REPO = join(import.meta.dir, "..", "..");
const MAIN = join(REPO, "src", "main.ts");
const TMAXCLIENT = join(REPO, "bin", "tmaxclient");
const DESCRIBE = join(REPO, "src", "tlisp", "core", "commands", "describe.tlisp");
const FILE_LINES = readFileSync(DESCRIBE, "utf8").split("\n");

const SOCKET = testSocketPath("capture-size-411");
/** A socket path nothing listens on: a client that connects there says so. */
const NO_DAEMON = `${SOCKET}.none`;
let daemonProcess: Subprocess | null = null;
let homeDir: string;
let requestId = 0;

function sendRpc(socket: Socket, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    let buf = "";
    const handler = (data: Buffer) => {
      buf += data.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        let resp: any;
        try { resp = JSON.parse(line); } catch { continue; }
        if (resp.id === id) {
          socket.removeListener("data", handler);
          if (resp.error) reject(new Error(`${resp.error.code}: ${resp.error.message}`));
          else resolve(resp.result);
          return;
        }
      }
    };
    socket.on("data", handler);
    socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }) + "\n");
    setTimeout(() => { socket.removeListener("data", handler); reject(new Error(`Timeout waiting for ${method}`)); }, 15000);
  });
}

/** Run `tmax ARGS` (source mode) against `socket`, with the private home. */
function tmax(args: string[], socket: string = SOCKET) {
  const r = spawnSync([process.execPath, MAIN, ...args], {
    cwd: REPO,
    env: { ...process.env, TMAX_SOCKET: socket, HOME: homeDir },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30000,
  });
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString(), status: r.exitCode };
}

/** Run `tmaxclient ARGS` (source mode). */
function tmaxclient(args: string[]) {
  const r = spawnSync([process.execPath, TMAXCLIENT, ...args], {
    cwd: REPO,
    env: { ...process.env, HOME: homeDir },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30000,
  });
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString(), status: r.exitCode };
}

/** The text of the standard output, one entry per line, no trailing empty entry. */
const lines = (out: string): string[] => out.split("\n").filter((_, i, all) => !(i === all.length - 1 && _ === ""));
/** The lines of the error output that say something. */
const errorLines = (err: string): string[] => lines(err).filter((l) => l.trim() !== "");
const ANSI = /\x1b\[[0-9;]*m/g;
/** The text of a row without its colour codes. Its length is its number of cells only for
 *  rows whose characters each take one cell (every fixture here but the one wide-character row,
 *  whose cells are checked by a literal). */
const cells = (row: string): string => row.replace(ANSI, "");
/** The rows of text: every row but the status line. */
const textRows = (rows: string[]): string[] => rows.slice(0, -1);
/** The gutter the editor draws before a line: the line number right-aligned in the width the renderer
 *  gives the file, a bar, a space. The width (`gutterWidth`) is 3 cells, one more for each digit the
 *  number of lines of the buffer has past 3: a file of 1000 lines and more draws its number in 4.
 *  The fixture is a file of the source and grows: read the width, never write 3 (#424 took it past
 *  1000 lines). The buffer counts the empty line after its last newline, as `split` does here. */
const gutter = (n: number): string => `${String(n).padStart(gutterWidth(FILE_LINES.length) - 1)} │`;
/** A line of the fixture that does not fit in 80 columns and fits in 160: the first line of 100 to 150
 *  one-cell characters. The fixture is a file of the source and it changes: the line is chosen by what
 *  it is, never by its number (#424 moved the line this test had). */
const LONG_LINE = 1 + FILE_LINES.findIndex((l) => l.length >= 100 && l.length <= 150 && /^[\x20-\x7e]*$/.test(l));
const showsLineFromStart = (row: string, n: number): boolean =>
  cells(row).trimEnd().startsWith(gutter(n) + FILE_LINES[n - 1]!.slice(0, 12));
const divisions = (html: string): number => (html.match(/<div style="min-height:1\.2em">/g) ?? []).length;
/** Show describe.tlisp with no message, so every text row is a padded file row (the
 *  splash of *scratch* has a short last row; the echo row of a message is one cell short). */
const showFile = (socket: Socket): Promise<unknown> =>
  sendRpc(socket, "open", { filepath: DESCRIBE }).then(() => sendRpc(socket, "eval", { code: '(message "")' }));

/** Every wrong size of the criterion, with the limit its refusal must name. */
const WRONG_SIZES: ReadonlyArray<readonly [string, RegExp]> = [
  ["160", /10.*1000.*2.*500/], ["160x50x1", /10.*1000.*2.*500/], ["x50", /10.*1000.*2.*500/], ["160x", /10.*1000.*2.*500/],
  ["0x24", /width.*\b10\b/], ["9x24", /width.*\b10\b/], ["1001x24", /width.*1000/],
  ["80x1", /height.*\b2\b/], ["80x501", /height.*500/],
  ["1.5x24", /10.*1000.*2.*500/], ["-80x24", /10.*1000.*2.*500/], ["160X50", /10.*1000.*2.*500/], [" 160x50", /10.*1000.*2.*500/],
];
const WRONG_WORDS = WRONG_SIZES.map(([word]) => word);

describe("SPEC-411 piece 1: --size WIDTHxHEIGHT for a capture", () => {
  let sock: Socket;

  beforeAll(async () => {
    if (existsSync(SOCKET)) unlinkSync(SOCKET);
    sweepTestSockets();
    homeDir = mkdtempSync(join(tmpdir(), "tmax-capture-size-home-"));
    daemonProcess = spawn({
      cmd: [process.execPath, MAIN, "--daemon"],
      cwd: REPO,
      env: {
        ...process.env,
        HOME: homeDir,
        TMAX_WORKSPACE_DIR: join(homeDir, ".config", "tmax", "workspaces"),
        TMAX_SOCKET: SOCKET,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    for (let i = 0; i < 60 && !existsSync(SOCKET); i++) await new Promise((r) => setTimeout(r, 250));
    sock = await connectWithTimeout(SOCKET);
  }, 30000);

  afterAll(() => {
    sock?.destroy();
    const proc = daemonProcess;
    if (proc) {
      try { proc.kill("SIGTERM"); } catch { /* gone */ }
      setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* gone */ } }, 500);
      daemonProcess = null;
    }
    if (existsSync(SOCKET)) { try { unlinkSync(SOCKET); } catch { /* gone */ } }
    sweepTestSockets();
    try { rmSync(homeDir, { recursive: true, force: true }); } catch { /* gone */ }
  });

  // ── P1-1 ────────────────────────────────────────────────────────────────

  test("P1-1: tmax --capture --size 160x50 gives 50 lines of 160 cells", async () => {
    await showFile(sock);
    const r = tmax(["--capture", "--size", "160x50"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    const rows = lines(r.stdout);
    expect(rows.length).toBe(50);
    for (const row of rows) expect(cells(row).length).toBe(160);
  });

  test("P1-1: tmax --capture-html --size 160x50 gives a page of 50 divisions", () => {
    const r = tmax(["--capture-html", "--size", "160x50"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("<!DOCTYPE html>");
    expect(divisions(r.stdout)).toBe(50);
  });

  // ── P1-2 ────────────────────────────────────────────────────────────────

  test("P1-2: the order of the flags does not matter — the two command lines give the same capture", () => {
    const a = tmax(["--capture", "--size", "160x50"]);
    const b = tmax(["--size", "160x50", "--capture"]);
    expect(a.status).toBe(0);
    expect(b.status).toBe(0);
    expect(lines(b.stdout)).toEqual(lines(a.stdout));
    expect(lines(b.stdout).length).toBe(50);
  });

  test("P1-2: the order of the flags does not matter for the page", () => {
    const a = tmax(["--capture-html", "--size", "160x50"]);
    const b = tmax(["--size", "160x50", "--capture-html"]);
    expect(divisions(b.stdout)).toBe(50);
    // The two pages are equal, except for the time of the capture, which the
    // page carries since piece 2 and which may differ by a second.
    const withoutTime = (html: string): string => html.replace(/time: \d{4}-\d\d-\d\dT[0-9:]+Z/g, "time: T");
    expect(withoutTime(b.stdout)).toBe(withoutTime(a.stdout));
  });

  // ── P1-3 ────────────────────────────────────────────────────────────────

  for (const [wrong, namesLimit] of WRONG_SIZES) {
    test(`P1-3: --size ${JSON.stringify(wrong)} is refused before any request (exit 1, one line on stderr naming --size and the limit, nothing on stdout)`, () => {
      // No daemon listens on NO_DAEMON: a client that connected first would say "Error connecting".
      const r = tmax(["--capture", "--size", wrong], NO_DAEMON);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      const said = errorLines(r.stderr);
      expect(said.length).toBe(1);
      expect(said[0]).toContain("--size");
      expect(said[0]).toMatch(namesLimit);
      expect(said[0]).not.toContain("connecting");
    });
  }

  test("P1-3: --size with no size after it is refused the same way, and the line says a size is required", () => {
    const r = tmax(["--capture", "--size"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toMatch(/required/);
    expect(said[0]).not.toMatch(/undefined/);
  });

  test("P1-3: tmaxclient refuses a wrong size the same way, before any request", () => {
    const r = tmaxclient(["-s", NO_DAEMON, "--capture", "--size", "1001x24"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toContain("1000");
  });

  test("P1-3: tmaxclient --capture --size with no size after it: one line that names the flag and says a size is required", () => {
    const r = tmaxclient(["-s", NO_DAEMON, "--capture", "--size"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toMatch(/required/);
    expect(said[0]).not.toMatch(/undefined/);
  });

  test("P1-3: --size given twice is refused with one line that says so, whatever the words", () => {
    for (const args of [["--size", "160x50", "--size", "9x24"], ["--size", "9x24", "--size", "160x50"], ["--size", "160x50", "--size=160x50"], ["--size=1x1", "--size", "160x50"]]) {
      const r = tmax(["--capture", ...args], NO_DAEMON);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      const said = errorLines(r.stderr);
      expect(said.length).toBe(1);
      expect(said[0]).toContain("--size");
      expect(said[0]).toMatch(/twice|two times|more than once/);
      expect(said[0]).not.toMatch(/undefined/);
    }
  });

  test("P1-3: a size word with a line break in it is refused with ONE line: the word is shown with its control characters made visible", () => {
    // A word is any text a program can pass. A line break in it must not make the diagnostic
    // two lines, and must not put a line of its own on the error output.
    for (const word of ["160x50\n", "160x50\r\nsecond line", "\n160x50", "160\tx50"]) {
      const r = tmax(["--capture", "--size", word], NO_DAEMON);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      const said = errorLines(r.stderr);
      expect(said.length).toBe(1);
      expect(said[0]).toContain("--size");
      expect(said[0]!.charCodeAt(10)).not.toBe(10);
    }
  });

  test("P1-3: an unknown long flag on a capture command line is refused with one line, not ignored", () => {
    // Before this piece such a word was dropped and the capture was 80x24 with exit 0: an agent
    // got the wrong size silently. The word refused is named by a literal for each case.
    const cases: ReadonlyArray<readonly [string[], string]> = [
      [["--capture", "--sise", "160x50"], "--sise"],
      [["--capture", "--size", "160x50", "--witdh"], "--witdh"],
      [["--capture-html", "--size=160x50", "--json2"], "--json2"],
    ];
    for (const [args, theFlag] of cases) {
      const r = tmax(args, NO_DAEMON);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      const said = errorLines(r.stderr);
      expect(said.length).toBe(1);
      expect(said[0]).toContain(`unknown flag '${theFlag}'`);
      expect(said[0]).not.toContain("connecting");
    }
  });

  test("P1-10: the short options the client read before this piece still work on a capture command line: -n, -c and -nw, with and without --size", async () => {
    // The spec refuses "any other argument that begins with --". A short option is not one:
    // refusing it would break a command that worked before the piece.
    await showFile(sock);
    const plain = lines(tmax(["-n", "--capture"]).stdout);
    expect(plain.length).toBe(24);
    expect(cells(plain[0]!).length).toBe(80);
    expect(showsLineFromStart(plain[0]!, 1)).toBe(true);
    for (const flag of ["-c", "-nw"]) {
      const sized = lines(tmax([flag, "--capture", "--size", "10x2"]).stdout);
      expect(sized.length).toBe(2);
      expect(cells(sized[0]!).length).toBe(10);
      const page = tmax([flag, "--capture-html", "--size=10x2"]).stdout;
      expect(divisions(page)).toBe(2);
    }
  });

  test("P1-3: a wrong size with a daemon running is refused too, and the daemon still answers the next capture at the asked size", async () => {
    const r = tmax(["--capture", "--size", "9x24"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(errorLines(r.stderr).length).toBe(1);
    const rows = lines(tmax(["--capture", "--size", "80x24"]).stdout);
    expect(rows.length).toBe(24);
    expect(cells(rows[0]!).length).toBe(80);
  });

  // ── P1-4 ────────────────────────────────────────────────────────────────

  test("P1-4: --size without --capture or --capture-html is refused and nothing is started", () => {
    // No daemon on NO_DAEMON: had the flag been accepted, tmax would have started the embedded
    // editor (or a daemon on this socket). Neither may happen.
    const r = tmax(["--size", "160x50"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toContain("--capture");
    expect(existsSync(NO_DAEMON)).toBe(false);
    expect(existsSync(`${NO_DAEMON}.lock`)).toBe(false);
  });

  test("P1-4: tmaxclient --size without --capture or --capture-html is refused the same way", () => {
    const r = tmaxclient(["-s", NO_DAEMON, "--size", "160x50"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toContain("--capture");
    expect(said[0]).not.toContain("connecting");
  });

  test("P1-4: tmax --size=160x50 without a capture flag is refused the same way", () => {
    const r = tmax(["--size=160x50"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toContain("--capture");
    expect(existsSync(NO_DAEMON)).toBe(false);
    expect(existsSync(`${NO_DAEMON}.lock`)).toBe(false);
  });

  // The launcher's own door (parseArgs): `--size` with no word never reaches the client,
  // since no diagnostic flag is on the command line. Without the launcher's line an editor
  // is started on the socket (seen: the socket and its lock appear, the screen on stdout).
  test("P1-4: tmax --size with no word is refused by the launcher: exit 1, one line, nothing on stdout, no socket and no lock", () => {
    const r = tmax(["--size"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(said[0]).toMatch(/requires|required/);
    expect(existsSync(NO_DAEMON)).toBe(false);
    expect(existsSync(`${NO_DAEMON}.lock`)).toBe(false);
  });

  test("P1-4: tmax --size --capture (the word is the flag) is refused: exit 1, one line, nothing on stdout", () => {
    const r = tmax(["--size", "--capture"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
    expect(existsSync(NO_DAEMON)).toBe(false);
    expect(existsSync(`${NO_DAEMON}.lock`)).toBe(false);
  });

  // ── P1-5 ────────────────────────────────────────────────────────────────

  test("P1-5: without --size the capture is 80 by 24 with no terminal client", async () => {
    await showFile(sock);
    const r = tmax(["--capture"]);
    expect(r.status).toBe(0);
    const rows = lines(r.stdout);
    expect(rows.length).toBe(24);
    for (const row of rows) expect(cells(row).length).toBe(80);
    expect(divisions(tmax(["--capture-html"]).stdout)).toBe(24);
  });

  // ── HEIGHT 2 with a tab bar: pinned before any frame is connected (a frame's state carries the workspace's tabs, not the editor's)

  test("at 10x2 with several tabs the capture has 3 rows: the bar, one row of text, the status line", async () => {
    await sendRpc(sock, "eval", { code: '(progn (tab-new) (tab-new) (message ""))' });
    try {
      expect(await sendRpc(sock, "eval", { code: "(tab-count)" })).toBe(2);
      // Through the command line at 10x2: the bar (blank at 10 cells: the labels do not fit), one row of text, the status line.
      const rows = lines(tmax(["--capture", "--size", "10x2"]).stdout);
      expect(rows.length).toBe(3);
      expect(cells(rows[0]!)).not.toContain("NORMAL");
      expect(cells(rows[1]!)).toContain("│");
      expect(cells(rows[2]!)).toContain("NORMAL");
      for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(10);
      // At 80 the bar carries the labels.
      const wide = lines(tmax(["--capture", "--size", "80x2"]).stdout);
      expect(wide.length).toBe(3);
      expect(cells(wide[0]!).trim().length).toBeGreaterThan(0);
      expect(cells(wide[0]!)).not.toContain("NORMAL");
      expect(divisions(tmax(["--capture-html", "--size", "80x2"]).stdout)).toBe(3);
    } finally {
      await sendRpc(sock, "eval", { code: '(progn (tab-close) (tab-close))' });
    }
    expect(await sendRpc(sock, "eval", { code: "(tab-count)" })).toBe(1);
  });

  test("P1-5: without --size the capture is the size of the frame with one; --size still wins", async () => {
    const frame = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411" });
    await sendRpc(sock, "client-event", { frameId: frame.frameId, event: "resize", terminalSize: { width: 120, height: 40 } });
    const plain = lines(tmax(["--capture"]).stdout);
    expect(plain.length).toBe(40);
    expect(cells(plain[0]!).length).toBe(120);
    const sized = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    expect(sized.length).toBe(50);
    expect(cells(sized[0]!).length).toBe(160);
  });

  test("P1-5: without --size, an active frame supplies the dimensions of the capture; --size overrides them", async () => {
    const frame = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-frame-flag" });
    await sendRpc(sock, "client-event", { frameId: frame.frameId, event: "resize", terminalSize: { width: 100, height: 30 } });
    const plain = lines(tmax(["--capture"]).stdout);
    expect(plain.length).toBe(30);
    expect(cells(plain[0]!).length).toBe(100);
    const sized = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    expect(sized.length).toBe(50);
    for (const row of sized) expect(cells(row).length).toBeLessThanOrEqual(160);
    expect(cells(sized[0]!).length).toBe(160);
  });

  test("P1-10: --frame ID names the frame of the capture: an INACTIVE frame, 100x30, with a text the active frame does not have; with --size the capture is 160x50", async () => {
    // Frame A is made first and is no longer the active one once frame B exists. A shows FRAME A
    // ONLY, B shows FRAME B ACTIVE. A capture that names A must show A's text, never B's - a
    // capture of the active frame would fail here. The texts are literals.
    const fileA = join(homeDir, "frame-a-only.txt");
    const fileB = join(homeDir, "frame-b-active.txt");
    writeFileSync(fileA, "FRAME A ONLY\nsecond line of A\n");
    writeFileSync(fileB, "FRAME B ACTIVE\nsecond line of B\n");
    const a = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-A" });
    await sendRpc(sock, "client-event", { frameId: a.frameId, event: "resize", terminalSize: { width: 100, height: 30 } });
    await sendRpc(sock, "open", { frameId: a.frameId, filepath: fileA });
    const b = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-B" });
    await sendRpc(sock, "open", { frameId: b.frameId, filepath: fileB });
    try {
      // without --size: the size of the frame named, 100x30
      const plainA = lines(tmax(["--capture", "--frame", a.frameId]).stdout);
      expect(plainA.length).toBe(30);
      expect(cells(plainA[0]!).length).toBe(100);
      expect(cells(plainA[0]!)).toContain("FRAME A ONLY");
      expect(cells(plainA[1]!)).toContain("second line of A");
      expect(plainA.join("\n")).not.toContain("FRAME B ACTIVE");
      // with --size: the size wins over the frame's terminal size; the frame is still A
      const sizedA = lines(tmax(["--capture", "--frame", a.frameId, "--size", "160x50"]).stdout);
      expect(sizedA.length).toBe(50);
      expect(cells(sizedA[0]!).length).toBe(160);
      expect(cells(sizedA[0]!)).toContain("FRAME A ONLY");
      expect(sizedA.join("\n")).not.toContain("FRAME B ACTIVE");
      // the page reads the same frame
      const pageA = tmax(["--capture-html", "--frame", a.frameId, "--size", "160x50"]).stdout;
      expect(divisions(pageA)).toBe(50);
      // The text of the page without its tags (the cursor's cell is a span of its own).
      const pageText = pageA.replace(/<[^>]+>/g, "");
      expect(pageText).toContain("FRAME A ONLY");
      expect(pageText).toContain("second line of A");
      expect(pageText).not.toContain("FRAME B ACTIVE");
      // and without --frame the capture is the active frame, B: the two frames really differ
      const active = lines(tmax(["--capture"]).stdout);
      expect(cells(active[0]!)).toContain("FRAME B ACTIVE");
      expect(active.join("\n")).not.toContain("FRAME A ONLY");
    } finally {
      for (const id of [a.frameId, b.frameId]) {
        await sendRpc(sock, "client-event", { frameId: id, event: "disconnect" }).catch(() => undefined);
      }
      rmSync(fileA, { force: true });
      rmSync(fileB, { force: true });
    }
  });

  // ── the limits through the command line ─────────────────────────────────

  test("the limits through the client: tmax --capture --size 1000x500 gives 500 lines of 1000 cells", async () => {
    await showFile(sock);
    const r = tmax(["--capture", "--size", "1000x500"]);
    expect(r.status).toBe(0);
    const rows = lines(r.stdout);
    expect(rows.length).toBe(500);
    for (const row of rows) expect(cells(row).length).toBe(1000);
  }, 30000);

  test("the limits through the client: tmax --capture-html --size 1000x500 gives a page of 500 divisions", () => {
    expect(divisions(tmax(["--capture-html", "--size", "1000x500"]).stdout)).toBe(500);
  }, 30000);

  test("the limits through the client: --size 1000x2 gives 2 lines of 1000 cells and a page of 2 divisions", () => {
    const rows = lines(tmax(["--capture", "--size", "1000x2"]).stdout);
    expect(rows.length).toBe(2);
    expect(cells(rows[0]!).length).toBe(1000);
    expect(divisions(tmax(["--capture-html", "--size", "1000x2"]).stdout)).toBe(2);
  });

  test("the limits through the client: --size 10x500 gives 500 lines of at most 10 cells and a page of 500 divisions", () => {
    const rows = lines(tmax(["--capture", "--size", "10x500"]).stdout);
    expect(rows.length).toBe(500);
    for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(10);
    expect(divisions(tmax(["--capture-html", "--size", "10x500"]).stdout)).toBe(500);
  });

  test("the limits through the client: --size 10x2 gives 2 lines of at most 10 cells and a page of 2 divisions", () => {
    const r = tmax(["--capture", "--size", "10x2"]);
    expect(r.status).toBe(0);
    const rows = lines(r.stdout);
    expect(rows.length).toBe(2);
    for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(10);
    expect(divisions(tmax(["--capture-html", "--size", "10x2"]).stdout)).toBe(2);
  });

  // ── the shapes of the word and of the flag ──────────────────────────────

  test("--size=160x50 (the equal form) is the same capture as --size 160x50", async () => {
    await showFile(sock);
    const two = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    const equal = lines(tmax(["--capture", "--size=160x50"]).stdout);
    expect(two.length).toBe(50);
    expect(equal).toEqual(two);
    expect(divisions(tmax(["--capture-html", "--size=160x50"]).stdout)).toBe(50);
    expect(divisions(tmax(["--capture-html", "--size=9x24"]).stdout)).toBe(0);
    expect(tmax(["--capture-html", "--size=9x24"]).status).toBe(1);
  });

  test("0160x050 (leading zeros) gives 160x50: the same capture as 160x50", () => {
    const plain = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    const zeros = lines(tmax(["--capture", "--size", "0160x050"]).stdout);
    expect(zeros.length).toBe(50);
    expect(zeros).toEqual(plain);
  });

  // ── P1-9: every row has at most WIDTH cells ─────────────────────────────

  const NARROW_WIDTHS = [10, 20, 44, 60, 1000] as const;

  test("P1-9: on a file buffer at WIDTH 10, 20, 44, 60 and 1000 every row has at most WIDTH cells", async () => {
    await showFile(sock);
    for (const width of NARROW_WIDTHS) {
      const r = tmax(["--capture", "--size", `${width}x24`]);
      expect(r.status).toBe(0);
      const rows = lines(r.stdout);
      expect(rows.length).toBe(24);
      for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(width);
      // The status line is the last row and is cut, not dropped.
      expect(cells(rows[23]!)).toContain("NORMAL");
      expect(cells(rows[23]!).length).toBe(width);
    }
  });

  test("P1-9: on a frame whose buffer carries the lighters of a mode, every row has at most WIDTH cells; the page follows with a division a row", async () => {
    // A fundamental buffer: its status row is the longest (the lighters of the mode).
    const plain = join(homeDir, "plain-411.txt");
    writeFileSync(plain, "one\ntwo\nthree\n");
    await sendRpc(sock, "open", { filepath: plain });
    await sendRpc(sock, "eval", { code: '(message "")' });
    const frame = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-lighters" });
    const wide = lines(tmax(["--capture", "--size", "1000x24"]).stdout);
    const status = cells(wide[23]!).trimEnd();
    expect(status.length).toBeGreaterThan(44);
    expect(status).toMatch(/\[\w+\] \([\w ]+\)/);
    for (const width of NARROW_WIDTHS) {
      const result = await sendRpc(sock, "capture", { frameId: frame.frameId, format: "ansi", width, height: 24 });
      expect(result.lines.length).toBe(24);
      for (const row of result.lines) expect(cells(row).length).toBeLessThanOrEqual(width);
      expect(cells(result.lines[23]!).length).toBe(width);
      const html = (await sendRpc(sock, "capture", { frameId: frame.frameId, format: "html", width, height: 24 })).html as string;
      expect(divisions(html)).toBe(24);
    }
  });

  test("P1-9: captureFrame cuts the status row to the width and closes its colours: a state with many lighters, the text of the row a literal at each width", async () => {
    const { captureFrame } = await import("../../src/render/capture-frame.ts");
    const { TextBufferImpl } = await import("../../src/core/buffer.ts");
    const state = {
      currentBuffer: TextBufferImpl.create("alpha\nbeta\ngamma\n"),
      cursorPosition: { line: 1, column: 0 },
      mode: "normal",
      statusMessage: "",
      viewportTop: 0,
      config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
      commandLine: "",
      mxCommand: "",
      currentFilename: "plain.txt",
      currentMajorMode: "fundamental",
      activeMinorModeLighters: ["Indent", "Wiki", "WikiC", "Ln", "Fill", "Auto", "Fly", "Spell"],
    } as unknown as Parameters<typeof captureFrame>[0];
    // What the status line says, by its own rule: the mode, the place of the cursor, the major mode,
    // then the lighters - and nothing past the width. Each text is 10, 20, 44 and 60 characters.
    const expected: ReadonlyArray<readonly [number, string]> = [
      [10, "--NORMAL--"],
      [20, "--NORMAL--L2 C1 [fun"],
      [44, "--NORMAL--L2 C1 [fundamental] (Indent Wiki W"],
      [60, "--NORMAL--L2 C1 [fundamental] (Indent Wiki WikiC Ln Fill Aut"],
    ];
    for (const [width, text] of expected) {
      const rows = captureFrame(state, width, 4);
      expect(rows.length).toBe(4);
      for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(width);
      const status = rows[3]!;
      expect(cells(status)).toBe(text);
      // The cut keeps the escape sequences whole and leaves no colour open at the end of the row.
      expect(status.endsWith("\x1b[0m")).toBe(true);
    }
    // At 1000 the whole row fits and the name of the buffer stands in the middle of what is
    // left: the mode (10 cells), 459 cells, the name (9 cells), 460 cells, then the place of
    // the cursor, the major mode and the lighters (62 cells): 10 + 459 + 9 + 460 + 62 = 1000.
    const wide = captureFrame(state, 1000, 4)[3]!;
    expect(cells(wide).length).toBe(1000);
    expect(cells(wide).trimEnd()).toBe(
      "--NORMAL--" + " ".repeat(459) + "plain.txt" + " ".repeat(460) + "L2 C1 [fundamental] (Indent Wiki WikiC Ln Fill Auto Fly Spell)");
  });

  test("P1-9: every row of a capture has at most WIDTH cells, whoever draws the row: the which-key popup, a tab bar, a prompt row, the rows of a terminal, a wide character at the edge", async () => {
    const { captureFrame } = await import("../../src/render/capture-frame.ts");
    const { TextBufferImpl } = await import("../../src/core/buffer.ts");
    const state = (extra: object) => ({
      currentBuffer: TextBufferImpl.create("alpha\nbeta\ngamma\n"),
      cursorPosition: { line: 0, column: 0 },
      mode: "normal",
      statusMessage: "",
      viewportTop: 0,
      config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
      commandLine: "",
      mxCommand: "",
      currentFilename: "plain.txt",
      currentMajorMode: "fundamental",
      activeMinorModeLighters: [],
      ...extra,
    }) as unknown as Parameters<typeof captureFrame>[0];
    const popup = { prefixLabel: "SPC", rows: [[{ key: "f", command: "find-file" }, { key: "b", command: "switch-buffer" }], [{ key: "x", command: "xxx" }]], height: 3 };
    const tabs = [
      { id: "a", label: "alpha", buffer: null, bufferName: "alpha" },
      { id: "b", label: "beta", buffer: null, bufferName: "beta" },
    ];
    const allWithin = (rows: string[], width: number) => { for (const row of rows) expect(cells(row).length).toBeLessThanOrEqual(width); };
    // the popup alone: its two rows are cut at 10 cells (before the fix they were 36 and 17)
    const popupRows = captureFrame(state({ whichKeyActive: true, whichKeyPopup: popup }), 10, 8);
    expect(popupRows.length).toBe(8);
    allWithin(popupRows, 10);
    expect(cells(popupRows[5]!)).toBe("f : find-f");
    expect(cells(popupRows[6]!)).toBe("x : xxx   ");
    // the popup under a tab bar, at 12: one row shorter, the bar on row 0, the popup cut at 12
    const withTabs = captureFrame(state({ whichKeyActive: true, whichKeyPopup: popup, tabs, currentTabIndex: 1 }), 12, 8);
    expect(withTabs.length).toBe(8);
    allWithin(withTabs, 12);
    expect(cells(withTabs[0]!)).toBe(" alpha      ");
    expect(cells(withTabs[5]!)).toBe("f : find-fil");
    expect(cells(withTabs[6]!)).toBe("x : xxx     ");
    // a prompt row and the rows of a terminal
    allWithin(captureFrame(state({ mode: "command", commandLine: ":", cursorPosition: { line: 0, column: 1 } }), 10, 4), 10);
    // a frame in terminal mode, captured TALLER than its stored screen: HEIGHT rows all the same
    // (the screen holds 2 rows; before the fix the capture stopped at 3 rows)
    const tall = captureFrame(state({ mode: "terminal", terminalLines: ["x".repeat(20), "y"] }), 10, 6);
    expect(tall.length).toBe(6);
    expect(cells(tall[0]!)).toBe("xxxxxxxxxx");
    expect(cells(tall[1]!)).toBe("y");
    expect(cells(tall[2]!)).toBe("");
    expect(cells(tall[4]!)).toBe("");
    expect(cells(tall[5]!)).toBe("--TERMINAL");
    allWithin(captureFrame(state({ mode: "terminal", terminalLines: ["\x1b[31m" + "x".repeat(20) + "\x1b[0m", "y"] }), 10, 4), 10);
    // a wide character that does not fit before the edge is left out whole
    const wideRows = captureFrame(state({ currentBuffer: TextBufferImpl.create("漢字漢字漢字漢字\nab\n") }), 10, 4);
    allWithin(wideRows, 10);
    expect(wideRows[0]).toBe("\x1b[38;5;16m\x1b[48;5;231m漢\x1b[0m字漢... ");
    expect(cells(wideRows[1]!)).toBe("ab        ");
  });

  // ── P1-6: what a size does to the rows ─────────────────────────────────

  test("P1-6 (a): the cursor on line 1 and no message — the 23 text rows of 80x24 are the first 23 of the 49 of 80x50", async () => {
    await sendRpc(sock, "open", { filepath: DESCRIBE });
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 0 0) (message ""))' });
    const small = lines(tmax(["--capture", "--size", "80x24"]).stdout);
    const tall = lines(tmax(["--capture", "--size", "80x50"]).stdout);
    expect(small.length).toBe(24);
    expect(tall.length).toBe(50);
    expect(textRows(tall).length).toBe(49);
    expect(textRows(tall).slice(0, 23)).toEqual(textRows(small));
    // Every size starts at line 1; the 23 rows of the small one are lines 1 to 23.
    expect(showsLineFromStart(small[0]!, 1)).toBe(true);
    expect(showsLineFromStart(small[22]!, 23)).toBe(true);
    expect(showsLineFromStart(tall[48]!, 49)).toBe(true);
    // The status line is the last row at every size.
    expect(cells(small[23]!)).toContain("NORMAL");
    expect(cells(tall[49]!)).toContain("NORMAL");
    // The cursor and the buffer are where they were: a capture moves nothing.
    expect(await sendRpc(sock, "eval", { code: "(list (cursor-line) (cursor-column))" })).toEqual([0, 0]);
  });

  test("P1-6 (b): the cursor on line 600 — its row is the last row of text at 80x24, 80x50 and 80x200", async () => {
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 599 0) (message ""))' });
    for (const [height, firstLine] of [[24, 578], [50, 552], [200, 402]] as const) {
      const rows = lines(tmax(["--capture", "--size", `80x${height}`]).stdout);
      expect(rows.length).toBe(height);
      const text = textRows(rows);
      expect(showsLineFromStart(text[text.length - 1]!, 600)).toBe(true);
      expect(showsLineFromStart(text[text.length - 2]!, 599)).toBe(true);
      expect(showsLineFromStart(text[0]!, firstLine)).toBe(true);
      expect(cells(rows[rows.length - 1]!)).toContain("NORMAL");
    }
  });

  test("P1-6 (c): at 160 columns every row has 160 cells and the row of a long line shows more of it", async () => {
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 0 0) (message ""))' });
    const narrow = lines(tmax(["--capture", "--size", "80x50"]).stdout);
    const wide = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    expect(wide.length).toBe(50);
    for (const row of wide) expect(cells(row).length).toBe(160);
    const at80 = cells(narrow[LONG_LINE - 1]!).trimEnd();
    const at160 = cells(wide[LONG_LINE - 1]!).trimEnd();
    expect(showsLineFromStart(at160, LONG_LINE)).toBe(true);
    // The line has 100 characters and more: at 80 it is cut with "...", at 160 it is whole.
    const whole = FILE_LINES[LONG_LINE - 1]!.trimEnd();
    expect(at160).toBe(gutter(LONG_LINE) + whole);
    expect(at80).toContain("...");
    expect(at80).not.toContain(whole);
    expect(at160).not.toContain("...");
  });

  test("P1-6 (d): on a frame of a terminal client whose viewport top has been set (after zz), a taller capture keeps the first row of the frame and shows more rows below", async () => {
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 0 0) (message ""))' });
    const frame = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-frame" });
    const frameId: string = frame.frameId;
    await sendRpc(sock, "client-event", { frameId, event: "resize", terminalSize: { width: 80, height: 24 } });
    await sendRpc(sock, "render-state", { frameId });
    for (let i = 0; i < 30; i++) await sendRpc(sock, "keypress", { frameId, key: "j" });
    await sendRpc(sock, "keypress", { frameId, key: "z" });
    await sendRpc(sock, "keypress", { frameId, key: "z" });
    const frameTop = await sendRpc(sock, "eval", { frameId, code: "(viewport-top-get)" });
    expect(frameTop).toBeGreaterThan(0);

    // Through the command line: with a frame attached and none named, the capture is the frame's.
    const small = lines(tmax(["--capture", "--size", "80x24"]).stdout);
    const tall = lines(tmax(["--capture", "--size", "80x50"]).stdout);
    expect(small.length).toBe(24);
    expect(tall.length).toBe(50);
    // The first row is kept.
    expect(tall[0]).toBe(small[0]);
    expect(showsLineFromStart(tall[0]!, frameTop + 1)).toBe(true);
    // The 23 text rows of the frame are the first 23 of the 49 of the taller capture; the rest are below.
    expect(textRows(tall).length).toBe(49);
    expect(textRows(tall).slice(0, 23)).toEqual(textRows(small));
    expect(showsLineFromStart(tall[48]!, frameTop + 49)).toBe(true);
    expect(cells(tall[49]!)).toContain("NORMAL");
  });

  test("P1-6 (d): when the stored top is 0 (a frame scrolled by j presses only), the renderer places the window where the cursor is visible, as with no client", async () => {
    // The top starts at 0 (the zz of the test before set it to 18): j presses never move it.
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 0 0) (viewport-top-set 0) (message ""))' });
    const frame = await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "capture-size-411-frame-j" });
    const frameId: string = frame.frameId;
    await sendRpc(sock, "client-event", { frameId, event: "resize", terminalSize: { width: 80, height: 24 } });
    await sendRpc(sock, "render-state", { frameId });
    for (let i = 0; i < 30; i++) await sendRpc(sock, "keypress", { frameId, key: "j" });
    // The frame's stored top is 0: the renderer places the 24-row window where the cursor (line 31) is visible.
    expect(await sendRpc(sock, "eval", { frameId, code: "(viewport-top-get)" })).toBe(0);
    const small = lines(tmax(["--capture", "--size", "80x24"]).stdout);
    const tall = lines(tmax(["--capture", "--size", "80x50"]).stdout);
    expect(showsLineFromStart(small[0]!, 9)).toBe(true);
    expect(showsLineFromStart(tall[0]!, 1)).toBe(true);
    expect(showsLineFromStart(tall[48]!, 49)).toBe(true);
  });

  // ── P1-7: the server door ───────────────────────────────────────────────

  test("P1-7: the server refuses a width or a height beyond the limits with an error that names the limit", async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ width: 1001 }, /width.*1000/],
      [{ height: 501 }, /height.*500/],
      [{ width: 9 }, /width.*10/],
      [{ height: 1 }, /height.*\b2\b/],
      [{ width: 0 }, /width.*10/],
      [{ width: 1.5, height: 24 }, /width.*whole number/],
      [{ width: 1000000, height: 1000000 }, /width.*1000/],
    ];
    for (const [params, said] of cases) {
      let error: unknown;
      try { await sendRpc(sock, "capture", { format: "ansi", ...params }); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).toMatch(said);
      expect(String((error as Error).message)).toMatch(/^-32602: /);
    }
  });

  test("P1-7: a capture at the limits answers", async () => {
    const result = await sendRpc(sock, "capture", { format: "ansi", width: 1000, height: 500 });
    expect(result.width).toBe(1000);
    expect(result.height).toBe(500);
    expect(result.lines.length).toBe(500);
    expect(cells(result.lines[0]).length).toBe(1000);
    const smallest = await sendRpc(sock, "capture", { format: "ansi", width: 10, height: 2 });
    expect(smallest.lines.length).toBe(2);
    expect(cells(smallest.lines[0]).length).toBe(10);
  });

  test("P1-7: the daemon answers the next call after a refused size", async () => {
    await expect(sendRpc(sock, "capture", { format: "ansi", width: 999999, height: 999999 })).rejects.toThrow(/1000/);
    expect(await sendRpc(sock, "ping", {})).toMatchObject({ status: "running" });
  });

  // ── P1-8: the usage texts ───────────────────────────────────────────────

  test("P1-8: the usage text of tmax names the flag and its limits", () => {
    const r = tmax(["--help"], NO_DAEMON);
    expect(r.status).toBe(0);
    const said = lines(r.stdout).filter((l) => l.includes("--size"));
    expect(said.length).toBe(1);
    // The four limits as whole numbers, in the order WIDTH then HEIGHT: 10 must not match inside 1000.
    expect(said[0]).toMatch(/--size WIDTHxHEIGHT\s+\S.*\bWIDTH 10\.\.1000, HEIGHT 2\.\.500\b/);
  });

  test("P1-8: the usage text of tmaxclient names the flag and its limits", () => {
    const r = tmaxclient(["--help"]);
    expect(r.status).toBe(0);
    const said = lines(r.stdout).filter((l) => l.includes("--size"));
    expect(said.length).toBe(1);
    // The four limits as whole numbers, in the order WIDTH then HEIGHT: 10 must not match inside 1000.
    expect(said[0]).toMatch(/--size WIDTHxHEIGHT\s+\S.*\bWIDTH 10\.\.1000, HEIGHT 2\.\.500\b/);
  });

  // ── the client reads a response split across chunks of the socket ───────

  test("the one-shot client keeps a multibyte character that the daemon's answer splits across two chunks (a 500-row capture answers more than one chunk)", async () => {
    const { createServer } = await import("node:net");
    const { TmaxClient } = await import("../../src/client/rpc-client.ts");
    const path = join(homeDir, "split.sock");
    const server = createServer((conn) => {
      conn.once("data", (data) => {
        const id = (JSON.parse(data.toString().trim()) as { id: number }).id;
        const bytes = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result: { lines: ["122 │    \"display\"", "├──"], width: 1000, height: 500 } }) + "\n", "utf8");
        // The two pieces cut inside the three bytes of the character.
        const cut = bytes.indexOf(0xe2) + 1;
        conn.write(bytes.subarray(0, cut));
        setTimeout(() => { conn.write(bytes.subarray(cut)); conn.end(); }, 20);
      });
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const client = new TmaxClient(path);
    try {
      await client.connect();
      const result = await client.sendRequest("capture", { format: "ansi" });
      expect(result.lines[0]).toBe("122 │    \"display\"");
      expect(result.lines[1]).toBe("├──");
    } finally {
      client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // ── the one function of the limits ──────────────────────────────────────

  test("the limits are one function: CAPTURE_SIZE_LIMITS, parseCaptureSize, checkCaptureSize", async () => {
    const mod = await import("../../src/core/capture-size.ts");
    expect(mod.CAPTURE_SIZE_LIMITS).toEqual({ minWidth: 10, maxWidth: 1000, minHeight: 2, maxHeight: 500 });
    for (const [text, size] of [["160x50", { width: 160, height: 50 }], ["10x2", { width: 10, height: 2 }], ["1000x500", { width: 1000, height: 500 }]] as const) {
      const parsed = mod.parseCaptureSize(text);
      if (!Either.isRight(parsed)) throw new Error(`${text} did not parse: ${parsed.left}`);
      expect(parsed.right).toEqual(size);
    }
    for (const wrong of [...WRONG_WORDS, "160x50 "]) {
      expect(Either.isLeft(mod.parseCaptureSize(wrong))).toBe(true);
    }
    const tooWide = mod.parseCaptureSize("1001x24");
    const tooTall = mod.parseCaptureSize("80x501");
    if (!Either.isLeft(tooWide) || !Either.isLeft(tooTall)) throw new Error("a size beyond the limits parsed");
    expect(tooWide.left).toContain("1000");
    expect(tooTall.left).toContain("500");
    expect(mod.checkCaptureSize(undefined, undefined)).toBeNull();
    expect(mod.checkCaptureSize(1000, 500)).toBeNull();
    expect(mod.checkCaptureSize(1001, 24)).toMatchObject({ dimension: "width", message: expect.stringContaining("1000") });
    expect(mod.checkCaptureSize(80, 501)).toMatchObject({ dimension: "height", message: expect.stringContaining("500") });
    expect(mod.checkCaptureSize(1.5, 24)?.message).toContain("whole number");
  });
});
