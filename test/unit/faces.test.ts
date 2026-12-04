/**
 * @file faces.test.ts
 * @description SPEC-423, piece 1: a face on a range of a buffer. The criteria F1-1 to F1-9.
 * The primitives (`buffer-set-face`, `buffer-faces`, `buffer-face-clear`), the rule by which a
 * range follows the text, the two renderers, a face under a token, the cursor block, Enter on a
 * name in brackets, and a buffer with no face.
 */

import { describe, expect, test } from "bun:test";
import { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { EditorState, FaceSpans, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { editorStateToJson, jsonToEditorState } from "../../src/server/serialize.ts";
import { repaintSnapshot, shouldRepaint } from "../../src/client/repaint-decision.ts";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { Window } from "../../src/core/contracts/editor.ts";
import { defaultDarkTheme } from "../../src/syntax/types.ts";
import { faceSpansOf } from "../../src/syntax/faces.ts";
import { CASES, stateFor, type FrameCase } from "../fixtures/faces-423/state.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
// A namespace import: on a main without the export the one test that needs it fails, not the file.
import * as tui from "../../src/client/tui-client.ts";

/** The codes of a face as the row emits them. */
const LINK = "\x1b[38;2;97;175;239m";
// The colours of `string` and `number` in the theme: tokens whose style is a colour alone (`keyword` is bold too).
const STRING = "\x1b[38;2;152;195;121m";
const NUMBER = "\x1b[38;2;209;154;102m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const UNDERLINE = "\x1b[4m";

/** One run of a row: its text and the codes that open it. */
interface Run { text: string; codes: string[] }
/** A row of ANSI as its runs of text, each with the SGR codes in force when it begins. */
function runs(row: string): Run[] {
  const out: Run[] = [];
  let open: string[] = [];
  let text = "";
  let last = 0;
  for (const m of row.matchAll(/\x1b\[([0-9;]*)m|\x1b\[[0-9;]*[A-Za-z]/g)) {
    text += row.slice(last, m.index);
    last = m.index! + m[0]!.length;
    const code = m[0]!;
    if (!code.endsWith("m")) continue;
    if (text) { out.push({ text, codes: [...open] }); text = ""; }
    const params = code.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
    for (let i = 0; i < params.length; i++) {
      const p = params[i]!;
      if (p === "0") open = [];
      else if (p === "22") open = open.filter((c) => c !== BOLD && c !== DIM);
      else if (p === "24") open = open.filter((c) => c !== UNDERLINE);
      else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
      else open.push(`\x1b[${p}m`);
    }
  }
  text += row.slice(last);
  if (text) out.push({ text, codes: [...open] });
  return out;
}
/** The codes in force on the CELL-th cell of a row (cells counted on the text only). */
const codesAt = (row: string, cell: number): string[] => {
  let n = 0;
  for (const r of runs(row)) {
    if (cell < n + r.text.length) return r.codes;
    n += r.text.length;
  }
  throw new Error(`no cell ${cell} on the row: ${JSON.stringify(row)}`);
};
const plainText = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const facesOf = (editor: Editor): FaceSpans | undefined => (editor.getState() as { faceSpans?: HighlightSpan[][] }).faceSpans;
/** The error of an expression that must fail, as its message. */
const errorOf = (editor: Editor, expression: string): string => {
  const r = editor.getInterpreter().execute(expression);
  if (Either.isRight(r)) throw new Error(`it did not fail: ${expression}`);
  return String((r.left as { message?: string }).message ?? r.left);
};
const setFace = (editor: Editor, range: string): void => { executeTlisp(editor, `(buffer-set-face ${range})`); };
/** A list of lists of T-Lisp as the values of its elements: `(buffer-faces)` answers `((1 0 1 2 "help-count") …)`. */
const asRanges = (v: unknown): (number | string)[][] =>
  (v as { value: { value: { value: number | string }[] }[] }).value.map((l) => l.value.map((x) => x.value));
const bufferTextOf = (editor: Editor): string => {
  const b = editor.getState().currentBuffer!;
  const r = b.getContent();
  return Either.isRight(r) ? r.right : "";
};
const CONFIG_NO_NUMBERS = { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false };
/** A state on the buffer of the editor, without line numbers, wrap on or off. */
const frame = (editor: Editor, wrap: boolean, filename?: string): EditorState => {
  const s = editor.getState();
  return { ...s, config: { ...s.config, ...CONFIG_NO_NUMBERS }, activeMinorModes: wrap ? ["visual-line"] : [], currentFilename: filename ?? s.currentFilename };
};
/** The writes of the terminal client for one frame (the function of the client itself) on a terminal of WIDTH x HEIGHT. */
function clientWrites(state: EditorState, width: number, height: number): string[] {
  const render = (tui as unknown as { renderFrame?: (state: EditorState) => void }).renderFrame;
  if (!render) throw new Error("the terminal client does not export its render as renderFrame");
  const written: string[] = [];
  const out = process.stdout as unknown as { write: (chunk: string) => boolean; columns?: number; rows?: number };
  const original = out.write;
  const { columns, rows } = out;
  out.write = (chunk: string) => { written.push(chunk); return true; };
  out.columns = width;
  out.rows = height;
  try {
    render(state);
  } finally {
    out.write = original;
    out.columns = columns;
    out.rows = rows;
  }
  return written;
}
/** The row of the buffer a write of the client holds: what follows its `ESC[row;1H`. */
const rowOf = (write: string): string => write.slice(write.indexOf("H") + 1);

describe("SPEC-423 F1-1: buffer-set-face marks a range of the current buffer", () => {
  test("F1-1 buffer-set-face marks a range", async () => {
    const editor = await createStartedEditor("hello world\nsecond line");
    setFace(editor, '0 0 0 5 "help-heading"');
    const spans = facesOf(editor);
    expect(spans).toBeDefined();
    expect(spans).toEqual({ 0: [{ start: 0, end: 5, style: { bold: true }, face: "help-heading" }] }); // a key for the one line that has a span
  });

  test("F1-1 a range over several lines gives one span a line", async () => {
    const editor = await createStartedEditor("abc\nxyz\nqrs\nlast");
    setFace(editor, '0 1 2 2 "help-link"');
    expect(facesOf(editor)).toEqual({
      0: [{ start: 1, end: 3, style: { fg: "#61afef" }, face: "help-link" }],
      1: [{ start: 0, end: 3, style: { fg: "#61afef" }, face: "help-link" }],
      2: [{ start: 0, end: 2, style: { fg: "#61afef" }, face: "help-link" }],
    });
  });

  test("F1-1 a range that is backwards is refused and named", async () => {
    const editor = await createStartedEditor("hello world");
    const message = errorOf(editor, '(buffer-set-face 0 5 0 1 "help-heading")');
    expect(message).toContain("0:5");
    expect(message).toContain("0:1");
    expect(errorOf(editor, '(buffer-set-face 1 0 0 0 "help-heading")')).toContain("1:0");
    expect(facesOf(editor)).toBeUndefined();
  });

  test("F1-1 a range outside the buffer is refused and named", async () => {
    const editor = await createStartedEditor("hello world\nsecond");
    expect(errorOf(editor, '(buffer-set-face 2 0 2 1 "help-heading")')).toContain("2:0");
    expect(errorOf(editor, '(buffer-set-face 0 0 0 12 "help-heading")')).toContain("0:12");
    expect(errorOf(editor, '(buffer-set-face 0 -1 0 1 "help-heading")')).toContain("0:-1");
    expect(errorOf(editor, '(buffer-set-face 0 6 1 7 "help-heading")')).toContain("1:7");
    // The end may be the cell after the last one of a line.
    executeTlisp(editor, '(buffer-set-face 0 0 0 11 "help-heading")');
    executeTlisp(editor, '(buffer-set-face 0 11 1 6 "help-link")');
    expect(facesOf(editor)).toBeDefined();
  });

  test("F1-1 wrong arguments are refused", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 1 "help-heading"'); // the primitive exists: the refusals below are its own
    expect(errorOf(editor, "(buffer-set-face 0 0 0 5)")).toContain("5 arguments");
    expect(errorOf(editor, '(buffer-set-face 0 0 0 5 "help-heading" 1)')).toContain("5 arguments");
    expect(errorOf(editor, '(buffer-set-face "0" 0 0 5 "help-heading")')).toContain("argument 1");
    expect(errorOf(editor, '(buffer-set-face 0 0.5 0 5 "help-heading")')).toContain("0:0.5");
    expect(errorOf(editor, "(buffer-set-face 0 0 0 5 7)")).toContain("string");
    // none of them changed the ranges
    expect(facesOf(editor)).toEqual({ 0: [{ start: 0, end: 1, style: { bold: true }, face: "help-heading" }] });
  });
});

describe("SPEC-423 F1-2: the name of a face", () => {
  test("F1-2 an unknown face is refused and named", async () => {
    const editor = await createStartedEditor("hello world");
    const message = errorOf(editor, '(buffer-set-face 0 0 0 5 "no-such-face")');
    expect(message).toContain("no-such-face");
    expect(message).toContain("help-link");
    expect(facesOf(editor)).toBeUndefined();
  });

  test("F1-2 the four faces of the table are accepted, each with its style", async () => {
    const editor = await createStartedEditor("abcd");
    executeTlisp(editor, '(progn (buffer-face-clear) (buffer-set-face 0 0 0 1 "help-heading") (buffer-set-face 0 1 0 2 "help-link") (buffer-set-face 0 2 0 3 "help-path") (buffer-set-face 0 3 0 4 "help-count"))');
    expect(facesOf(editor)![0]!.map((s) => s.style)).toEqual([
      { bold: true }, { fg: "#61afef" }, { fg: "#61afef", underline: true }, { dim: true },
    ]);
  });
});

describe("SPEC-423 F1-3: buffer-faces and buffer-face-clear", () => {
  test("F1-3 buffer-faces gives the ranges in the order they were set", async () => {
    const editor = await createStartedEditor("one\ntwo");
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]); // a buffer that never had one
    executeTlisp(editor, '(buffer-set-face 1 0 1 2 "help-count")');
    executeTlisp(editor, '(buffer-set-face 0 1 0 3 "help-link")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[1, 0, 1, 2, "help-count"], [0, 1, 0, 3, "help-link"]]);
  });

  test("F1-3 buffer-face-clear removes every range", async () => {
    const editor = await createStartedEditor("one\ntwo");
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-heading")');
    executeTlisp(editor, '(buffer-set-face 1 0 1 2 "help-link")');
    executeTlisp(editor, "(buffer-face-clear)");
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]);
    expect(facesOf(editor)).toBeUndefined();
  });

  test("F1-3 neither touches another buffer", async () => {
    const editor = await createStartedEditor("first\nbuffer");
    executeTlisp(editor, '(buffer-create "other")');
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-heading")');
    executeTlisp(editor, '(switch-to-buffer "other")');
    executeTlisp(editor, '(buffer-insert-at-position 0 0 "text")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]); // the other buffer has none
    executeTlisp(editor, '(buffer-set-face 0 0 0 1 "help-link")');
    executeTlisp(editor, "(buffer-face-clear)");
    executeTlisp(editor, '(switch-to-buffer "test")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[0, 0, 0, 2, "help-heading"]]); // untouched
  });
});

describe("SPEC-423 F1-4: a range follows the text", () => {
  const rangesAfter = async (content: string, face: string, edit: string): Promise<(number | string)[][]> => {
    const editor = await createStartedEditor(content);
    executeTlisp(editor, `(buffer-set-face ${face})`);
    executeTlisp(editor, edit);
    return asRanges(executeTlisp(editor, "(buffer-faces)"));
  };
  const LINK_RANGE = ["help-link"];

  test("F1-4 a line inserted above a range moves it down, a line deleted above moves it up", async () => {
    expect(await rangesAfter("aaa\nTITLE\nccc", '1 0 1 5 "help-heading"', '(buffer-insert-at-position 0 0 "new\\n")')).toEqual([[2, 0, 2, 5, "help-heading"]]);
    expect(await rangesAfter("aaa\nfirst\nTITLE", '2 0 2 5 "help-heading"', '(buffer-delete-range 0 0 1 0)')).toEqual([[1, 0, 1, 5, "help-heading"]]);
  });

  test("F1-4 a line inserted inside a range makes it longer, a line deleted inside makes it shorter", async () => {
    expect(await rangesAfter("abc\nxyz\nqrs", '0 0 2 3 "help-link"', '(buffer-insert-at-position 1 0 "new\\n")')).toEqual([[0, 0, 3, 3, ...LINK_RANGE]]);
    expect(await rangesAfter("abc\nxyz\nqrs", '0 0 2 3 "help-link"', '(buffer-delete-range 1 0 2 0)')).toEqual([[0, 0, 1, 3, ...LINK_RANGE]]);
  });

  test("F1-4 text inserted strictly inside a range makes it longer", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 4 "XX")')).toEqual([[0, 2, 0, 8, ...LINK_RANGE]]);
  });

  test("F1-4 text inserted at the start or at the end of a range is outside it", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 2 "XX")')).toEqual([[0, 4, 0, 8, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 6 "XX")')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
  });

  test("F1-4 text deleted at the start or at the end of a range shortens it", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 2 0 4)')).toEqual([[0, 2, 0, 4, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 5 0 6)')).toEqual([[0, 2, 0, 5, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 3 0 5)')).toEqual([[0, 2, 0, 4, ...LINK_RANGE]]);
  });

  test("F1-4 text deleted from before the start of a range up to inside it brings the start to where the zone began", async () => {
    expect(await rangesAfter("hello world", '0 2 0 8 "help-link"', '(buffer-delete-range 0 1 0 3)')).toEqual([[0, 1, 0, 6, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 1 0 4 "help-link"', '(buffer-delete-range 0 2 0 6)')).toEqual([[0, 1, 0, 2, ...LINK_RANGE]]);
  });

  test("F1-4 a range whose whole text is deleted is removed", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 0 0 11)')).toEqual([]);
    expect(await rangesAfter("keep\nTITLE\nmore", '1 0 1 5 "help-heading"', '(buffer-delete-range 0 0 2 0)')).toEqual([]);
  });

  test("F1-4 a multi-line range keeps its parts on the lines that stay", async () => {
    expect(await rangesAfter("abc\nmiddle\nend", '0 1 2 2 "help-link"', '(buffer-delete-range 0 2 1 3)')).toEqual([[0, 1, 1, 2, ...LINK_RANGE]]);
    expect(await rangesAfter("abc\nmiddle\nend", '0 1 2 2 "help-link"', '(buffer-insert-at-position 1 6 "tail\\nagain")')).toEqual([[0, 1, 3, 2, ...LINK_RANGE]]);
  });

  test("F1-4 an insertion asked beyond the end of a line is made at that end; a range that ends there keeps it outside", async () => {
    expect(await rangesAfter("hello world", '0 0 0 11 "help-link"', '(buffer-insert-at-position 0 9999 "!")')).toEqual([[0, 0, 0, 11, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 9999 "!")')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 4 "")')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
    // a range that BEGINS at the end of that line: the text lands before it and is outside it,
    // asked beyond the end or at the end itself
    expect(await rangesAfter("abc\ndef", '0 3 1 2 "help-link"', '(buffer-insert-at-position 0 9999 "X")')).toEqual([[0, 4, 1, 2, ...LINK_RANGE]]);
    expect(await rangesAfter("abc\ndef", '0 3 1 2 "help-link"', '(buffer-insert-at-position 0 3 "X")')).toEqual([[0, 4, 1, 2, ...LINK_RANGE]]);
  });

  test("F1-4 a range left with no cell is not listed", async () => {
    expect(await rangesAfter("hello world", '0 2 0 3 "help-link"', '(buffer-delete-range 0 2 0 3)')).toEqual([]);
    expect(await rangesAfter("hello world", '0 3 0 3 "help-link"', '(buffer-insert-at-position 0 3 "XX")')).toEqual([]);
  });

  test("F1-4 an edit that changes no text goes through the same rule: a range left with no cell is removed and the others stay", async () => {
    // an insertion of no text, where an empty range stands and elsewhere
    expect(await rangesAfter("hello world", '0 3 0 3 "help-link"', '(buffer-insert-at-position 0 3 "")')).toEqual([]);
    expect(await rangesAfter("hello world", '0 3 0 3 "help-link"', '(buffer-insert-at-position 0 0 "")')).toEqual([]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 4 "")')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 2 "")')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
    // a deletion of nothing: the same point asked for both ends
    expect(await rangesAfter("hello world", '0 3 0 3 "help-link"', '(buffer-delete-range 0 3 0 3)')).toEqual([]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 3 0 3)')).toEqual([[0, 2, 0, 6, ...LINK_RANGE]]);
  });

  test("F1-4 a refused edit changes nothing", async () => {
    const editor = await createStartedEditor("abc\nTITLE");
    setFace(editor, '1 0 1 3 "help-heading"');
    expect(errorOf(editor, "(buffer-delete-range 0 0 9 0)")).not.toBe("");
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[1, 0, 1, 3, "help-heading"]]);
  });
});

