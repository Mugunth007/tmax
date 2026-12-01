/**
 * @file capture-tab-bar-411.test.ts
 * @description SPEC-411 piece 3 — the flag `--tab-bar` of `tmax --capture`, `tmax --capture-html`
 * and `tmaxclient`. With it the capture is the screen of the frame of the terminal client, the
 * tab bar drawn on row 0 AS THE CLIENT DRAWS IT: by the client's rule (more than one tab), with
 * the client's own function (`renderTabBarAnsi`), taking its row from the rows of the buffer.
 *
 * P3-2 is proven on a frame of the REAL terminal client: the client is launched in a
 * pseudo-terminal (src/core/pty.ts) the way reconnect-tui.test.ts launches it, and its screen is
 * read with the ONE screen reader (test/fixtures/pty-screen-reader.ts). The reader replays the
 * output as a terminal does, so it shows the CELLS of a row; the escape sequences are compared
 * on the client's own output: the client writes row 0 as a cursor-home escape followed by the
 * bar, and the capture's row 0 with its escapes must be in that output verbatim.
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { TmaxClient } from "../../src/client/rpc-client.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { __internals } from "../../src/cli/launcher.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { screenOf } from "../fixtures/pty-screen-reader.ts";

const REPO = join(import.meta.dir, "../..");
const TUI = join(REPO, "src/client/tui-client.ts");
const CLI = join(REPO, "bin/tmaxclient"); // the client's door (src/client/cli.ts is a module with no entry call)
const MAIN = join(REPO, "src/main.ts");
const COLS = 80;
const ROWS = 24;
const CLEAR_SCREEN = "\x1b[2J\x1b[H"; // every frame the client draws opens with it
const MODE_LINE = /--(?:[A-Z]+|M-X)--/; // "--NORMAL--", "--COMMAND--", "--M-X--", "--TERMINAL--"…
const ESC = "\x1b";
/** The bar for the tabs alpha and beta at 80 cells, WRITTEN FROM THE RULE (not from the function
 *  under test): an inactive tab dimmed (ESC[2m, its label with a space on each side, ESC[0m), the
 *  active tab in inverse video (ESC[7m … ESC[0m), then spaces to 80 cells in all. */
const DIM = (label: string): string => `${ESC}[2m ${label} ${ESC}[0m`;
const INVERSE = (label: string): string => `${ESC}[7m ${label} ${ESC}[0m`;
const PAD_TO_80 = (used: number): string => " ".repeat(COLS - used);
const BAR_ALPHA_ACTIVE = INVERSE("alpha") + DIM("beta") + PAD_TO_80(13);
const BAR_BETA_ACTIVE = DIM("alpha") + INVERSE("beta") + PAD_TO_80(13);
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll PREDICATE until it holds; throws past the deadline. */
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}

/** Run one script of this repository under the bun that runs the tests; answers its output. */
function run(script: string, args: string[], env: Record<string, string | undefined>) {
  const child = Bun.spawn([process.execPath, script, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]).then(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }));
}

/** The private environment of a spawned command line: a socket of this test, a private HOME. */
const privateEnv = (socket: string, home: string): Record<string, string | undefined> => ({
  ...process.env,
  TMAX_SOCKET: socket,
  HOME: home,
  TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647",
});

/** One RPC on a connected client (a plain client: it opens no frame, so it never becomes the active one). */
async function rpc(socket: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  const client = new TmaxClient(socket);
  await client.connect();
  try {
    return await client.sendRequest(method, params);
  } finally {
    client.close();
  }
}

/** `tmaxclient --capture [extra]` on the real client command line; the rows of the frame. */
async function captureCli(socket: string, home: string, extra: string[]): Promise<{ stdout: string; lines: string[] }> {
  const r = await run(CLI, ["-s", socket, "--capture", ...extra], privateEnv(socket, home));
  if (r.exitCode !== 0) throw new Error(`capture failed (${r.exitCode}): ${r.stderr}`);
  const lines = r.stdout.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return { stdout: r.stdout, lines };
}

// ── the doors: the request, the refusal, the usage ─────────────────────────────────────────

