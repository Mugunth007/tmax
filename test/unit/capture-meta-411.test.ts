/**
 * @file capture-meta-411.test.ts
 * @description SPEC-411, piece 2: the page of `tmax --capture-html` says what it is.
 *
 * P2-1 the five things, in the comment and in the header; the title names the buffer.
 * P2-2 the comment and the header say the same values.
 * P2-3 the text form is as today (rows only).
 * P2-4 the rows of the frame in the page are as today.
 * P2-5 the page loads nothing from outside.
 * P2-6 the commit is the one of the tree the daemon runs from; `unknown` when git cannot answer.
 * P2-7 a buffer with a file names both; one with no file names the buffer only.
 * P2-8 the size in the page is the size of the capture.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, type Subprocess } from "bun";
import { Socket } from "net";
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState } from "../../src/core/types.ts";
import {
  type CaptureMeta,
  captureMeta,
  formatCaptureTime,
  resolveSourceTreeRoot,
  readCommitFromGit,
  resolveCommit,
  tmaxCommit,
  TMAX_VERSION,
  UNKNOWN,
} from "../../src/render/capture-meta.ts";
import { connectWithTimeout, testSocketPath } from "../fixtures/server-test-helpers.ts";
import pkg from "../../package.json" with { type: "json" };

// ── helpers ────────────────────────────────────────────────────────────────

const META: CaptureMeta = {
  buffer: "describe.tlisp",
  file: "/repo/src/tlisp/core/commands/describe.tlisp",
  version: "0.2.0",
  commit: "67c100e9",
  width: 80,
  height: 24,
  time: "2026-12-02T14:03:07Z",
};

/** The lines of the comment that sits before the page, as `key: value` pairs. */
function commentPairs(doc: string): Record<string, string> {
  const m = /<!--\n([\s\S]*?)\n-->/.exec(doc);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const i = line.indexOf(": ");
    out[line.slice(0, i)] = line.slice(i + 2);
  }
  return out;
}

/** The text of the one visible line above the frame, as `key: value` pairs. */
function headerPairs(doc: string): Record<string, string> {
  const m = /<header[^>]*>([\s\S]*?)<\/header>/.exec(doc);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const item of m[1]!.split("  ")) {
    const i = item.indexOf(": ");
    out[item.slice(0, i)] = item.slice(i + 2);
  }
  return out;
}

/** The body of a page: everything between <body> and </body>, with the header line removed. */
function frameRows(doc: string): string {
  const body = /<body>\n([\s\S]*)\n<\/body>/.exec(doc)?.[1] ?? "";
  return body.split("\n").filter(l => !l.includes("<header")).join("\n");
}

function title(doc: string): string {
  return /<title>([\s\S]*?)<\/title>/.exec(doc)?.[1] ?? "";
}

// ── the page, from lines and a meta ────────────────────────────────────────

