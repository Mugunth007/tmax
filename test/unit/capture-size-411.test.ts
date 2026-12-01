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
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { connectWithTimeout, sweepTestSockets, testSocketPath } from "../fixtures/server-test-helpers.ts";
import { Either } from "../../src/utils/task-either.ts";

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
/** The cells of a row: the row without its colour codes (the rows are padded to the width). */
const cells = (row: string): string => row.replace(ANSI, "");
/** The rows of text: every row but the status line. */
const textRows = (rows: string[]): string[] => rows.slice(0, -1);
/** The gutter the editor draws before a line: the line number right-aligned in 3, a bar, a space. */
const gutter = (n: number): string => `${String(n).padStart(3)} │`;
/** True when a row shows line `n` of the file from its start (the row keeps the line's leading spaces). */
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
    // The two pages differ in nothing but the time-sensitive nothing: they are equal.
    expect(b.stdout).toBe(a.stdout);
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

  test("P1-3: --size with no size after it is refused the same way", () => {
    const r = tmax(["--capture", "--size"], NO_DAEMON);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const said = errorLines(r.stderr);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size");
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

  test("P1-3: a wrong size with a daemon running is refused too, and the daemon still answers", async () => {
    const r = tmax(["--capture", "--size", "9x24"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(errorLines(r.stderr).length).toBe(1);
    expect(await sendRpc(sock, "ping", {})).toMatchObject({ status: "running" });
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

  test("P1-6 (c): at 160 columns every row has 160 cells and the row of line 5 shows more of it", async () => {
    await sendRpc(sock, "eval", { code: '(progn (cursor-move 0 0) (message ""))' });
    const narrow = lines(tmax(["--capture", "--size", "80x50"]).stdout);
    const wide = lines(tmax(["--capture", "--size", "160x50"]).stdout);
    expect(wide.length).toBe(50);
    for (const row of wide) expect(cells(row).length).toBe(160);
    const at80 = cells(narrow[4]!).trimEnd();
    const at160 = cells(wide[4]!).trimEnd();
    expect(showsLineFromStart(at160, 5)).toBe(true);
    expect(at160.length).toBeGreaterThan(at80.length);
    // Line 5 is 108 characters; at 80 it is cut with "..." before info-forward, at 160 whole.
    expect(at80).toContain("info...");
    expect(at80).not.toContain("info-forward");
    expect(at160).toContain("info-forward info-open-manual");
    expect(at160).toContain(FILE_LINES[4]!.trimEnd());
    expect(at160).not.toContain("info...");
  });

  test("P1-6 (d): on a frame whose viewport top the editor keeps (after zz), a taller capture keeps the first row of the frame and shows more rows below", async () => {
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

  test("P1-6 (d), measured: on a frame scrolled by j presses only, the editor keeps no viewport top and the taller capture starts at line 1", async () => {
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
    expect(said[0]).toContain("--size WIDTHxHEIGHT");
    expect(said[0]).toMatch(/10/);
    expect(said[0]).toMatch(/1000/);
    expect(said[0]).toMatch(/\b2\b/);
    expect(said[0]).toMatch(/500/);
  });

  test("P1-8: the usage text of tmaxclient names the flag and its limits", () => {
    const r = tmaxclient(["--help"]);
    expect(r.status).toBe(0);
    const said = lines(r.stdout).filter((l) => l.includes("--size"));
    expect(said.length).toBe(1);
    expect(said[0]).toContain("--size WIDTHxHEIGHT");
    expect(said[0]).toMatch(/10/);
    expect(said[0]).toMatch(/1000/);
    expect(said[0]).toMatch(/\b2\b/);
    expect(said[0]).toMatch(/500/);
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
