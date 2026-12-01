/**
 * @file capture-meta-411.test.ts
 * @description SPEC-411, piece 2: the page of `tmax --capture-html` says what it is.
 *
 * P2-1 the five things, in the comment and in the header; the title names the buffer.
 * P2-2 the comment and the header say the same values (both must exist first).
 * P2-3 the text form is as today (rows only).
 * P2-4 the rows of the frame in the page are as today; the look is as it was (the style block is byte-identical; the header is a division with no style of its own).
 * P2-5 the page loads nothing from outside: a WHITELIST of tags and attributes, the head and the style pinned; the attacker's shapes are refused.
 * P2-6 the commit is the one of the tree the daemon runs from (asked from the root, whatever the working directory; once), or `unknown`.
 * P2-7 a buffer with a file names both; one with no file names the buffer only.
 * P2-8 the size in the page is the size of the capture.
 *
 * Oracles: the version is read from package.json by the file system, the commit
 * is asked of git by the test; nothing is compared with the module's own export.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawn, type Subprocess } from "bun";
import { Socket } from "net";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "fs";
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
  askedOnce,
  tmaxCommit,
  TMAX_VERSION,
  UNKNOWN,
} from "../../src/render/capture-meta.ts";
import { connectWithTimeout, testSocketPath } from "../fixtures/server-test-helpers.ts";

// ── oracles that are not the module ────────────────────────────────────────

const WORKTREE = resolve(import.meta.dir, "../..");

/** The version, read from package.json by the file system (not through the module's import). */
const pkgVersion: string = JSON.parse(readFileSync(join(WORKTREE, "package.json"), "utf8")).version;

/** The short HEAD of this tree, asked of git by the test. */
const gitHead = (cwd: string = WORKTREE): string =>
  spawnSyncText(["git", "rev-parse", "--short", "HEAD"], cwd);

function spawnSyncText(cmd: string[], cwd: string): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return r.stdout.toString().trim();
}

// ── the page, read ─────────────────────────────────────────────────────────

/** The lines of the comment before the page, as `key: value` pairs. */
function commentPairs(doc: string): Record<string, string> {
  const m = /<!--\n([\s\S]*?)\n-->/.exec(doc);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1]!.split("\n")) {
    const i = line.indexOf(": ");
    out[line.slice(0, i)] = line.slice(i + 2);
  }
  return out;
}

/** The one visible line above the frame: a division with no attribute, right after <body>. */
function headerText(doc: string): string | null {
  return /<body>\n  <div>(buffer: [^\n]*?)<\/div>\n/.exec(doc)?.[1] ?? null;
}

function headerPairs(doc: string): Record<string, string> {
  const out: Record<string, string> = {};
  const text = headerText(doc);
  if (text === null) return out;
  for (const item of text.split("  ")) {
    const i = item.indexOf(": ");
    out[item.slice(0, i)] = item.slice(i + 2);
  }
  return out;
}

/** The body of a page without its header line: the rows of the frame. */
function frameRows(doc: string): string {
  const body = /<body>\n([\s\S]*)\n<\/body>/.exec(doc)?.[1] ?? "";
  return body.split("\n").filter(l => !l.startsWith("  <div>buffer: ")).join("\n");
}

const ROW_PREFIX = '      <div style="min-height:1.2em">';
const rowLines = (doc: string): string[] => doc.split("\n").filter(l => l.startsWith(ROW_PREFIX));

function title(doc: string): string {
  return /<title>([\s\S]*?)<\/title>/.exec(doc)?.[1] ?? "";
}

// ── P2-5: what the page may contain (a whitelist), and the look pinned ─────

/** The style of the page as it was before this piece: byte for byte. */
const CLOSED_STYLE = `
    body {
      background: #282c34;
      color: #abb2bf;
      font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
      font-size: 13px;
      line-height: 1.4;
      margin: 0;
      padding: 4px 8px;
      overflow: auto;
    }
    div {
      white-space: pre;
    }
  `;

/** The head as it was, with the text of the title left out. */
const CLOSED_HEAD = `
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title></title>
  <style>${CLOSED_STYLE}</style>
`;