describe("capture page: the five things (P2-1, P2-2, P2-4, P2-5, P2-7, P2-8)", () => {
  const lines = captureFrame({
    currentBuffer: TextBufferImpl.create("(defun foo)") as any,
    cursorPosition: { line: 0, column: 0 },
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
    commandLine: "",
    mxCommand: "",
    currentBufferName: "describe.tlisp",
    currentFilename: "/repo/src/tlisp/core/commands/describe.tlisp",
  } as EditorState, 80, 24);

  test("P2-1: the comment before the page carries each thing as `key: value` on its own line", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const pairs = commentPairs(doc);
    expect(pairs["buffer"]).toBe("describe.tlisp");
    expect(pairs["file"]).toBe("/repo/src/tlisp/core/commands/describe.tlisp");
    expect(pairs["version"]).toBe("0.2.0");
    expect(pairs["commit"]).toBe("67c100e9");
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toBe("2026-12-02T14:03:07Z");
    // the comment sits before the page
    expect(doc.indexOf("<!--")).toBeLessThan(doc.indexOf("<html"));
  });

  test("P2-1: ONE visible line above the frame carries the five things", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    expect(doc.match(/<header/g)?.length).toBe(1);
    const pairs = headerPairs(doc);
    expect(pairs["buffer"]).toBe("describe.tlisp");
    expect(pairs["file"]).toBe("/repo/src/tlisp/core/commands/describe.tlisp");
    expect(pairs["version"]).toBe("0.2.0");
    expect(pairs["commit"]).toBe("67c100e9");
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toBe("2026-12-02T14:03:07Z");
    // above the frame: the header comes before the first row
    expect(doc.indexOf("<header")).toBeLessThan(doc.indexOf('<div style="min-height:1.2em">'));
  });

  test("P2-1: the title names the buffer", () => {
    expect(title(ansiLinesToHtmlDocument(lines, META))).toBe("describe.tlisp");
  });

  test("P2-2: the comment and the header say the same values", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    expect(headerPairs(doc)).toEqual(commentPairs(doc));
  });

  test("P2-2: a value with an HTML sign is the same text in the comment, the header and the title", () => {
    const meta = { ...META, buffer: "a<b>&c", file: "/x/y&z/<w>" };
    const doc = ansiLinesToHtmlDocument(lines, meta);
    expect(commentPairs(doc)["buffer"]).toBe("a&lt;b&gt;&amp;c");
    expect(headerPairs(doc)["buffer"]).toBe("a&lt;b&gt;&amp;c");
    expect(title(doc)).toBe("a&lt;b&gt;&amp;c");
    expect(commentPairs(doc)["file"]).toBe(headerPairs(doc)["file"]);
    // the page has no raw sign of a tag outside the rows
    expect(doc).not.toContain("<b>");
    expect(doc).not.toContain("<w>");
  });

  test("P2-4: the rows of the frame are as today: the same divisions with the same content", () => {
    const withMeta = ansiLinesToHtmlDocument(lines, META);
    const today = ansiLinesToHtmlDocument(lines);
    expect(frameRows(withMeta)).toBe(frameRows(today));
    const rows = withMeta.split("\n").filter(l => l.includes('<div style="min-height:1.2em">'));
    expect(rows.length).toBe(lines.length);
  });

  test("P2-4: the look is as today: one theme, the font, the size; nothing new in the style", () => {
    const withMeta = ansiLinesToHtmlDocument(lines, META);
    const today = ansiLinesToHtmlDocument(lines);
    const style = (d: string) => /<style>([\s\S]*?)<\/style>/.exec(d)?.[1] ?? "";
    expect(style(withMeta).replace(/\n\s*header \{[^}]*\}/, "")).toBe(style(today));
    expect(withMeta).toContain("font-size: 13px");
    expect(withMeta).toContain("#282c34");
    expect(withMeta).toContain("'Menlo', 'Monaco', 'Courier New', monospace");
  });

  test("P2-5: the page loads nothing from outside: no script, no font, no image, no link", () => {
    const doc = ansiLinesToHtmlDocument(lines, META).toLowerCase();
    expect(doc).not.toContain("<script");
    expect(doc).not.toContain("<link");
    expect(doc).not.toContain("<img");
    expect(doc).not.toContain("@import");
    expect(doc).not.toContain("url(");
    expect(doc).not.toContain("@font-face");
    expect(doc).not.toContain("http://");
    expect(doc).not.toContain("https://");
    expect(doc).not.toContain("src=");
    expect(doc).not.toContain("href=");
  });

  test("P2-7: a buffer with a file names both", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    expect(commentPairs(doc)["buffer"]).toBe("describe.tlisp");
    expect(commentPairs(doc)["file"]).toBe("/repo/src/tlisp/core/commands/describe.tlisp");
    expect(title(doc)).toBe("describe.tlisp");
  });

  test("P2-7: a buffer with no file names the buffer only: no file line, no file in the header", () => {
    const { file: _file, ...noFile } = META;
    const doc = ansiLinesToHtmlDocument(lines, noFile);
    expect(commentPairs(doc)["buffer"]).toBe("describe.tlisp");
    expect(commentPairs(doc)["file"]).toBeUndefined();
    expect(doc).not.toContain("file:");
    expect(title(doc)).toBe("describe.tlisp");
    expect(headerPairs(doc)).toEqual(commentPairs(doc));
  });

  test("P2-8: the size in the page is the size it is given", () => {
    const doc = ansiLinesToHtmlDocument(lines, { ...META, width: 160, height: 50 });
    expect(commentPairs(doc)["width"]).toBe("160");
    expect(commentPairs(doc)["height"]).toBe("50");
    expect(headerPairs(doc)["width"]).toBe("160");
    expect(headerPairs(doc)["height"]).toBe("50");
  });

  test("a page made without a meta is as today: no comment, no header, the old title", () => {
    const doc = ansiLinesToHtmlDocument(lines);
    expect(doc).not.toContain("<!--");
    expect(doc).not.toContain("<header");
    expect(title(doc)).toBe("tmax frame capture");
  });
});