describe("SPEC-423 F1-5: both renderers draw a face", () => {
  test("F1-5 the capture draws a face on the checked cells of its range and on neither of the two checked cells outside it", async () => {
    const editor = await createStartedEditor("hello world");
    executeTlisp(editor, "(cursor-move 0 9)"); // the block cursor leaves the cells this test reads
    setFace(editor, '0 0 0 5 "help-link"');
    const row = captureFrame(frame(editor, false), 40, 6)[0]!;
    expect(codesAt(row, 0)).toContain(LINK);
    expect(codesAt(row, 4)).toContain(LINK);
    expect(codesAt(row, 5)).not.toContain(LINK);
    expect(codesAt(row, 10)).not.toContain(LINK);
    expect(plainText(row).trimEnd()).toBe("hello world");
  });

  test("F1-5 the terminal client draws the same face", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 5 "help-link"');
    // each row of the buffer is one write: `ESC[row;1H` then the row
    const first = clientWrites(frame(editor, false), 40, 6).find((w) => plainText(w).includes("hello"))!;
    expect(first).toBeDefined();
    expect(codesAt(rowOf(first), 0)).toContain(LINK);
    expect(codesAt(rowOf(first), 6)).not.toContain(LINK);
  });

  test("F1-5 the page of a capture draws the four faces", async () => {
    const editor = await createStartedEditor("heading link path count rest");
    executeTlisp(editor, "(cursor-move 0 30)"); // the block cursor leaves the cells this test reads
    executeTlisp(editor, '(progn (buffer-set-face 0 0 0 7 "help-heading") (buffer-set-face 0 8 0 12 "help-link") (buffer-set-face 0 13 0 17 "help-path") (buffer-set-face 0 18 0 23 "help-count"))');
    const html = ansiLinesToHtmlDocument(captureFrame(frame(editor, false), 40, 4), undefined);
    const row = html.split("\n").find((l) => l.includes("heading"))!;
    expect(row).toBeDefined();
    expect(row).toContain('font-weight:bold">heading');
    expect(row).toContain("color:rgb(97,175,239)\">link");
    expect(row).toMatch(/text-decoration:underline[^>]*>path/);
    expect(row).toContain('opacity:0.6">count');
    expect(row).toMatch(/> rest</);
  });

  test("F1-5 under a wrapped line the face covers exactly its cells on every row", async () => {
    const line = "0123456789".repeat(10); // 100 cells
    const editor = await createStartedEditor(line);
    setFace(editor, '0 10 0 90 "help-link"');
    for (const width of [20, 32]) {
      // the rows of the line: those with a digit of it (the filler rows and the status line have none)
      const rows = captureFrame(frame(editor, true), width, 8).slice(0, 7).filter((r) => /[0-9]/.test(plainText(r)));
      expect(rows.length).toBeGreaterThanOrEqual(4);
      let cell = 0;
      for (const row of rows) {
        const text = plainText(row).trimEnd();
        for (let i = 0; i < text.length; i++, cell++) {
          expect({ width, cell, has: codesAt(row, i).includes(LINK) }).toEqual({ width, cell, has: cell >= 10 && cell < 90 });
        }
      }
      expect(cell).toBe(100);
    }
    // wrap off: the row is cut at the window and the face covers what is shown of its range
    const flat = captureFrame(frame(editor, false), 40, 4)[0]!;
    expect(codesAt(flat, 9)).not.toContain(LINK);
    expect(codesAt(flat, 10)).toContain(LINK);
    expect(codesAt(flat, 39)).toContain(LINK);
  });

  test("F1-5 the face spans ride the wire, and a change of face asks for a frame", async () => {
    const editor = await createStartedEditor("one\ntwo\nthree\nfour");
    setFace(editor, '3 1 3 3 "help-link"');
    // only the line that has a span is on the wire (its key is a string there); the span keeps its face
    const json = editorStateToJson(editor.getState(), 40, 6);
    const onTheWire = JSON.parse(JSON.stringify(json));
    expect(Object.keys(onTheWire.faceSpans)).toEqual(["3"]);
    expect(onTheWire.faceSpans).toEqual({ 3: [{ start: 1, end: 3, style: { fg: "#61afef" }, face: "help-link" }] });
    const back = jsonToEditorState(onTheWire);
    expect(back.faceSpans).toEqual({ 3: [{ start: 1, end: 3, style: { fg: "#61afef" }, face: "help-link" }] });
    // the state keeps its line numbers: the text of the row begins after the gutter of 4 cells
    const captured = captureFrame(back, 40, 6)[3]!;
    expect(plainText(captured).startsWith(" 4 │four")).toBe(true);
    expect(codesAt(captured, 5)).toContain(LINK);
    expect(codesAt(captured, 7)).not.toContain(LINK);
    executeTlisp(editor, "(buffer-face-clear)");
    setFace(editor, '0 0 0 3 "help-link"');
    expect(editorStateToJson(editor.getState(), 40, 6).faceSpans).toEqual({ 0: [{ start: 0, end: 3, style: { fg: "#61afef" }, face: "help-link" }] });
    const before = repaintSnapshot({ ...editor.getState(), faceSpans: undefined }, 1, 1);
    expect(shouldRepaint(before, repaintSnapshot(editor.getState(), 1, 1))).toBe(true); // a change of face asks for a frame
    // the name of the face rides with its span: an underlined face is underlined after the wire too,
    // in the frame the terminal client draws
    executeTlisp(editor, '(progn (buffer-face-clear) (buffer-set-face 2 0 2 5 "help-path"))');
    const backPath = jsonToEditorState(JSON.parse(JSON.stringify(editorStateToJson(editor.getState(), 40, 6))));
    const pathRow = clientWrites(backPath, 40, 6).map(rowOf).find((row) => plainText(row).includes("three"))!;
    const at = plainText(pathRow).indexOf("three");
    expect(codesAt(pathRow, at)).toEqual([UNDERLINE, LINK]);
    expect(codesAt(pathRow, at + 4)).toEqual([UNDERLINE, LINK]);
    expect(codesAt(pathRow, at + 5)).not.toContain(UNDERLINE);
  });
});