const CLOSED_TAGS = new Set(["html", "head", "meta", "title", "style", "body", "div", "span"]);
const CLOSED_ATTRIBUTES = new Set([
  'html lang="en"',
  'meta charset="UTF-8"',
  'meta name="viewport" content="width=device-width, initial-scale=1.0"',
  'div style="min-height:1.2em"',
]);
const CLOSED_SPAN_STYLE = /^(color|background|font-weight|opacity):(rgb\(\d+,\d+,\d+\)|inherit|bold|0\.6)(;(color|background|font-weight|opacity):(rgb\(\d+,\d+,\d+\)|inherit|bold|0\.6))*$/;
const OUTSIDE = ["http://", "https://", "//", "url(", "src:", "image-set(", "srcset", "@import", "meta http-equiv"];

/**
 * What a page holds that it may not: every tag outside the whitelist, every
 * attribute outside the whitelist, a style block or a head that is not the one
 * of the page as it was, a comment that is not the one meta comment before
 * the page (none when no meta is expected), a body line that is neither the
 * header nor a row, and a sign of a resource from outside in the tags and the
 * style (the text of the rows is the editor's and is not searched).
 */
function pageViolations(doc: string, withMeta = true): string[] {
  const v: string[] = [];
  const tags = [...doc.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)>/g)].map(m => ({
    closing: m[1] === "/",
    name: m[2]!.toLowerCase(),
    attrs: (m[3] ?? "").trim(),
  }));
  for (const t of tags) {
    if (!CLOSED_TAGS.has(t.name)) v.push(`tag ${t.name}`);
    if (t.closing || t.attrs === "" || t.name === "span") continue;
    if (!CLOSED_ATTRIBUTES.has(`${t.name} ${t.attrs}`)) v.push(`attribute ${t.name} ${t.attrs}`);
  }
  for (const m of doc.matchAll(/<span( style="([^"]*)")?>/g)) {
    if (m[1] !== undefined && !CLOSED_SPAN_STYLE.test(m[2]!)) v.push(`span style ${m[2]}`);
  }
  const style = /<style>([\s\S]*?)<\/style>/.exec(doc)?.[1];
  if (style !== CLOSED_STYLE) v.push("style block");
  const head = /<head>([\s\S]*?)<\/head>/.exec(doc)?.[1] ?? "";
  if (head.replace(/<title>[\s\S]*?<\/title>/, "<title></title>") !== CLOSED_HEAD) v.push("head");
  const comments = [...doc.matchAll(/<!--[\s\S]*?-->/g)].map(m => m[0]);
  if (comments.length !== (withMeta ? 1 : 0) || (withMeta && doc.indexOf("<!--") > doc.indexOf("<html"))) v.push("comment");
  const body = /<body>\n([\s\S]*)\n<\/body>/.exec(doc)?.[1] ?? "";
  body.split("\n").forEach((l, i) => {
    if (i === 0 && l.startsWith("  <div>buffer: ") && l.endsWith("</div>")) return;
    if (l.startsWith(ROW_PREFIX) && l.endsWith("</div>")) return;
    v.push(`body line ${i + 1}`);
  });
  const structure = (tags.map(t => `${t.name} ${t.attrs}`).join("\n") + "\n" + (style ?? "")).toLowerCase();
  for (const bad of OUTSIDE) if (structure.includes(bad)) v.push(bad);
  return v;
}

// ── a frame of lines to render ─────────────────────────────────────────────

const makeState = (extra: Partial<EditorState> = {}): EditorState => ({
  currentBuffer: TextBufferImpl.create("(defun foo)") as any,
  cursorPosition: { line: 0, column: 0 },
  mode: "normal",
  statusMessage: "",
  viewportTop: 0,
  config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
  commandLine: "",
  mxCommand: "",
  ...extra,
} as EditorState);

const META: CaptureMeta = {
  buffer: "describe.tlisp",
  file: "/repo/src/tlisp/core/commands/describe.tlisp",
  version: "0.2.0",
  commit: "67c100e9",
  width: 80,
  height: 24,
  time: "2026-12-02T14:03:07Z",
};