describe("#411 P3-1: without the flag the client sends what it sends today, and the rows are the same", () => {
  let recorder: Server;
  let socket: string;
  let requests: Array<{ method: string; params: Record<string, unknown> }>;
  let connections: number;

  beforeEach(async () => {
    socket = testSocketPath("tab-bar-rec");
    requests = [];
    connections = 0;
    recorder = createServer((conn) => {
      connections++;
      let buffer = "";
      conn.on("data", (data: Buffer) => {
        buffer += data.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          requests.push({ method: msg.method, params: msg.params ?? {} });
          const result = msg.method === "capture"
            ? { lines: ["row 0", "row 1"], html: "<html></html>", width: 2, height: 2 }
            : {};
          conn.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
        }
      });
    });
    await new Promise<void>((resolve) => recorder.listen(socket, resolve));
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => recorder.close(() => resolve()));
    rmSync(socket, { force: true });
  });

  test("`--capture` sends { format } only: no tabBar on the wire", async () => {
    const r = await run(CLI, ["-s", socket, "--capture"], privateEnv(socket, tmpdir()));
    expect(r.exitCode).toBe(0);
    expect(requests.map((q) => q.method)).toEqual(["capture"]);
    expect(requests[0]!.params).toEqual({ format: "ansi" });
  });

  test("`--capture --tab-bar` and `--capture-html --tab-bar` carry the flag as a boolean tabBar: true", async () => {
    await run(CLI, ["-s", socket, "--capture", "--tab-bar"], privateEnv(socket, tmpdir()));
    await run(CLI, ["-s", socket, "--tab-bar", "--capture-html"], privateEnv(socket, tmpdir()));
    expect(requests.map((q) => q.params)).toEqual([
      { format: "ansi", tabBar: true },
      { format: "html", tabBar: true },
    ]);
  });

  test("P3-5 (the client door): `tmaxclient --tab-bar` alone is refused before any request: exit 1, one line on the error output that names the flag, nothing on the standard output", async () => {
    const r = await run(CLI, ["-s", socket, "--tab-bar"], privateEnv(socket, tmpdir()));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("--tab-bar");
    expect(connections).toBe(0);
    expect(requests).toEqual([]);
  });

  test("P3-6 (tmaxclient): the usage text names the flag", async () => {
    const r = await run(CLI, ["--help"], privateEnv(socket, tmpdir()));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("--tab-bar");
  });
});

// ── the proof, on a frame of the real terminal client ───────────────────────────────────────