describe("SPEC-423 F1-6: a face and a token on one cell", () => {
  test("F1-6 the token is drawn and the face is under it", async () => {
    // (0 d1 e2 f3 u4 n5 _6 f7 _8 (9 x10 )11 _12 "13 d14 o15 c16 "17 _18 4 19 2 20 )21 : the string from 13 and the
    // number at 19 are tokens of T-Lisp; the blank at 6 is styled by no token
    const editor = await createStartedEditor('(defun f (x) "doc" 42)\nplain');
    executeTlisp(editor, "(cursor-move 1 2)"); // the block cursor leaves the cells this test reads
    setFace(editor, '0 0 0 21 "help-heading"');
    const row = captureFrame(frame(editor, false, "x.tlisp"), 40, 4)[0]!;
    expect(codesAt(row, 14)).toEqual([STRING]);      // the token keeps its colour, and the bold of the face is not laid over it
    expect(codesAt(row, 19)).toEqual([NUMBER]);
    expect(codesAt(row, 21)).toEqual(["\x1b[38;2;171;178;191m"]); // outside the range: the parenthesis, a token
  });

  test("F1-6 a bold title is bold, a dim count is dim, a path is blue and underlined", async () => {
    const editor = await createStartedEditor("Title\n12 references\n/a/b.tlisp:7\nplain");
    executeTlisp(editor, "(cursor-move 3 1)"); // the block cursor leaves the cells this test reads
    executeTlisp(editor, '(progn (buffer-set-face 0 0 0 5 "help-heading") (buffer-set-face 1 0 1 13 "help-count") (buffer-set-face 2 0 2 12 "help-path"))');
    const rows = captureFrame(frame(editor, false), 40, 6);
    expect(codesAt(rows[0]!, 0)).toEqual([BOLD]);
    expect(codesAt(rows[1]!, 0)).toEqual([DIM]);
    expect(codesAt(rows[2]!, 0)).toEqual([UNDERLINE, LINK]);
    expect(codesAt(rows[3]!, 0)).toEqual([]);
  });

  test("F1-6 the flash of the goggles is drawn over a face, and the face stays around it", async () => {
    const editor = await createStartedEditor("hello world");
    executeTlisp(editor, "(cursor-move 0 9)");
    setFace(editor, '0 0 0 6 "help-heading"');
    executeTlisp(editor, "(flash-region 0 2 0 5 5000)");
    const row = captureFrame(frame(editor, false), 40, 6)[0]!;
    const FLASH = "\x1b[48;2;85;85;85m";
    expect(codesAt(row, 1)).toEqual([BOLD]);              // before the flash: the face
    expect(codesAt(row, 2)).toEqual([FLASH]);              // under the flash: the flash alone
    expect(codesAt(row, 4)).toEqual([FLASH]);
    expect(codesAt(row, 5)).toEqual([FLASH]);              // flash-region 0 2 0 5 covers the cells 2 to 5
    expect(codesAt(row, 6)).toEqual([]);              // the face is 6 cells (0 to 5): after the flash nothing is styled
  });
});