describe("capture page: the five things (P2-1, P2-2, P2-4, P2-5, P2-7, P2-8)", () => {
  const lines = captureFrame(makeState({
    currentBufferName: "describe.tlisp",
    currentFilename: "/repo/src/tlisp/core/commands/describe.tlisp",
  }), 80, 24);

  test("P2-1: the comment before the page carries each thing as `key: value` on its own line", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const pairs = commentPairs(doc);
    expect(Object.keys(pairs).sort()).toEqual(["buffer", "commit", "file", "height", "time", "version", "width"]);
    expect(pairs["buffer"]).toBe("describe.tlisp");
    expect(pairs["file"]).toBe("/repo/src/tlisp/core/commands/describe.tlisp");
    expect(pairs["version"]).toBe("0.2.0");
    expect(pairs["commit"]).toBe("67c100e9");
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toBe("2026-12-02T14:03:07Z");
    // the comment sits before the page, and is the only comment
    expect(doc.indexOf("<!--")).toBeLessThan(doc.indexOf("<html"));
    expect(doc.match(/<!--/g)?.length).toBe(1);
    expect(doc.startsWith("<!DOCTYPE html>\n<!--\n")).toBe(true);
  });

  test("P2-1: ONE visible line above the frame carries the five things: a division like the rows, with no attribute", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const text = headerText(doc);
    expect(text).not.toBeNull();
    const pairs = headerPairs(doc);
    expect(Object.keys(pairs).sort()).toEqual(["buffer", "commit", "file", "height", "time", "version", "width"]);
    expect(pairs["buffer"]).toBe("describe.tlisp");
    expect(pairs["file"]).toBe("/repo/src/tlisp/core/commands/describe.tlisp");
    expect(pairs["version"]).toBe("0.2.0");
    expect(pairs["commit"]).toBe("67c100e9");
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toBe("2026-12-02T14:03:07Z");
    // above the frame: the header line comes before the first row, and there is one header line
    expect(doc.indexOf("  <div>buffer: ")).toBeLessThan(doc.indexOf(ROW_PREFIX));
    expect(doc.split("\n").filter(l => l.startsWith("  <div>")).length).toBe(1);
    expect(doc).not.toContain("<header");
    expect(doc).not.toMatch(/<div[^>]*style[^>]*>buffer:/);
  });

  test("P2-1: the title names the buffer", () => {
    expect(title(ansiLinesToHtmlDocument(lines, META))).toBe("describe.tlisp");
  });

  test("P2-2: the comment and the header exist, are whole, and say the same values", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const comment = commentPairs(doc);
    const header = headerPairs(doc);
    // both must be there and whole before they are compared
    expect(Object.keys(comment).length).toBe(7);
    expect(Object.keys(header).length).toBe(7);
    expect(headerText(doc)).not.toBeNull();
    expect(headerText(doc)!.length).toBeGreaterThan(0);
    expect(comment["buffer"]).toBe("describe.tlisp");
    expect(header["buffer"]).toBe("describe.tlisp");
    expect(header).toEqual(comment);
    // and the header says each line of the comment, in the comment's order
    const commentLines = /<!--\n([\s\S]*?)\n-->/.exec(doc)![1]!.split("\n");
    expect(headerText(doc)).toBe(commentLines.join("  "));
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
    expect(pageViolations(doc)).toEqual([]);
  });

  test("a control character in a name adds no line to the comment and breaks no header: it is not written", () => {
    const meta = { ...META, buffer: "a.txt\n", file: "/repo/a.txt\r\n\t" };
    const doc = ansiLinesToHtmlDocument(lines, meta);
    const commentLines = /<!--\n([\s\S]*?)\n-->/.exec(doc)![1]!.split("\n");
    expect(commentLines.length).toBe(7);
    expect(commentLines.every(l => /^[a-z]+: .+/.test(l))).toBe(true);
    expect(commentPairs(doc)["buffer"]).toBe("a.txt");
    expect(commentPairs(doc)["file"]).toBe("/repo/a.txt");
    expect(doc).not.toContain("\r");
    expect(headerText(doc)).toBe(commentLines.join("  "));
    expect(title(doc)).toBe("a.txt");
    // every other control character too
    const all = { ...META, buffer: "x\x00\x01\x07\x1b[31m\x7f" };
    expect(commentPairs(ansiLinesToHtmlDocument(lines, all))["buffer"]).toBe("x[31m");
  });

  test("P2-4: the rows of the frame are as today: the same divisions with the same content", () => {
    const withMeta = ansiLinesToHtmlDocument(lines, META);
    const today = ansiLinesToHtmlDocument(lines);
    expect(frameRows(withMeta)).toBe(frameRows(today));
    expect(rowLines(withMeta).length).toBe(lines.length);
    expect(rowLines(withMeta)).toEqual(rowLines(today));
  });

  test("P2-4: the look is as it was: the whole style block is byte-identical, the head too; the header is a plain division", () => {
    const withMeta = ansiLinesToHtmlDocument(lines, META);
    const today = ansiLinesToHtmlDocument(lines);
    const style = (d: string) => /<style>([\s\S]*?)<\/style>/.exec(d)?.[1];
    expect(style(withMeta)).toBe(CLOSED_STYLE);
    expect(style(today)).toBe(style(withMeta));
    expect(style(withMeta)!.includes("\n    header")).toBe(false);
    expect(pageViolations(withMeta)).toEqual([]);
    expect(pageViolations(today, false)).toEqual([]);
  });

  test("P2-4: a style of its own for the header is refused: a font-size, a colour, a font-family, a border, an inline style", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const rules = [
      "header { font-size: 11px; }",
      "header { color: #ff0000; }",
      "header { font-family: Georgia; }",
      "header { padding: 4px; border: 1px solid red; }",
      "body { color: #ff0000; }",
    ];
    for (const rule of rules) {
      const styled = doc.replace("</style>", `    ${rule}\n  </style>`);
      expect(styled).not.toBe(doc);
      expect(pageViolations(styled)).toContain("style block");
    }
    for (const inline of ['style="font-family: serif"', 'style="color: red"', 'style="white-space: pre"']) {
      const styled = doc.replace("  <div>buffer: ", `  <div ${inline}>buffer: `);
      expect(styled).not.toBe(doc);
      expect(pageViolations(styled)).toEqual([`attribute div ${inline}`, "body line 1"]);
      expect(headerText(styled)).toBeNull();
    }
  });

  test("P2-5: the page holds only what it may: the whitelist of tags and attributes, the head and the style pinned, nothing from outside", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    expect(pageViolations(doc)).toEqual([]);
    // the page without a meta is closed too
    expect(pageViolations(ansiLinesToHtmlDocument(lines), false)).toEqual([]);
    // the tags of the page are the eight of the whitelist, and no other
    const names = new Set([...doc.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)/g)].map(m => m[1]!.toLowerCase()));
    expect([...names].sort()).toEqual(["body", "div", "head", "html", "meta", "span", "style", "title"]);
  });

  test("P2-5: the attacker's shapes are refused — each one, put into the page, is seen", () => {
    const doc = ansiLinesToHtmlDocument(lines, META);
    const shapes: Array<[string, string, string[]]> = [
      ["object data", doc.replace("</body>", '<object data="x.swf"></object></body>'), ["tag object", "attribute object data=\"x.swf\""]],
      ["picture source srcset", doc.replace("</body>", "<picture><source srcset=\"x.webp\"></picture></body>"), ["tag picture", "tag source", "srcset"]],
      ["meta refresh to //host", doc.replace("</head>", '<meta http-equiv="refresh" content="0; URL=//evil.example"></head>'), ["meta http-equiv", "head", "//"]],
      ["image-set in a rule", doc.replace("overflow: auto;", 'overflow: auto; background: image-set("x.png" 1x);'), ["style block", "image-set("]],
      ["src: local() in a rule", doc.replace("overflow: auto;", "overflow: auto; src: local(x);"), ["style block", "src:"]],
    ];
    for (const [name, shaped, expected] of shapes) {
      expect(shaped).not.toBe(doc);
      const v = pageViolations(shaped);
      for (const e of expected) expect(v).toContain(e);
    }
    // and the signs themselves, in the structure, are each found
    for (const sign of ["http://x.example/a", "https://x.example/a", "//x.example/a", "url(x.png)", "src: local(x)", "image-set(x)", "srcset", "@import x"]) {
      const shaped = doc.replace("overflow: auto;", `overflow: auto; /* ${sign} */`);
      expect(pageViolations(shaped)).toContain("style block");
    }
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
    expect(Object.keys(commentPairs(doc)).sort()).toEqual(["buffer", "commit", "height", "time", "version", "width"]);
    expect(commentPairs(doc)["buffer"]).toBe("describe.tlisp");
    expect(doc).not.toContain("file:");
    expect(title(doc)).toBe("describe.tlisp");
    expect(headerPairs(doc)).toEqual(commentPairs(doc));
    expect(pageViolations(doc)).toEqual([]);
  });

  test("P2-8: the size in the page is the size it is given", () => {
    const doc = ansiLinesToHtmlDocument(lines, { ...META, width: 160, height: 50 });
    expect(commentPairs(doc)["width"]).toBe("160");
    expect(commentPairs(doc)["height"]).toBe("50");
    expect(headerPairs(doc)["width"]).toBe("160");
    expect(headerPairs(doc)["height"]).toBe("50");
  });

  test("a page made without a meta is as today: no comment, no header, the old title, the same style and head", () => {
    const doc = ansiLinesToHtmlDocument(lines);
    expect(doc).not.toContain("<!--");
    expect(headerText(doc)).toBeNull();
    expect(title(doc)).toBe("tmax frame capture");
    expect(doc).toContain(`<head>${CLOSED_HEAD.replace("<title></title>", "<title>tmax frame capture</title>")}</head>`);
    expect(rowLines(doc).length).toBe(lines.length);
    expect(frameRows(doc)).toBe(doc.split("<body>\n")[1]!.split("\n</body>")[0]!);
  });
});