describe("#411 piece 3: the tab bar of a capture on a frame of the real terminal client", () => {
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let previousHome: string | undefined;
  let previousAutosave: string | undefined;
  let tui: PTYHandle | undefined;
  let ended: boolean;
  let raw: string;

  const frameRows = (): string[] => screenOf(raw.split(CLEAR_SCREEN).at(-1) ?? "");
  const lastFrameRaw = (): string => raw.split(CLEAR_SCREEN).at(-1) ?? "";
  /** Wait for a COMPLETE frame (its mode line is drawn after its rows) that satisfies PREDICATE. */
  const waitForFrame = async (predicate: (rows: string[]) => boolean, what: string, deadlineMs: number): Promise<string[]> => {
    let seen: string[] = [];
    await waitFor(() => {
      const rows = frameRows();
      if (!MODE_LINE.test(rows.join("\n")) || !predicate(rows)) return false;
      seen = rows;
      return true;
    }, what, deadlineMs);
    return seen;
  };
  const key = async (k: string): Promise<void> => { tui!.write(k); await sleep(900); };

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i411-p3-home-"));
    previousHome = process.env.HOME;
    previousAutosave = process.env.TMAX_WORKSPACE_AUTOSAVE_MS;
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("capture-tab-bar"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    raw = "";
    tui = undefined;
    ended = false;

    // The real client, launched the way reconnect-tui.test.ts launches it (#301).
    const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
    tui = spawnPty({
      command: "/bin/sh",
      args: ["-c", [
        "exec 3<&0",
        `${shellQuote(process.execPath)} ${shellQuote(TUI)} -s ${shellQuote(sockPath)} <&3 &`,
        "p=$!",
        "exec 3<&-",
        "trap 'kill -TERM \"$p\" 2>/dev/null' TERM INT HUP",
        "wait \"$p\"",
        "sleep 0.3",
      ].join("\n")],
      cwd: REPO,
      env: { TMAX_SOCKET: sockPath, HOME: isoHome, TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) },
      cols: COLS,
      rows: ROWS,
    });
    tui.onOutput((data) => { raw += data; });
    tui.onExit(() => { ended = true; });
  });

  afterEach(async () => {
    if (tui) {
      try { tui.kill(); } catch { /* already gone */ }
      tui = undefined;
      await waitFor(() => ended, "the killed client's shell to exit", 5_000).catch(() => undefined);
    }
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousAutosave === undefined) delete process.env.TMAX_WORKSPACE_AUTOSAVE_MS; else process.env.TMAX_WORKSPACE_AUTOSAVE_MS = previousAutosave;
    rmSync(isoHome, { recursive: true, force: true });
  });

  test("P3-3: with the flag and exactly ONE tab the capture draws no bar, as the client draws none: the buffer is on row 0 and the status line is last, and the screen shows the same row 0", async () => {
    await waitForFrame(() => true, "the first frame", 20_000);
    await key(ESC); // the splash takes the first key
    await rpc(sockPath, "eval", { code: '(tab-new "alpha")' });
    expect(await rpc(sockPath, "eval", { code: "(tab-count)" })).toBe(1);
    expect(await rpc(sockPath, "eval", { code: "(tab-list)" })).toEqual([[0, "alpha"]]);
    const rows = await waitForFrame((r) => (r.at(-1) ?? "").includes("alpha"), "the frame of the one tab", 10_000);

    // the capture with the flag: no bar — the first row is the buffer's first row (the gutter), not a label
    const cap = await captureCli(sockPath, isoHome, ["--tab-bar"]);
    expect(cap.lines).toHaveLength(ROWS);
    expect(stripAnsi(cap.lines[0]!).trimEnd()).toMatch(/^ ?1 │/);
    expect(cap.lines[0]).not.toContain("alpha");
    expect(cap.lines[0]).not.toContain(ESC + "[7m");
    expect(MODE_LINE.test(stripAnsi(cap.lines.at(-1)!))).toBe(true);
    // the screen: its row 0 is the buffer's first row too (a client that reserves a blank row for one tab fails here) …
    expect(rows).toHaveLength(ROWS);
    expect(rows[0]).toMatch(/^ ?1 │/);
    // … and it is the capture's row 0
    expect(rows[0]).toBe(stripAnsi(cap.lines[0]!).trimEnd());
    expect(rows.at(-1)).toBe(stripAnsi(cap.lines.at(-1)!).trimEnd());
    // what the client wrote at the home of the cursor is the gutter row, with no label and no inverse video
    const firstRowWritten = lastFrameRaw().match(/\x1b\[1;1H([\s\S]*?)\x1b\[\d+;\d+H/)?.[1] ?? "";
    expect(firstRowWritten).not.toBe("");
    expect(stripAnsi(firstRowWritten).trimEnd()).toMatch(/^ ?1 │/);
    expect(firstRowWritten).not.toContain(ESC + "[7m");
    expect(firstRowWritten).not.toContain("alpha");
  });

  test("P3-2: with several tabs, the capture with the flag shows the bar WRITTEN FROM THE RULE on row 0 (the inactive tab dimmed, the active tab in inverse video, 80 cells in all), and the client wrote that same row at the home of the cursor; the buffer starts on row 1 and the status line is last", async () => {
    await waitForFrame(() => true, "the first frame", 20_000);
    await key(ESC);
    await rpc(sockPath, "eval", { code: '(tab-new "alpha")' });
    await sleep(300);
    await rpc(sockPath, "eval", { code: '(tab-new "beta")' });
    expect(await rpc(sockPath, "eval", { code: "(tab-count)" })).toBe(2);

    const check = async (label: string, expectedRow0: string, extra: string[]): Promise<void> => {
      const rows = await waitForFrame((r) => (r[0] ?? "").includes("alpha") && (r[0] ?? "").includes("beta"), `the bar on the screen (${label})`, 10_000);
      expect(rows).toHaveLength(ROWS);
      const cap = await captureCli(sockPath, isoHome, ["--tab-bar", ...extra]);
      expect(cap.lines).toHaveLength(ROWS);

      // the oracle is the LITERAL row, not the function: the look is stated here
      expect(cap.lines[0]).toBe(expectedRow0);
      expect(stripAnsi(expectedRow0)).toHaveLength(COLS);
      // row 0: the same cells on the screen
      expect(rows[0]).toBe(stripAnsi(expectedRow0).trimEnd());
      // escape sequences included: the client wrote that same row at the home of the cursor
      expect(lastFrameRaw().includes(ESC + "[1;1H" + expectedRow0)).toBe(true);
      // the rows of the buffer start on row 1 …
      expect(rows[1]).toBe(stripAnsi(cap.lines[1]!).trimEnd());
      expect(stripAnsi(cap.lines[1]!).trimEnd()).toMatch(/^ ?1 │/);
      // … and the status line is the last row
      expect(MODE_LINE.test(rows.at(-1)!)).toBe(true);
      expect(rows.at(-1)).toBe(stripAnsi(cap.lines.at(-1)!).trimEnd());
    };

    await check("the active frame, beta active", BAR_BETA_ACTIVE, []);

    // the frame named: the TUI's frame is the one that reported a terminal size
    const frames = (await rpc(sockPath, "frames", {})) as Array<{ id: string; terminalSize: { width: number; height: number } | null }>;
    const sized = frames.filter((f) => f.terminalSize !== null);
    expect(sized).toHaveLength(1);
    await check("the frame named, beta active", BAR_BETA_ACTIVE, ["--frame", sized[0]!.id]);

    // the tab switched with the client's own keys: the highlighted tab follows
    await key("g");
    await key("t");
    await check("after gt, alpha active", BAR_ALPHA_ACTIVE, []);
  });

  test("P3-1: without the flag the rows are the same — the flag changes no row of a frame with several tabs (that is what was measured)", async () => {
    await waitForFrame(() => true, "the first frame", 20_000);
    await key(ESC);
    await rpc(sockPath, "eval", { code: '(tab-new "alpha")' });
    await sleep(300);
    await rpc(sockPath, "eval", { code: '(tab-new "beta")' });
    await waitForFrame((r) => (r[0] ?? "").includes("beta"), "the bar on the screen", 10_000);

    const withFlag = await captureCli(sockPath, isoHome, ["--tab-bar"]);
    const without = await captureCli(sockPath, isoHome, []);
    expect(without.lines).toEqual(withFlag.lines);
    // and the RPC itself: the same rows with and without the param, with the frame named and with the active frame
    const byRpc = async (params: Record<string, unknown>) => (await rpc(sockPath, "capture", { format: "ansi", ...params })) as { lines: string[] };
    const frames = (await rpc(sockPath, "frames", {})) as Array<{ id: string; terminalSize: { width: number; height: number } | null }>;
    const sized = frames.find((f) => f.terminalSize !== null)!;
    expect((await byRpc({ tabBar: true })).lines).toEqual(withFlag.lines);
    expect((await byRpc({})).lines).toEqual(withFlag.lines);
    // `tabBar: false` is accepted and ignored: the capture is the one without the flag
    expect((await byRpc({ tabBar: false })).lines).toEqual(without.lines);
    expect((await byRpc({ frameId: sized.id, tabBar: true })).lines).toEqual(withFlag.lines);
    expect((await byRpc({ frameId: sized.id })).lines).toEqual(withFlag.lines);
    // a frame that does not exist: the editor's state, the bar under the same rule
    expect(stripAnsi((await byRpc({ frameId: "no-such-frame", tabBar: true })).lines[0]!).trimEnd()).toBe(" alpha  beta");
  });

  test("P3-7: on the live frame with several tabs, the FIRST DIVISION of the html capture with the flag shows the active tab in inverse video (a span with the page's text colour as its background) and an inactive tab dimmed", async () => {
    await waitForFrame(() => true, "the first frame", 20_000);
    await key(ESC);
    await rpc(sockPath, "eval", { code: '(tab-new "alpha")' });
    await sleep(300);
    await rpc(sockPath, "eval", { code: '(tab-new "beta")' });
    await waitForFrame((r) => (r[0] ?? "").includes("beta"), "the bar on the screen", 10_000);
    const r = await run(CLI, ["-s", sockPath, "--capture-html", "--tab-bar"], privateEnv(sockPath, isoHome));
    expect(r.exitCode).toBe(0);
    // The page carries one header line above the frame (SPEC-411 piece 2); the frame's divisions are the styled ones.
    const firstDivision = r.stdout.match(/<div style="min-height:1\.2em">[\s\S]*?<\/div>/)?.[0] ?? "";
    // the page's own colours, read from its style
    const pageText = r.stdout.match(/color:\s*(#[0-9a-f]{6});/)?.[1];
    const pageBackground = r.stdout.match(/background:\s*(#[0-9a-f]{6});/)?.[1];
    expect(pageText).toBe("#abb2bf");
    expect(pageBackground).toBe("#282c34");
    expect(firstDivision).toContain(`<span style="opacity:0.6"> alpha </span>`);
    expect(firstDivision).toContain(`<span style="color:${pageBackground};background:${pageText}"> beta </span>`);
    expect(r.stdout).not.toContain(ESC);
  });

  test("P3-7: on the live frame, the LAST division of `tmaxclient --capture-html --tab-bar` — the status row — holds the mode name in a span with a green colour, a bold weight and a blue background", async () => {
    await waitForFrame(() => true, "the first frame", 20_000);
    await key(ESC);
    await rpc(sockPath, "eval", { code: '(tab-new "alpha")' });
    await sleep(300);
    await rpc(sockPath, "eval", { code: '(tab-new "beta")' });
    await waitForFrame((r) => (r[0] ?? "").includes("beta"), "the bar on the screen", 10_000);
    const r = await run(CLI, ["-s", sockPath, "--capture-html", "--tab-bar"], privateEnv(sockPath, isoHome));
    expect(r.exitCode).toBe(0);
    // The frame's divisions: the header line of piece 2 above them is not one.
    const divisions = r.stdout.match(/<div style="min-height:1\.2em">[\s\S]*?<\/div>/g) ?? [];
    expect(divisions).toHaveLength(ROWS);
    const last = divisions.at(-1)!;
    expect(last).toContain(`<span style="color:rgb(0,255,0);background:rgb(0,0,255);font-weight:bold">--NORMAL--</span>`);
    expect(last).toContain("beta");
  });

  test("the server guard: tabBar on the wire must be a boolean", async () => {
    await rpc(sockPath, "capture", { format: "ansi", tabBar: true }); // accepted
    await expect(rpc(sockPath, "capture", { format: "ansi", tabBar: "yes" })).rejects.toThrow(/tabBar/);
  });

  test("P3-4: a SCAN OF THE SOURCE (comments stripped) — the files under src/ that name the bar's function are the capture and the terminal client; it pins the callers and cannot see an exact copy under another name", () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts")) files.push(path);
      }
    };
    walk(join(REPO, "src"));
    const withoutComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const callers = files
      // the definition itself is not a call; a comment holding the name is not one either
      .filter((f) => withoutComments(readFileSync(f, "utf8")).replace("function renderTabBarAnsi(", "").includes("renderTabBarAnsi("))
      .map((f) => f.slice(REPO.length + 1))
      .sort();
    expect(callers).toEqual(["src/client/tui-client.ts", "src/render/capture-frame.ts"]);
  });
});

describe("#411 P3-5 and P3-6 (the tmax door: the launcher)", () => {
  test("parseArgs knows --tab-bar, and --tab-bar without a capture is refused with exit 1", () => {
    const { parseArgs } = __internals;
    expect(parseArgs(["--capture", "--tab-bar"]).tabBar).toBe(true);
    expect(parseArgs(["--tab-bar", "--capture-html"]).capture).toBe("html");
    expect(parseArgs(["--capture"]).tabBar).toBe(false);
    const origExit = process.exit;
    const codes: number[] = [];
    (process as unknown as { exit: (code?: number) => never }).exit = ((code?: number) => { codes.push(code ?? 0); throw new Error(`exit ${code}`); }) as never;
    try {
      expect(() => parseArgs(["--tab-bar"])).toThrow(/exit 1/);
      expect(() => parseArgs(["--tab-bar", "-e", "(+ 1 2)"])).toThrow(/exit 1/);
      expect(() => parseArgs(["--tab-bar", "file.txt"])).toThrow(/exit 1/);
    } finally {
      (process as unknown as { exit: typeof process.exit }).exit = origExit;
    }
    expect(codes).toEqual([1, 1, 1]);
  });

  test("`tmax --tab-bar` alone: exit 1, one line on the error output that names the flag, nothing on the standard output, and nothing is started (no socket, no lock)", async () => {
    const home = mkdtempSync(join(tmpdir(), "i411-p3-home-"));
    const socketDir = mkdtempSync(join(tmpdir(), "i411-p3-sock-"));
    const socket = join(socketDir, "s");
    try {
      const r = await run(MAIN, ["--tab-bar"], privateEnv(socket, home));
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
      // The refusal of piece 3, not the "unknown flag" of yesterday's launcher (round 1 of the grading).
      expect(r.stderr).toContain("--tab-bar requires --capture or --capture-html");
      expect(readdirSync(socketDir)).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(socketDir, { recursive: true, force: true });
    }
  });

  test("P3-6 (tmax): the usage text names the flag", async () => {
    const home = mkdtempSync(join(tmpdir(), "i411-p3-home-"));
    try {
      const r = await run(MAIN, ["--help"], privateEnv(testSocketPath("tab-bar-none"), home));
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain("--tab-bar");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