describe("SPEC-423 F1-7: the cursor block stays visible", () => {
  test("F1-7 the cursor block is drawn on a cell with a face as on a cell without one", async () => {
    const editor = await createStartedEditor("hello world");
    executeTlisp(editor, "(cursor-move 0 2)");
    const without = captureFrame(frame(editor, false), 40, 6)[0]!;
    setFace(editor, '0 0 0 5 "help-link"');
    const withFace = captureFrame(frame(editor, false), 40, 6)[0]!;
    // the cursor: a cell whose foreground is black on a white background
    const cursorCodes = (row: string): string[] => codesAt(row, 2).filter((c) => c.includes(";16m") || c.includes(";231m"));
    expect(cursorCodes(without).length).toBe(2);
    expect(cursorCodes(withFace)).toEqual(cursorCodes(without));
  });
});

describe("SPEC-423 F1-8: a face changes no key", () => {
  test("F1-8 Enter follows a name in brackets that carries a face", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-function "describe-function")');
    const lines = Number(executeTlisp(editor, "(buffer-line-count)").value);
    // the last line: "Related: [describe-mode], [describe-variable], [describe-key]"
    const last = String(executeTlisp(editor, `(buffer-line ${lines - 1})`).value);
    const at = last.indexOf("[describe-mode]");
    expect(at).toBeGreaterThan(0);
    executeTlisp(editor, `(buffer-set-face ${lines - 1} ${at} ${lines - 1} ${at + 14} "help-link")`);
    executeTlisp(editor, `(cursor-move ${lines - 1} ${at + 2})`);
    await editor.handleKey("\r");
    expect(bufferTextOf(editor).startsWith("Function: describe-mode")).toBe(true);
  });
});