// ── the meta itself ────────────────────────────────────────────────────────

describe("capture meta (P2-6, P2-7, P2-8)", () => {
  test("captureMeta takes the buffer and its file from the state, the size from the capture and the time from the clock", () => {
    const now = new Date("2026-12-02T14:03:07.987Z");
    const meta = captureMeta(
      { currentBufferName: "describe.tlisp", currentFilename: "/repo/describe.tlisp" },
      160, 50, now,
    );
    expect(meta.buffer).toBe("describe.tlisp");
    expect(meta.file).toBe("/repo/describe.tlisp");
    expect(meta.width).toBe(160);
    expect(meta.height).toBe(50);
    expect(meta.time).toBe("2026-12-02T14:03:07Z");
    expect(meta.version).toBe(pkg.version);
  });

  test("captureMeta: a buffer with no file has no file entry at all; nothing read is `unknown`", () => {
    const noFile = captureMeta({ currentBufferName: "*Help*" }, 80, 24, new Date(0));
    expect(noFile.buffer).toBe("*Help*");
    expect(noFile.file).toBeUndefined();
    expect("file" in noFile).toBe(false);
    const empty = captureMeta({ currentBufferName: "", currentFilename: "" }, 80, 24, new Date(0));
    expect(empty.buffer).toBe(UNKNOWN);
    expect("file" in empty).toBe(false);
    const neither = captureMeta({}, 80, 24, new Date(0));
    expect(neither.buffer).toBe(UNKNOWN);
    const nulls = captureMeta({ currentBufferName: null, currentFilename: null }, 80, 24, new Date(0));
    expect(nulls.buffer).toBe(UNKNOWN);
    expect("file" in nulls).toBe(false);
  });

  test("captureMeta: a file buffer is named by the base name of its file, as the status line names it, and names its file", () => {
    // the editor state with no frame: the buffer is keyed by its path and the filename is the same path
    const keyed = captureMeta({ currentBufferName: "src/tlisp/core/completion/minibuffer.tlisp", currentFilename: "src/tlisp/core/completion/minibuffer.tlisp" }, 80, 24, new Date(0));
    expect(keyed.buffer).toBe("minibuffer.tlisp");
    expect(keyed.file).toBe("src/tlisp/core/completion/minibuffer.tlisp");
    // the filename read from the state wins as the file; the base name of either is the name
    const both = captureMeta({ currentBufferName: "/real/path/a.tlisp", currentFilename: "/given/a.tlisp" }, 80, 24, new Date(0));
    expect(both.buffer).toBe("a.tlisp");
    expect(both.file).toBe("/given/a.tlisp");
    // a buffer keyed by a path, with no filename in the state: the path is its file
    const byKey = captureMeta({ currentBufferName: "/repo/b.tlisp" }, 80, 24, new Date(0));
    expect(byKey.buffer).toBe("b.tlisp");
    expect(byKey.file).toBe("/repo/b.tlisp");
    // a buffer with no name is named by its file
    const byFile = captureMeta({ currentFilename: "/repo/a.tlisp" }, 80, 24, new Date(0));
    expect(byFile.buffer).toBe("a.tlisp");
    expect(byFile.file).toBe("/repo/a.tlisp");
  });

  test("formatCaptureTime: UTC, to the second, with a Z", () => {
    expect(formatCaptureTime(new Date("2026-12-02T14:03:07.987Z"))).toBe("2026-12-02T14:03:07Z");
    expect(formatCaptureTime(new Date("2026-12-02T23:59:59.001Z"))).toBe("2026-12-02T23:59:59Z");
    expect(formatCaptureTime(new Date(0))).toBe("1970-01-01T00:00:00Z");
  });

  test("P2-6: TMAX_VERSION is the version of package.json", () => {
    expect(TMAX_VERSION).toBe(pkg.version);
  });

  test("P2-6: readCommitFromGit answers the short commit of a git tree, read from its root", () => {
    const root = resolveSourceTreeRoot(import.meta.dir + "/../../src/render");
    expect(root).toBe(resolve(import.meta.dir + "/../.."));
    const expected = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root ?? undefined, stdout: "pipe" })
      .stdout.toString().trim();
    expect(expected).toMatch(/^[0-9a-f]{7,40}$/);
    expect(readCommitFromGit(root as string)).toBe(expected);
  });

  test("P2-6: readCommitFromGit answers null where git cannot: a folder that is no git tree, or a folder that is not there", () => {
    const plain = mkdtempSync(join(tmpdir(), "capture-meta-nogit-"));
    try {
      expect(readCommitFromGit(plain)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
    expect(readCommitFromGit(join(tmpdir(), "capture-meta-not-there-411"))).toBeNull();
  });

  test("P2-6: the source root is null in a compiled binary (/$bunfs) and where there is no package.json", () => {
    expect(resolveSourceTreeRoot("/$bunfs/root/render")).toBeNull();
    expect(resolveSourceTreeRoot("/$bunfs")).toBeNull();
    const plain = mkdtempSync(join(tmpdir(), "capture-meta-nopkg-"));
    try {
      // from a folder at the depth of src/render, with no package.json at its root
      expect(resolveSourceTreeRoot(plain)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test("P2-6: tmaxCommit answers, on every call, the same commit: the short HEAD of the tree this test runs in (source tree)", () => {
    const expected = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { stdout: "pipe" }).stdout.toString().trim();
    expect(expected).toMatch(/^[0-9a-f]{7,40}$/);
    expect(tmaxCommit()).toBe(expected);
    expect(tmaxCommit()).toBe(expected);
  });

  test("P2-6: resolveCommit says the built-in commit first, else the one git read, else unknown — never a commit nobody read", () => {
    expect(resolveCommit("beef000", () => "abc1234")).toBe("beef000");
    expect(resolveCommit(undefined, () => "beef000")).toBe("beef000");
    expect(resolveCommit("", () => "beef000")).toBe("beef000");
    expect(resolveCommit("unknown", () => "beef000")).toBe("beef000");
    expect(resolveCommit(undefined, () => null)).toBe(UNKNOWN);
    expect(resolveCommit(undefined, () => "not a commit")).toBe(UNKNOWN);
    expect(resolveCommit(undefined, () => "  abc1234\n")).toBe("abc1234");
    expect(UNKNOWN).toBe("unknown");
  });
});

// ── the daemon: the capture on a live editor ───────────────────────────────

describe("daemon capture: the page on a live editor (P2-1, P2-3, P2-6, P2-7, P2-8)", () => {
  let sock: Socket;
  let daemonProcess: Subprocess | null = null;
  let requestId = 0;
  const SOCKET = testSocketPath("capture-meta-411");
  let privateHome: string | undefined;
  let previousHome: string | undefined;
  let previousWorkspaceDir: string | undefined;

  function sendRpc(socket: Socket, method: string, params: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++requestId;
      let buf = "";
      const timer = setTimeout(() => { socket.removeListener("data", handler); reject(new Error(`Timeout waiting for ${method}`)); }, 10000);
      const handler = (data: Buffer) => {
        buf += data.toString();
        for (const line of buf.split("\n")) {
          if (!line.trim()) continue;
          let resp: any;
          try { resp = JSON.parse(line); } catch { continue; }
          if (resp.id === id) {
            clearTimeout(timer);
            socket.removeListener("data", handler);
            if (resp.error) reject(new Error(resp.error.message));
            else resolve(resp.result);
            return;
          }
        }
      };
      socket.on("data", handler);
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }) + "\n");
    });
  }

  async function waitForSocket(path: string, attempts = 100): Promise<void> {
    for (let i = 0; i < attempts; i++) {
      if (existsSync(path)) return;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`Socket ${path} never appeared`);
  }

  beforeAll(async () => {
    if (existsSync(SOCKET)) unlinkSync(SOCKET);
    privateHome = mkdtempSync(join(tmpdir(), "capture-meta-home-"));
    previousHome = process.env.HOME;
    previousWorkspaceDir = process.env.TMAX_WORKSPACE_DIR;
    daemonProcess = spawn({
      cmd: ["bun", "src/main.ts", "--daemon"],
      env: {
        ...process.env,
        HOME: privateHome,
        TMAX_WORKSPACE_DIR: join(privateHome, ".config", "tmax", "workspaces"),
        TMAX_SOCKET: SOCKET,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    await waitForSocket(SOCKET);
    sock = await connectWithTimeout(SOCKET);
  }, 15000);

  afterAll(() => {
    sock?.destroy();
    const proc = daemonProcess;
    if (proc) {
      try { proc.kill("SIGTERM"); } catch { /* gone */ }
      setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* gone */ } }, 500);
      daemonProcess = null;
    }
    if (existsSync(SOCKET)) {
      try { unlinkSync(SOCKET); } catch { /* gone */ }
    }
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousWorkspaceDir === undefined) delete process.env.TMAX_WORKSPACE_DIR;
    else process.env.TMAX_WORKSPACE_DIR = previousWorkspaceDir;
    try { rmSync(privateHome!, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  test("P2-1, P2-6, P2-8: the page of a file buffer carries the five things; the commit is this tree's; the size is the capture's", async () => {
    await sendRpc(sock, "open", { filepath: "src/tlisp/core/completion/minibuffer.tlisp" });
    const result = await sendRpc(sock, "capture", { format: "html" });
    expect(Object.keys(result).sort()).toEqual(["height", "html", "width"]);
    const doc: string = result.html;
    const pairs = commentPairs(doc);
    expect(pairs["buffer"]).toBe("minibuffer.tlisp");
    expect(pairs["file"]).toContain("minibuffer.tlisp");
    expect(pairs["version"]).toBe(pkg.version);
    const expected = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { stdout: "pipe" }).stdout.toString().trim();
    expect(pairs["commit"]).toBe(expected);
    expect(String(result.width)).toBe(pairs["width"]!);
    expect(String(result.height)).toBe(pairs["height"]!);
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(headerPairs(doc)).toEqual(pairs);
    expect(title(doc)).toBe("minibuffer.tlisp");
  });

  test("P2-1: the time of the page is the clock of the daemon, within the minute of this test", async () => {
    const before = Date.now();
    const result = await sendRpc(sock, "capture", { format: "html" });
    const after = Date.now();
    const at = Date.parse(commentPairs(result.html)["time"]!);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(after + 1000);
  });

  test("P2-7: a buffer with no file names the buffer only", async () => {
    await sendRpc(sock, "eval", { code: '(buffer-switch "*scratch*")' });
    const result = await sendRpc(sock, "capture", { format: "html" });
    const pairs = commentPairs(result.html);
    expect(pairs["buffer"]).toBe("*scratch*");
    expect(pairs["file"]).toBeUndefined();
    expect(result.html).not.toContain("file:");
    expect(title(result.html)).toBe("*scratch*");
    expect(headerPairs(result.html)).toEqual(pairs);
  });

  test("P2-3: the text form is as today: the rows and nothing else — no header, no comment, no meta", async () => {
    await sendRpc(sock, "open", { filepath: "src/tlisp/core/completion/minibuffer.tlisp" });
    const text = await sendRpc(sock, "capture", { format: "ansi" });
    expect(Object.keys(text).sort()).toEqual(["height", "lines", "width"]);
    expect(text.lines.length).toBe(24);
    expect(text.lines.every((l: string) => typeof l === "string")).toBe(true);
    const stripped = text.lines.map((l: string) => l.replace(/\x1b\[[0-9;]*m/g, ""));
    for (const l of stripped) {
      expect(l).not.toContain("buffer: ");
      expect(l).not.toContain("version: ");
      expect(l).not.toContain("commit: ");
      expect(l).not.toContain("<!--");
    }
  });

  test("P2-4: the rows in the page are the rows of the text form", async () => {
    const text = await sendRpc(sock, "capture", { format: "ansi" });
    const html = await sendRpc(sock, "capture", { format: "html" });
    const rows = html.html.split("\n").filter((l: string) => l.includes('<div style="min-height:1.2em">'));
    expect(rows.length).toBe(text.lines.length);
    expect(text.lines.length).toBe(text.height);
    // the same lines, rendered the same way: the page without a meta is the page of today
    expect(frameRows(html.html)).toBe(frameRows(ansiLinesToHtmlDocument(text.lines)));
  });

  test("P2-8: a size asked of the server is the size the page says", async () => {
    const result = await sendRpc(sock, "capture", { format: "html", width: 100, height: 30 });
    const pairs = commentPairs(result.html);
    expect(pairs["width"]).toBe("100");
    expect(pairs["height"]).toBe("30");
    expect(result.html.split("\n").filter((l: string) => l.includes('<div style="min-height:1.2em">')).length).toBe(30);
  });
});