// ── the meta itself ────────────────────────────────────────────────────────

describe("capture meta (P2-1, P2-6, P2-7, P2-8)", () => {
  test("P2-1: captureMeta takes the buffer and its file from the state, the size from the capture and the time from the clock", () => {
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
    expect(meta.version).toBe(pkgVersion);
  });

  test("P2-1: the version is the one package.json declares, read by the file system", () => {
    expect(TMAX_VERSION).toBe(pkgVersion);
    expect(captureMeta({}, 80, 24).version).toBe(pkgVersion);
    expect(captureMeta({}, 80, 24).version).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("P2-7: the rule is the spec's: the file is the state's filename; else the key-path of a file buffer when it is a file on disk; else none", () => {
    const at = new Date(0);
    // a frame state: the name and the file differ — the buffer is its NAME, the file is the state's filename
    const frame = captureMeta({ currentBufferName: "notes.md", currentFilename: "/abs/dir/notes.md" }, 80, 24, at);
    expect(frame.buffer).toBe("notes.md");
    expect(frame.file).toBe("/abs/dir/notes.md");
    // a file buffer keyed by its path (the state with no frame): the path is a file on disk → it is the file; the buffer is the base name
    const keyed = captureMeta({ currentBufferName: join(WORKTREE, "package.json") }, 80, 24, at);
    expect(keyed.buffer).toBe("package.json");
    expect(keyed.file).toBe(join(WORKTREE, "package.json"));
    // a key-path that is no file on disk: no file; the buffer is the name as it is
    const gone = captureMeta({ currentBufferName: "/no/such/file.tlisp" }, 80, 24, at);
    expect("file" in gone).toBe(false);
    expect(gone.buffer).toBe("/no/such/file.tlisp");
    // a non-file buffer whose NAME holds a slash: names the buffer only (the name is not a file on disk)
    const slashed = captureMeta({ currentBufferName: "*Help / about*" }, 80, 24, at);
    expect(slashed.buffer).toBe("*Help / about*");
    expect("file" in slashed).toBe(false);
    // the state's filename wins over a key-path
    const both = captureMeta({ currentBufferName: join(WORKTREE, "package.json"), currentFilename: "src/x.tlisp" }, 80, 24, at);
    expect(both.buffer).toBe(join(WORKTREE, "package.json"));
    expect(both.file).toBe("src/x.tlisp");
  });

  test("P2-7: a probe of the disk that fails keeps the buffer's name and infers no file", () => {
    // A buffer's name is any text (buffer-create takes it as it is). When the name is taken for
    // the path of a file buffer, the look at the disk can FAIL, not only find nothing: a path
    // through a file (ENOTDIR), a name longer than the disk accepts, a NUL in it. A failed
    // probe is no file: it must never stop the capture. (Round 1 of the grading.)
    const at = new Date(0);
    for (const name of [
      join(WORKTREE, "package.json", "notes"),
      join(WORKTREE, "x".repeat(256)),
      "notes\u0000tail",
    ]) {
      const meta = captureMeta({ currentBufferName: name }, 80, 24, at);
      expect(meta.buffer).toBe(name);
      expect("file" in meta).toBe(false);
    }
  });

  test("P2-7: a buffer with no file has no file entry at all; nothing read is `unknown`; a value of another kind is absent", () => {
    const at = new Date(0);
    const noFile = captureMeta({ currentBufferName: "*Help*" }, 80, 24, at);
    expect(noFile.buffer).toBe("*Help*");
    expect(noFile.file).toBeUndefined();
    expect("file" in noFile).toBe(false);
    const empty = captureMeta({ currentBufferName: "", currentFilename: "" }, 80, 24, at);
    expect(empty.buffer).toBe(UNKNOWN);
    expect("file" in empty).toBe(false);
    const neither = captureMeta({}, 80, 24, at);
    expect(neither.buffer).toBe(UNKNOWN);
    const nulls = captureMeta({ currentBufferName: null, currentFilename: null }, 80, 24, at);
    expect(nulls.buffer).toBe(UNKNOWN);
    expect("file" in nulls).toBe(false);
    const numbers = captureMeta({ currentBufferName: 42, currentFilename: 7 }, 80, 24, at);
    expect(numbers.buffer).toBe(UNKNOWN);
    expect("file" in numbers).toBe(false);
    // a file with no name: the buffer is the base name of the file
    const byFile = captureMeta({ currentFilename: "/repo/a.tlisp" }, 80, 24, at);
    expect(byFile.buffer).toBe("a.tlisp");
    expect(byFile.file).toBe("/repo/a.tlisp");
  });

  test("formatCaptureTime: UTC, to the second, with a Z", () => {
    expect(formatCaptureTime(new Date("2026-12-02T14:03:07.987Z"))).toBe("2026-12-02T14:03:07Z");
    expect(formatCaptureTime(new Date("2026-12-02T23:59:59.001Z"))).toBe("2026-12-02T23:59:59Z");
    expect(formatCaptureTime(new Date(0))).toBe("1970-01-01T00:00:00Z");
  });

  test("P2-6: readCommitFromGit answers the short commit of a git tree, read from its root", () => {
    const root = resolveSourceTreeRoot(import.meta.dir + "/../../src/render");
    expect(root).toBe(WORKTREE);
    const expected = gitHead();
    expect(expected).toMatch(/^[0-9a-f]{7,40}$/);
    expect(readCommitFromGit(root!)).toBe(expected);
  });

  test("P2-6: git is asked from the root, whatever the working directory of the process is", () => {
    const root = resolveSourceTreeRoot(import.meta.dir + "/../../src/render")!;
    const expected = gitHead(root);
    const elsewhere = mkdtempSync(join(tmpdir(), "capture-meta-elsewhere-"));
    const before = process.cwd();
    try {
      process.chdir(elsewhere);
      expect(spawnSyncText(["git", "rev-parse", "--short", "HEAD"], process.cwd())).toBe(""); // not a git tree here
      expect(readCommitFromGit(root)).toBe(expected);
    } finally {
      process.chdir(before);
      rmSync(elsewhere, { recursive: true, force: true });
    }
    expect(process.cwd()).toBe(before);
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

  test("P2-6: rows of the reader — the answer of git is a commit only when it is 7 to 40 lower-case hex digits; spaces around it are ignored", () => {
    const ask = (exitCode: number | null, stdout: string) => () => ({ exitCode, stdout });
    const ok7 = "abc1234";
    const ok40 = "0123456789abcdef0123456789abcdef01234567";
    expect(ok40.length).toBe(40);
    expect(readCommitFromGit("/x", ask(0, ok7 + "\n"))).toBe(ok7);
    expect(readCommitFromGit("/x", ask(0, "  " + ok7 + "  \n"))).toBe(ok7);
    expect(readCommitFromGit("/x", ask(0, ok40))).toBe(ok40);
    expect(readCommitFromGit("/x", ask(0, ok40.slice(0, 6)))).toBeNull();        // 6 digits
    expect(readCommitFromGit("/x", ask(0, ok40 + "0"))).toBeNull();              // 41 digits
    expect(readCommitFromGit("/x", ask(0, "ABCDEF1"))).toBeNull();               // upper case
    expect(readCommitFromGit("/x", ask(0, "abcdefg"))).toBeNull();               // not hex
    expect(readCommitFromGit("/x", ask(0, "not a commit"))).toBeNull();
    expect(readCommitFromGit("/x", ask(0, ""))).toBeNull();
    expect(readCommitFromGit("/x", ask(1, ok7))).toBeNull();                     // git failed
    expect(readCommitFromGit("/x", ask(null, ok7))).toBeNull();                  // killed
    expect(readCommitFromGit("/x", () => { throw new Error("no git"); })).toBeNull();
    // the real reader is asked in the root it is given
    const seen: string[] = [];
    readCommitFromGit("/given/root", root => { seen.push(root); return { exitCode: 1, stdout: "" }; });
    expect(seen).toEqual(["/given/root"]);
  });

  test("P2-6: the source root is null in a compiled binary (/$bunfs) and where there is no package.json", () => {
    expect(resolveSourceTreeRoot("/$bunfs/root/render")).toBeNull();
    expect(resolveSourceTreeRoot("/$bunfs")).toBeNull();
    const plain = mkdtempSync(join(tmpdir(), "capture-meta-nopkg-"));
    try {
      expect(resolveSourceTreeRoot(plain)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test("P2-6: askedOnce asks its reader ONE time over many asks, and keeps that answer even when the reader would answer otherwise", () => {
    let asks = 0;
    let answer: string | null = "abc1234";
    const commit = askedOnce(() => { asks++; return answer; });
    expect(commit()).toBe("abc1234");
    answer = "beef000";
    expect(commit()).toBe("abc1234");
    expect(commit()).toBe("abc1234");
    expect(asks).toBe(1);
    // an unknown answer is kept too: asked once, never again
    let nullAsks = 0;
    const unknown = askedOnce(() => { nullAsks++; return null; });
    expect(unknown()).toBe(UNKNOWN);
    expect(unknown()).toBe(UNKNOWN);
    expect(nullAsks).toBe(1);
  });

  test("P2-6: tmaxCommit answers, on every call, the same commit: the short HEAD of this tree, asked by the test (source tree)", () => {
    const expected = gitHead();
    expect(tmaxCommit()).toBe(expected);
    expect(tmaxCommit()).toBe(expected);
    expect(tmaxCommit()).toBe(expected);
  });

  test("P2-6: resolveCommit says the built-in commit first, else the one git read, else unknown — never a commit nobody read", () => {
    expect(resolveCommit("beef000", () => "abc1234")).toBe("beef000");
    expect(resolveCommit("  beef000\n", () => "abc1234")).toBe("beef000");
    expect(resolveCommit(undefined, () => "beef000")).toBe("beef000");
    expect(resolveCommit("", () => "beef000")).toBe("beef000");
    expect(resolveCommit("unknown", () => "beef000")).toBe("beef000");
    expect(resolveCommit(" $(git rev-parse --short HEAD)", () => "beef000")).toBe("beef000");
    expect(resolveCommit(undefined, () => null)).toBe(UNKNOWN);
    expect(resolveCommit(undefined, () => "not a commit")).toBe(UNKNOWN);
    expect(resolveCommit(undefined, () => "ABCDEF1")).toBe(UNKNOWN);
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

  const RELATIVE = "src/tlisp/core/completion/minibuffer.tlisp";
  const ABSOLUTE = join(WORKTREE, "src/tlisp/core/commands/describe.tlisp");

  test("P2-1, P2-6, P2-8: the page of a file buffer carries the five things; the commit is this tree's (asked of git by the test); the version is package.json's; the size is the capture's", async () => {
    await sendRpc(sock, "open", { filepath: RELATIVE });
    const result = await sendRpc(sock, "capture", { format: "html" });
    const doc: string = result.html;
    const pairs = commentPairs(doc);
    expect(Object.keys(pairs).sort()).toEqual(["buffer", "commit", "file", "height", "time", "version", "width"]);
    expect(pairs["buffer"]).toBe("minibuffer.tlisp");
    expect(pairs["version"]).toBe(pkgVersion);
    expect(pairs["commit"]).toBe(gitHead());
    expect(String(result.width)).toBe(pairs["width"]!);
    expect(String(result.height)).toBe(pairs["height"]!);
    expect(pairs["width"]).toBe("80");
    expect(pairs["height"]).toBe("24");
    expect(pairs["time"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(headerText(doc)).not.toBeNull();
    expect(headerPairs(doc)).toEqual(pairs);
    expect(title(doc)).toBe("minibuffer.tlisp");
    expect(pageViolations(doc)).toEqual([]);
  });

  test("P2-7: the file is said as the state holds it — the whole value, opened by a relative path and by an absolute path", async () => {
    await sendRpc(sock, "open", { filepath: RELATIVE });
    const relative = commentPairs((await sendRpc(sock, "capture", { format: "html" })).html);
    expect(relative["buffer"]).toBe("minibuffer.tlisp");
    expect(relative["file"]).toBe(RELATIVE);
    await sendRpc(sock, "open", { filepath: ABSOLUTE });
    const absolute = commentPairs((await sendRpc(sock, "capture", { format: "html" })).html);
    expect(absolute["buffer"]).toBe("describe.tlisp");
    expect(absolute["file"]).toBe(ABSOLUTE);
    expect(title((await sendRpc(sock, "capture", { format: "html" })).html)).toBe("describe.tlisp");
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
    expect(Object.keys(pairs).sort()).toEqual(["buffer", "commit", "height", "time", "version", "width"]);
    expect(pairs["buffer"]).toBe("*scratch*");
    expect(result.html).not.toContain("file:");
    expect(title(result.html)).toBe("*scratch*");
    expect(headerText(result.html)).not.toBeNull();
    expect(headerPairs(result.html)).toEqual(pairs);
  });

  test("P2-1, P2-7: the FRAME state is the source: a capture with a frameId names the frame's buffer; one without names the editor's", async () => {
    await sendRpc(sock, "open", { filepath: RELATIVE });
    // two frames of the daemon's own making; an open without a frameId reaches both
    const f1 = (await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "p2-frame-1" })).frameId;
    const f2 = (await sendRpc(sock, "connect-frame", { clientType: "tui", clientName: "p2-frame-2" })).frameId;
    expect(f1).toBeDefined();
    expect(f2).toBeDefined();
    expect(f1).not.toBe(f2);
    await sendRpc(sock, "open", { filepath: RELATIVE });
    // open another file ON THE SECOND FRAME only: the editor and that frame hold it; the first frame keeps the first file
    await sendRpc(sock, "open", { filepath: ABSOLUTE, frameId: f2 });
    const onFrame1 = commentPairs((await sendRpc(sock, "capture", { format: "html", frameId: f1 })).html);
    expect(onFrame1["buffer"]).toBe("minibuffer.tlisp");
    expect(onFrame1["file"]).toBe(RELATIVE);
    const onFrame2 = commentPairs((await sendRpc(sock, "capture", { format: "html", frameId: f2 })).html);
    expect(onFrame2["buffer"]).toBe("describe.tlisp");
    expect(onFrame2["file"]).toBe(ABSOLUTE);
    const onEditor = commentPairs((await sendRpc(sock, "capture", { format: "html" })).html);
    expect(onEditor["buffer"]).toBe("describe.tlisp");
    expect(onEditor["file"]).toBe(ABSOLUTE);
    const framePage = (await sendRpc(sock, "capture", { format: "html", frameId: f1 })).html;
    expect(title(framePage)).toBe("minibuffer.tlisp");
    expect(pageViolations(framePage)).toEqual([]);
    // the frame's capture says the size it was taken at
    const sized = await sendRpc(sock, "capture", { format: "html", frameId: f1 });
    expect(commentPairs(sized.html)["width"]).toBe(String(sized.width));
    expect(commentPairs(sized.html)["height"]).toBe(String(sized.height));
    // the frames do not change the text form: it is the rows
    expect(Object.keys(await sendRpc(sock, "capture", { format: "ansi", frameId: f1 })).sort()).toEqual(["height", "lines", "width"]);
  });

  test("P2-3: the text form is as today: the rows and nothing else — no header, no comment, no meta", async () => {
    await sendRpc(sock, "open", { filepath: RELATIVE });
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

  test("the html answer of the capture call has exactly the keys html, width and height (a structured form is out of the issue)", async () => {
    const result = await sendRpc(sock, "capture", { format: "html" });
    expect(Object.keys(result).sort()).toEqual(["height", "html", "width"]);
    expect(typeof result.html).toBe("string");
    expect(typeof result.width).toBe("number");
    expect(typeof result.height).toBe("number");
    expect(result.meta).toBeUndefined();
    expect(result.lines).toBeUndefined();
  });

  test("P2-4: the rows in the page are the rows of the text form", async () => {
    const text = await sendRpc(sock, "capture", { format: "ansi" });
    const html = await sendRpc(sock, "capture", { format: "html" });
    const rows = rowLines(html.html);
    expect(rows.length).toBe(text.lines.length);
    expect(text.lines.length).toBe(text.height);
    expect(frameRows(html.html)).toBe(frameRows(ansiLinesToHtmlDocument(text.lines)));
    expect(pageViolations(html.html)).toEqual([]);
  });

  test("P2-8: a size asked of the server is the size the page says", async () => {
    const result = await sendRpc(sock, "capture", { format: "html", width: 100, height: 30 });
    const pairs = commentPairs(result.html);
    expect(pairs["width"]).toBe("100");
    expect(pairs["height"]).toBe("30");
    expect(rowLines(result.html).length).toBe(30);
    expect(headerPairs(result.html)).toEqual(pairs);
  });
});