describe("SPEC-423 F1-9: nothing changes for a buffer with no face", () => {
  // The frames of main, recorded by test/fixtures/faces-423/record-frames.ts on the source of main
  // (read by `git archive` into a private folder, never a checkout): the capture and the writes of
  // the terminal client, for three sample files, wrap off at 80x10 and wrap on at 30x12.
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/faces-423/main-frames.json", import.meta.url), "utf8")) as {
    main: string;
    cases: { case: FrameCase; capture: string[]; client: string[] }[];
  };

  test("F1-9 the frames recorded on main are those of a T-Lisp file, a Markdown file and a TypeScript file, wrap off and on", () => {
    expect(recorded.cases.map((c) => `${c.case.name} ${c.case.wrap}`)).toEqual(CASES.map((c) => `${c.name} ${c.wrap}`));
    for (const c of recorded.cases) {
      expect(c.capture.length).toBe(c.case.height);
      expect(c.capture.join("\n")).toContain("\x1b[38;2;"); // the colours of the tokens are in the frames
      expect(c.client.length).toBeGreaterThan(0);
    }
    // the theme gives an underline to the tokens `link` and `wiki-link`: a Markdown file has them
    expect(defaultDarkTheme.link?.underline).toBe(true);
    for (const c of recorded.cases.filter((c) => c.case.name === "x.md")) {
      expect(c.capture.join("\n")).not.toContain("\x1b[4m"); // main drew no underline
      expect(c.client.join("")).not.toContain("\x1b[4m");
    }
  });

  for (const c of recorded.cases) {
    test(`F1-9 ${c.case.name}, wrap ${c.case.wrap ? "on" : "off"}: the capture and the rows of the terminal client are those recorded on main ${recorded.main}`, () => {
      const state = stateFor(c.case, (text) => TextBufferImpl.create(text));
      expect(state.faceSpans).toBeUndefined(); // a buffer with no range
      expect(captureFrame(state, c.case.width, c.case.height)).toEqual(c.capture);
      expect(clientWrites(state, c.case.width, c.case.height)).toEqual(c.client);
    });
  }
});

describe("SPEC-423 F1-5: the state of a frame carries the faces of the buffer the frame shows", () => {
  test("F1-5 a frame on another buffer has the faces of that buffer, not those of the current buffer of the editor", async () => {
    // A real server (no socket: render-state and capture are called by processRequest). A frame
    // opens on the buffer "other"; then the EDITOR goes to another buffer, "second", which gets a
    // face of its own. The frame shows "other" still.
    const home = mkdtempSync(join(tmpdir(), "tmax-faces-home-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const server = new TmaxServer(testSocketPath("faces-frame"), true);
    try {
      await server.startEditor();
    } finally {
      process.env.HOME = oldHome;
    }
    const run = (code: string): void => {
      const r = (server as unknown as { editor: { getInterpreter(): { execute(code: string): unknown } } }).editor.getInterpreter().execute(code);
      if (r && typeof r === "object" && "_tag" in r && r._tag === "Left") throw new Error(`${code}: ${JSON.stringify(r)}`);
    };
    run('(buffer-create "other")');
    run('(switch-to-buffer "other")');
    run('(buffer-insert-at-position 0 0 "other text")');
    run('(buffer-set-face 0 0 0 5 "help-link")');
    run('(buffer-set-languages (list (list 0 0 "tlisp")))'); // SPEC-423, piece 2: the frame says too what its buffer declares
    run("(cursor-move 0 9)"); // the cursor of the frame leaves the cells this test reads
    const frameId = server.createFrame("client-faces", "tui");
    run('(buffer-create "second")');
    run('(switch-to-buffer "second")');
    run('(buffer-insert-at-position 0 0 "second text")');
    run('(buffer-set-face 0 0 0 6 "help-heading")');
    const send = async (method: string, params?: unknown): Promise<Record<string, unknown>> => {
      const response = (await (server as unknown as { processRequest: (r: unknown) => Promise<unknown> }).processRequest({ jsonrpc: "2.0", id: 1, method, params })) as { result?: unknown; error?: { message: string } };
      if (response.error) throw new Error(response.error.message);
      return response.result as Record<string, unknown>;
    };
    try {
      const LINK_FACE = [{ start: 0, end: 5, style: { fg: "#61afef" }, face: "help-link" }];
      const HEADING_FACE = [{ start: 0, end: 6, style: { bold: true }, face: "help-heading" }];
      const ofFrame = await send("render-state", { frameId });
      expect(ofFrame.faceSpans).toEqual({ 0: LINK_FACE });               // the buffer of the frame
      expect((await send("render-state")).faceSpans).toEqual({ 0: HEADING_FACE }); // the current buffer of the editor
      // SPEC-423, piece 2: the declared ranges of the buffer of the frame, and none for a buffer that declares none
      expect(ofFrame.bufferLanguages).toEqual([{ start: { line: 0, column: 0 }, end: { line: 0, column: 10 }, language: "tlisp" }]);
      expect((await send("render-state")).bufferLanguages).toEqual([]);
      // the same state draws the capture of the frame: its row shows the faces of "other"
      const row = ((await send("capture", { frameId, width: 40, height: 4 })).lines as string[])[0]!;
      const at = plainText(row).indexOf("other text"); // the state of the server shows line numbers: the text begins after the gutter
      expect(at).toBeGreaterThan(0);
      expect(codesAt(row, at)).toContain(LINK);
      expect(codesAt(row, at + 4)).toContain(LINK);
      expect(codesAt(row, at + 5)).not.toContain(LINK);
      expect(codesAt(row, at)).not.toContain(BOLD); // not the face of the current buffer of the editor
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("SPEC-423 F1-5: a pane draws the faces of the buffer it shows", () => {
  const TEXT = "Function: key-bind\n[key-bind] ()\nplain line";
  const window = (id: string, buffer: TextBufferImpl, splitType: "vertical"): Window => ({ id, buffer, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType });
  const bufferWithFaces = (): TextBufferImpl => (TextBufferImpl.create(TEXT).withFaces([
    { start: { line: 0, column: 0 }, end: { line: 0, column: 18 }, face: "help-heading" },
    { start: { line: 1, column: 0 }, end: { line: 1, column: 10 }, face: "help-link" },
  ]) as TextBufferImpl);
  /** Two panes side by side at 60 cells, the left one focused: `faceSpans` is what the frame carries. */
  const split = (editor: Editor, left: TextBufferImpl, right: TextBufferImpl, faceSpans?: FaceSpans): EditorState =>
    ({ ...frame(editor, false), currentBuffer: left, windows: [window("w-left", left, "vertical"), window("w-right", right, "vertical")], currentWindowIndex: 0, faceSpans });
  /** Where each pane shows a text on a row: its first and its last occurrence on the row. */
  const panesOf = (row: string, shown: string): { left: number; right: number } => {
    const text = plainText(row);
    const left = text.indexOf(shown);
    const right = text.lastIndexOf(shown);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeGreaterThan(left); // two panes, both showing their buffer
    return { left, right };
  };
  /** The codes on the first cell of the title and of the name in brackets, in each pane, by the capture. */
  const captureCells = (state: EditorState): Record<"left" | "right", { title: string[]; link: string[] }> => {
    const rows = captureFrame(state, 60, 5);
    const title = panesOf(rows[0]!, "Function: key-bind");
    const link = panesOf(rows[1]!, "[key-bind] ()");
    return {
      left: { title: codesAt(rows[0]!, title.left), link: codesAt(rows[1]!, link.left) },
      right: { title: codesAt(rows[0]!, title.right), link: codesAt(rows[1]!, link.right) },
    };
  };
  /** The same cells, by the writes of the terminal client (each row of the screen is one write). */
  const clientCells = (state: EditorState): Record<"left" | "right", { title: string[]; link: string[] }> => {
    const writes = clientWrites(state, 60, 5);
    // the first two writes that hold a row of the buffer: its first and its second row
    const bufferRows = writes.filter((w) => plainText(w).includes("Function: key-bind") || plainText(w).includes("[key-bind] ()"));
    expect(bufferRows.length).toBeGreaterThanOrEqual(2);
    const rows = [rowOf(bufferRows[0]!), rowOf(bufferRows[1]!)];
    const title = panesOf(rows[0]!, "Function: key-bind");
    const link = panesOf(rows[1]!, "[key-bind] ()");
    return {
      left: { title: codesAt(rows[0]!, title.left), link: codesAt(rows[1]!, link.left) },
      right: { title: codesAt(rows[0]!, title.right), link: codesAt(rows[1]!, link.right) },
    };
  };
  const NONE = { title: [] as string[], link: [] as string[] };
  const FACED = { title: [BOLD], link: [LINK] };
  const bothRenderers: [string, (state: EditorState) => Record<"left" | "right", { title: string[]; link: string[] }>][] = [["the capture", captureCells], ["the terminal client", clientCells]];

  for (const [renderer, cells] of bothRenderers) {
    test(`F1-5 ${renderer}: two panes on two buffers, one with a face: each pane has the faces of its own buffer`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 2 0)"); // the cursor leaves the cells this test reads
      // the focused pane (the left one) has no face; the other pane has two
      const right = bufferWithFaces();
      expect(cells(split(editor, TextBufferImpl.create(TEXT), right))).toEqual({ left: NONE, right: FACED });
    });

    test(`F1-5 ${renderer}: the faces of the focused buffer stay in its pane`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 2 0)");
      const left = bufferWithFaces();
      expect(cells(split(editor, left, TextBufferImpl.create(TEXT), faceSpansOf(left)))).toEqual({ left: FACED, right: NONE }); // the frame carries the faces of the focused buffer
    });

    test(`F1-5 ${renderer}: the focused pane too takes nothing from the faces the frame carries when its own buffer has none`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 2 0)");
      const elsewhere: FaceSpans = { 0: [{ start: 0, end: 18, style: { bold: true }, face: "help-heading" }] }; // the faces of a buffer that is in no pane
      expect(cells(split(editor, TextBufferImpl.create(TEXT), TextBufferImpl.create(TEXT), elsewhere))).toEqual({ left: NONE, right: NONE });
    });
  }
});

describe("SPEC-423 F1-5: the tokens of the focused buffer are not laid over a pane on another buffer", () => {
  // The tokens and the flash of a frame are made for the buffer the frame shows. A pane on
  // another buffer is drawn without them: laid over that pane they hid its faces.
  const SOURCE = '(defun square (x) "The square.")\n(square 5)';
  const PAGE = "Function: key-bind\n[key-bind] ()";
  const window = (id: string, buffer: TextBufferImpl): Window => ({ id, buffer, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
  /** Two panes side by side at 60 cells, the left one focused and on the file x.tlisp. */
  const split = (editor: Editor, left: TextBufferImpl, right: TextBufferImpl): EditorState =>
    ({ ...frame(editor, false, "x.tlisp"), currentBuffer: left, windows: [window("w-left", left), window("w-right", right)], currentWindowIndex: 0 });
  /** The rows of the buffer area that hold a row of either pane, by each renderer. */
  const rowsBy: Record<string, (state: EditorState) => string[]> = {
    "the capture": (state) => captureFrame(state, 60, 6),
    "the terminal client": (state) => clientWrites(state, 60, 6).map(rowOf),
  };
  const bufferRows = (rows: string[]): string[] => rows.filter((row) => plainText(row).includes("defun") || plainText(row).includes("[key-bind] ()"));
  /** Where a text begins in each pane (its first and its last occurrence on the row). */
  const at = (row: string, text: string): { left: number; right: number } => {
    const plain = plainText(row);
    const left = plain.indexOf(text);
    const right = plain.lastIndexOf(text);
    expect(left).toBeGreaterThanOrEqual(0);
    return { left, right };
  };
  const PAGE_FACES = (): TextBufferImpl => (TextBufferImpl.create(PAGE).withFaces([
    { start: { line: 0, column: 0 }, end: { line: 0, column: 18 }, face: "help-heading" },
    { start: { line: 1, column: 0 }, end: { line: 1, column: 10 }, face: "help-link" },
  ]) as TextBufferImpl);

  for (const [renderer, rows] of Object.entries(rowsBy)) {
    test(`F1-5 ${renderer}: a pane on another buffer keeps its faces whole; the tokens of the focused buffer stay in the pane of that buffer`, async () => {
      const editor = await createStartedEditor(SOURCE);
      executeTlisp(editor, "(cursor-move 1 8)"); // the block cursor leaves the cells this test reads
      const source = editor.getState().currentBuffer as TextBufferImpl;
      // the premise: the file x.tlisp has tokens, among them the string that begins at the cell 19
      const alone = captureFrame(frame(editor, false, "x.tlisp"), 60, 4)[0]!;
      expect(codesAt(alone, 19)).toContain(STRING);
      // a help page in the other pane: its title is 18 cells, under the cells of the tokens of the source
      const screen = bufferRows(rows(split(editor, source, PAGE_FACES())));
      expect(screen.length).toBe(2);
      const title = at(screen[0]!, "Function: key-bind");
      const link = at(screen[1]!, "[key-bind] ()");
      // the pane of the source: its tokens (the string begins at the cell 19 of the line)
      expect(codesAt(screen[0]!, at(screen[0]!, "(defun square").left + 19)).toContain(STRING);
      expect(title.left).toBe(at(screen[0]!, "(defun square").left + 30); // the page is in the other pane, to the right of the separator
      // the pane of the page: every cell of the title is bold and nothing else; every cell of the
      // name in brackets is blue and nothing else; the blank after it has no code
      for (let i = 0; i < 18; i++) expect({ cell: i, codes: codesAt(screen[0]!, title.right + i) }).toEqual({ cell: i, codes: [BOLD] });
      for (let i = 0; i < 10; i++) expect({ cell: i, codes: codesAt(screen[1]!, link.right + i) }).toEqual({ cell: i, codes: [LINK] });
      expect(codesAt(screen[1]!, link.right + 10)).toEqual([]);
    });

    test(`F1-5 ${renderer}: a pane on the buffer of the frame has the tokens of that buffer, and its faces are under them`, async () => {
      const editor = await createStartedEditor(SOURCE);
      executeTlisp(editor, "(cursor-move 1 8)");
      const faced = (editor.getState().currentBuffer as TextBufferImpl).withFaces([{ start: { line: 0, column: 0 }, end: { line: 0, column: 29 }, face: "help-heading" }]) as TextBufferImpl;
      const screen = bufferRows(rows(split(editor, faced, faced)));
      expect(screen.length).toBe(1);
      const source = at(screen[0]!, "(defun square");
      for (const pane of [source.left, source.right]) {
        expect(codesAt(screen[0]!, pane + 19)).toEqual([STRING]); // the token is drawn, and the face is under it
        expect(codesAt(screen[0]!, pane + 6)).toEqual([BOLD]);    // the blank after `defun`: no token, the face
      }
    });
  }
});
