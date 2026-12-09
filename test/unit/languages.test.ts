/**
 * @file languages.test.ts
 * @description SPEC-423, piece 2: the lines a buffer declares to be written in a language get
 * the tokens of that language. The criteria F2-1, F2-2, F2-3, F2-5 and F2-6 (F2-4, the help page,
 * is in `test/unit/help-page-languages.test.ts`), and F2-7: the tokens of the declared lines travel with the
 * state, so that a client, which has the rows of its window only, tokenizes none.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { EditorState, HighlightSpan, Window } from "../../src/core/contracts/editor.ts";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { editorStateToJson, jsonToEditorState } from "../../src/server/serialize.ts";
import { mergeUnderSpans } from "../../src/render/flash-merge.ts";
import { computeHighlightSpans, languageSpansOf } from "../../src/syntax/highlight-buffer.ts";
import { repaintSnapshot, shouldRepaint } from "../../src/client/repaint-decision.ts";
import { codesAt, plainText } from "../helpers/ansi-cells.ts";
// A namespace import: on a main without the export a test that needs it fails, not the file.
import * as tui from "../../src/client/tui-client.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";

/** The codes of tokens in the theme (`keyword` is bold too: its cells read `[BOLD, KEYWORD]`). */
const STRING = "\x1b[38;2;152;195;121m";
const NUMBER = "\x1b[38;2;209;154;102m";
const KEYWORD = "\x1b[38;2;198;120;221m";
const BOLD = "\x1b[1m";

const CONFIG_NO_NUMBERS = { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false };
/** A state on the buffer of the editor, without line numbers, wrap on or off, with FILE as the name of its file. */
const frame = (editor: Editor, wrap: boolean, file?: string): EditorState => {
  const s = editor.getState();
  return { ...s, config: { ...s.config, ...CONFIG_NO_NUMBERS }, activeMinorModes: wrap ? ["visual-line"] : [], currentFilename: file };
};
/** The writes of the terminal client for one frame on a terminal of WIDTH x HEIGHT (the function of the client itself). */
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
/** The rows of the buffer, by each renderer: the capture, and the writes of the terminal client (each row of the screen is one write). */
const RENDERERS: [string, (state: EditorState, width: number, height: number) => string[]][] = [
  ["the capture", (state, width, height) => captureFrame(state, width, height)],
  // the terminal client writes the buffer rows first, each as `ESC[row;colH` and the row; the status line and the rest follow
  ["the terminal client", (state, width, height) => clientWrites(state, width, height).filter((w) => /^\x1b\[\d+;\d+H/.test(w)).map(rowOf).slice(0, height - 1)],
];

const errorOf = (editor: Editor, expression: string): string => {
  const r = editor.getInterpreter().execute(expression);
  if (Either.isRight(r)) throw new Error(`it did not fail: ${expression}`);
  return String((r.left as { message?: string }).message ?? r.left);
};
/** `(buffer-languages)` as `[[first, last, "language"], …]`. */
const languagesOf = (editor: Editor): (number | string)[][] =>
  ((executeTlisp(editor, "(buffer-languages)") as unknown as { value: { value: { value: number | string }[] }[] }).value).map((l) => l.value.map((x) => x.value));
const line = (editor: Editor, n: number): string => String(executeTlisp(editor, `(buffer-line ${n})`).value);
const editorEnd = (editor: Editor): unknown => (editor.getState().bufferLanguages as unknown as { end: unknown }[])[0]!.end;
const declare = (editor: Editor, first: number, last: number, language = "tlisp"): void => { executeTlisp(editor, `(buffer-set-languages (list (list ${first} ${last} "${language}")))`); };

/** Three definitions and a line that is no Lisp: one definition per line, so that a line tokenized from its own start reads as in a file. */
const TEXT = '(defun a (x) "one")\n  (b 1)\n(defun c (y) "two")\nplain';

describe("SPEC-423 F2-1: buffer-set-languages and buffer-languages", () => {
  test("F2-1 buffer-set-languages takes the list of (FIRST LAST \"tlisp\"), both ends in, and buffer-languages returns it", async () => {
    const editor = await createStartedEditor(TEXT);
    expect(languagesOf(editor)).toEqual([]); // a buffer that never declared one
    declare(editor, 1, 2);
    expect(languagesOf(editor)).toEqual([[1, 2, "tlisp"]]);
    executeTlisp(editor, '(buffer-set-languages (list (list 0 0 "tlisp") (list 2 3 "lisp")))');
    expect(languagesOf(editor)).toEqual([[0, 0, "tlisp"], [2, 3, "lisp"]]); // several ranges, in the order given
    // a list given again replaces the whole list; the empty list declares none
    declare(editor, 3, 3);
    expect(languagesOf(editor)).toEqual([[3, 3, "tlisp"]]);
    executeTlisp(editor, "(buffer-set-languages (list))");
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-1 the lines are numbered from 0 and both ends are in: the declared range is the state of the frame and rides the wire", async () => {
    const editor = await createStartedEditor(TEXT);
    declare(editor, 1, 2);
    const expected = [{ start: { line: 1, column: 0 }, end: { line: 2, column: TEXT.split("\n")[2]!.length }, language: "tlisp" }]; // the end is the cell after the last one of line 2
    expect(editor.getState().bufferLanguages).toEqual(expected);
    const back = jsonToEditorState(JSON.parse(JSON.stringify(editorStateToJson(editor.getState(), 40, 10))));
    expect(back.bufferLanguages).toEqual(expected);
    expect(back.currentBuffer?.getLine(1)).toMatchObject({ _tag: "Right", right: "  (b 1)" }); // the lines came with it
  });

  test("F2-1 a language the editor does not know is an error that names the word given", async () => {
    const editor = await createStartedEditor(TEXT);
    const message = errorOf(editor, '(buffer-set-languages (list (list 1 2 "no-such-language")))');
    expect(message).toContain("no-such-language");
    expect(message).toContain("tlisp");
    expect(languagesOf(editor)).toEqual([]);
    // a word of the registry of the rules is not a language of a file: a file cannot have it
    expect(errorOf(editor, '(buffer-set-languages (list (list 1 2 "clj")))')).toContain("clj");
    declare(editor, 1, 1, "python");
    expect(languagesOf(editor)).toEqual([[1, 1, "python"]]); // a language another than T-Lisp is accepted
  });

  test("F2-1 a range that is not two lines of the buffer is refused and named", async () => {
    const editor = await createStartedEditor(TEXT); // four lines: 0 to 3
    for (const [expression, named] of [
      ["(list (list 2 1 \"tlisp\"))", "2 to 1"],      // the first line after the last
      ["(list (list 0 4 \"tlisp\"))", "0 to 4"],      // a line beyond the last
      ["(list (list -1 1 \"tlisp\"))", "-1 to 1"],    // a line before the first
      ["(list (list 0.5 1 \"tlisp\"))", "0.5 to 1"],  // not a whole number
    ] as const) {
      const message = errorOf(editor, `(buffer-set-languages ${expression})`);
      expect(message).toContain(named);
      expect(message).toContain("lines");
    }
    expect(languagesOf(editor)).toEqual([]); // none of them declared anything
  });

  test("F2-1 a list of another shape is refused", async () => {
    const editor = await createStartedEditor(TEXT);
    expect(errorOf(editor, "(buffer-set-languages (list (list 1 2)))")).toContain("three elements");
    expect(errorOf(editor, '(buffer-set-languages (list (list 1 2 "tlisp" 1)))')).toContain("three elements");
    expect(errorOf(editor, '(buffer-set-languages (list (list "1" 2 "tlisp")))')).toContain("a number, a number and a string");
    expect(errorOf(editor, '(buffer-set-languages (list 1))')).toContain("three elements");
    expect(errorOf(editor, '(buffer-set-languages "tlisp")')).toContain("must be a list");
    expect(errorOf(editor, "(buffer-set-languages)")).toContain("1 argument");
    expect(errorOf(editor, '(buffer-set-languages (list) (list))')).toContain("1 argument");
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-1 another buffer is not touched, and a declared range follows the text", async () => {
    const editor = await createStartedEditor(TEXT);
    executeTlisp(editor, '(buffer-create "other")');
    executeTlisp(editor, '(switch-to-buffer "other")');
    executeTlisp(editor, '(buffer-insert-at-position 0 0 "x\\ny")');
    executeTlisp(editor, '(switch-to-buffer "test")');
    declare(editor, 1, 2);
    executeTlisp(editor, '(switch-to-buffer "other")');
    expect(languagesOf(editor)).toEqual([]);
    executeTlisp(editor, '(switch-to-buffer "test")');
    // a line inserted above moves the range down; one inserted inside makes it one line longer; the text deleted removes it
    executeTlisp(editor, '(buffer-insert-at-position 0 0 "new\\n")');
    expect(languagesOf(editor)).toEqual([[2, 3, "tlisp"]]);
    executeTlisp(editor, '(buffer-insert-at-position 3 0 "more\\n")');
    expect(languagesOf(editor)).toEqual([[2, 4, "tlisp"]]);
    executeTlisp(editor, "(buffer-delete-range 0 0 5 5)");
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-1 the end of a declared range is a position of the text: in a range of two lines whose last line is not empty, a line inserted at the start of that last line extends the range; a text inserted at the end of that last line is outside it; the emptying of the buffer removes a range that reaches the last line", async () => {
    const editor = await createStartedEditor("abc\ndef");
    declare(editor, 0, 1); // to the last line of the buffer
    expect(editor.getState().bufferLanguages).toEqual([{ start: { line: 0, column: 0 }, end: { line: 1, column: 3 }, language: "tlisp" }]);
    executeTlisp(editor, '(buffer-insert-at-position 1 0 "new\n")'); // inside the range: the old last line moves down and stays in it
    expect(languagesOf(editor)).toEqual([[0, 2, "tlisp"]]);
    executeTlisp(editor, '(buffer-insert-at-position 2 3 "\nlast")'); // at the end of the last line of the range: outside it
    expect(languagesOf(editor)).toEqual([[0, 2, "tlisp"]]);
    // the page of the help is rewritten so: every line but the first is deleted, then the new page
    executeTlisp(editor, "(buffer-delete-range 0 0 3 100000)");
    expect(line(editor, 0)).toBe("");
    expect(languagesOf(editor)).toEqual([]);
    executeTlisp(editor, '(buffer-insert-at-position 0 0 "another page\nwith lines")');
    expect(languagesOf(editor)).toEqual([]); // nothing of the old range colours the new text
  });

  test("F2-1 a text inserted exactly at the start of the first line of a declared range is outside it, as for a range with a face", async () => {
    const editor = await createStartedEditor("abc\ndef");
    declare(editor, 0, 1);
    executeTlisp(editor, '(buffer-insert-at-position 0 0 "x\\n")'); // at the start of the first line: the range moves down, the new line is not in it
    expect(languagesOf(editor)).toEqual([[1, 2, "tlisp"]]);
    executeTlisp(editor, '(buffer-insert-at-position 1 0 "y\\n")'); // at the start of its first line again
    expect(languagesOf(editor)).toEqual([[2, 3, "tlisp"]]);
    executeTlisp(editor, '(buffer-insert-at-position 2 1 "z")'); // inside its first line: inside the range
    expect(languagesOf(editor)).toEqual([[2, 3, "tlisp"]]);
  });

  test("F2-1 a range is not declared on an empty last line; a line inserted at the start of an empty line inside a declared range is inside it; when an edit leaves the last line of a range empty, that line is no longer in it", async () => {
    const empty = await createStartedEditor("a\nb\n");
    const message = errorOf(empty, '(buffer-set-languages (list (list 0 2 "tlisp")))');
    expect(message).toContain("line 2");
    expect(message).toContain("empty");
    expect(languagesOf(empty)).toEqual([]);
    const inside = await createStartedEditor("a\n\nb\nc");
    declare(inside, 0, 3);
    executeTlisp(inside, '(buffer-insert-at-position 1 0 "x\\n")'); // line 1 is empty and inside the range
    expect(languagesOf(inside)).toEqual([[0, 4, "tlisp"]]);
    // the text of the last line of a range is deleted: the range ends at the start of that line, now empty
    const emptied = await createStartedEditor("a\nb\nc");
    declare(emptied, 0, 1);
    executeTlisp(emptied, "(buffer-delete-range 1 0 1 1)");
    expect(line(emptied, 1)).toBe("");
    expect(editorEnd(emptied)).toEqual({ line: 1, column: 0 });
    expect(languagesOf(emptied)).toEqual([[0, 0, "tlisp"]]);
    executeTlisp(emptied, '(buffer-insert-at-position 1 0 "x\\n")'); // at the end of the range: outside it
    expect(languagesOf(emptied)).toEqual([[0, 0, "tlisp"]]);
  });

  test("F2-1 the ranges with a face and the declared ranges do not touch each other", async () => {
    const editor = await createStartedEditor(TEXT);
    declare(editor, 1, 2);
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-link")');
    expect(languagesOf(editor)).toEqual([[1, 2, "tlisp"]]); // a face set after leaves the declared ranges
    executeTlisp(editor, "(buffer-face-clear)");
    expect(languagesOf(editor)).toEqual([[1, 2, "tlisp"]]);
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-link")');
    executeTlisp(editor, "(buffer-set-languages (list))");
    expect((executeTlisp(editor, "(buffer-faces)") as unknown as { value: unknown[] }).value.length).toBe(1); // a list given again leaves the faces
  });
});

describe("SPEC-423 F2-2: the lines of a declared range get the tokens of that language", () => {
  for (const [renderer, rows] of RENDERERS) {
    test(`F2-2 ${renderer}: the declared lines have the colours a file of that language gives them, and the other lines are as they were`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 3 5)"); // the block cursor leaves the cells this test reads
      const before = rows(frame(editor, false), 40, 6);
      declare(editor, 1, 2);
      const after = rows(frame(editor, false), 40, 6);
      // the premise: without a declared range a buffer with no file has one colour on these lines
      expect(codesAt(before[1]!, 3)).toEqual([]);
      // line 1 and line 2: the tokens of T-Lisp (the number, the string, the keyword)
      expect(codesAt(after[1]!, 5)).toEqual([NUMBER]);                 // `1` of `(b 1)`
      expect(codesAt(after[2]!, 1)).toEqual([BOLD, KEYWORD]);          // `defun`
      expect(codesAt(after[2]!, 14)).toEqual([STRING]);                // `two`
      // the same text in a file of T-Lisp: cell for cell the same codes on those two lines
      const file = await createStartedEditor(TEXT);
      executeTlisp(file, "(cursor-move 3 5)");
      const fileRows = rows(frame(file, false, "x.tlisp"), 40, 6);
      for (const n of [1, 2]) for (let c = 0; c < line(editor, n).length; c++) expect({ n, c, codes: codesAt(after[n]!, c) }).toEqual({ n, c, codes: codesAt(fileRows[n]!, c) });
      // the lines outside the range are as they were: line 0 has a definition too, and keeps no colour
      expect(after[0]).toBe(before[0]);
      expect(after[3]).toBe(before[3]);
      expect(codesAt(after[0]!, 1)).toEqual([]);
    });

    test(`F2-2 ${renderer}: only the declared lines: a range of one line colours that line and not its neighbours`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 3 5)");
      const before = rows(frame(editor, false), 40, 6);
      declare(editor, 2, 2);
      const after = rows(frame(editor, false), 40, 6);
      expect(codesAt(after[2]!, 1)).toEqual([BOLD, KEYWORD]);
      expect(after[0]).toBe(before[0]);
      expect(after[1]).toBe(before[1]);
      expect(after[3]).toBe(before[3]);
    });

    test(`F2-2 ${renderer}: a declared line is read from the first line of its range, as an excerpt of a file is`, async () => {
      // the first line of the range opens a string and the next closes it: the tokens are those of
      // the same two lines as a T-Lisp file whose first line they are
      const text = 'x\n  "a string across\ntwo lines"\nplain';
      const editor = await createStartedEditor(text);
      executeTlisp(editor, "(cursor-move 3 4)");
      declare(editor, 1, 2);
      const after = rows(frame(editor, false), 40, 6);
      const file = await createStartedEditor('  "a string across\ntwo lines"\nplain');
      executeTlisp(file, "(cursor-move 2 3)"); // the cursor of the block leaves the two rows this test reads
      const fileRows = rows(frame(file, false, "x.tlisp"), 40, 6);
      expect(codesAt(fileRows[0]!, 4)).toEqual([STRING]); // the premise: a file colours the string on both lines
      for (const [n, m] of [[1, 0], [2, 1]] as const) for (let c = 0; c < line(editor, n).length; c++) expect({ n, c, codes: codesAt(after[n]!, c) }).toEqual({ n, c, codes: codesAt(fileRows[m]!, c) });
      expect(codesAt(after[1]!, 4)).toEqual([STRING]);
      expect(codesAt(after[2]!, 3)).toEqual([STRING]);
    });

    test(`F2-2 ${renderer}: a line before the range changes nothing: an open string there does not reach the declared lines`, async () => {
      // line 0 opens a string and never closes it: in a file, line 1 would be inside that string
      const text = '"opened on the line before\n  (defun c (y) "two")\nplain';
      const editor = await createStartedEditor(text);
      executeTlisp(editor, "(cursor-move 2 4)");
      declare(editor, 1, 1);
      const after = rows(frame(editor, false), 40, 6);
      const file = await createStartedEditor('  (defun c (y) "two")\nplain');
      executeTlisp(file, "(cursor-move 1 4)");
      const fileRows = rows(frame(file, false, "x.tlisp"), 40, 6);
      // the premise: in a file whose line 0 opens a string, line 1 is a string from its start
      const opened = await createStartedEditor(text);
      executeTlisp(opened, "(cursor-move 2 4)");
      expect(codesAt(rows(frame(opened, false, "x.tlisp"), 40, 6)[1]!, 1)).toContain(STRING);
      expect(codesAt(after[1]!, 3)).toContain(KEYWORD); // `defun`: read as the first line of an excerpt, not inside the string
      for (let c = 0; c < line(editor, 1).length; c++) expect({ c, codes: codesAt(after[1]!, c) }).toEqual({ c, codes: codesAt(fileRows[0]!, c) });
      expect(after[0]).toBe(rows(frame(editor, false), 40, 6)[0]);
    });

    test(`F2-2 ${renderer}: a token of a declared line is drawn over a face on the same cells, as a token of a file is`, async () => {
      const editor = await createStartedEditor(TEXT);
      executeTlisp(editor, "(cursor-move 3 5)");
      declare(editor, 1, 1);
      executeTlisp(editor, '(buffer-set-face 1 0 1 7 "help-link")');
      const row = rows(frame(editor, false), 40, 6)[1]!;
      expect(codesAt(row, 1)).toEqual(["\x1b[38;2;97;175;239m"]); // a blank: the face of the range
      expect(codesAt(row, 5)).toEqual([NUMBER]);                   // `1`: the token, and not the face over it
    });

    test(`F2-2 ${renderer}: a declared line under wrap: the selected rows (those that hold \`defun\`, \`string\` or \`42\`) have the codes of the same rows in a file`, async () => {
      const long = '(defun long-name (argument) "a string long enough to wrap over rows and rows of a narrow window" 42)';
      const editor = await createStartedEditor(`${long}\nplain`);
      executeTlisp(editor, "(cursor-move 1 0)"); // the cursor of the block leaves the rows this test reads
      declare(editor, 0, 0);
      const wrapped = rows(frame(editor, true), 24, 8);
      const file = await createStartedEditor(`${long}\nplain`);
      executeTlisp(file, "(cursor-move 1 0)");
      const fileWrapped = rows(frame(file, true, "x.tlisp"), 24, 8);
      const pageRows = wrapped.filter((r) => plainText(r).includes("defun") || plainText(r).includes("string") || plainText(r).includes("42"));
      const fileRows = fileWrapped.filter((r) => plainText(r).includes("defun") || plainText(r).includes("string") || plainText(r).includes("42"));
      expect(pageRows.length).toBeGreaterThanOrEqual(3);
      expect(pageRows.length).toBe(fileRows.length);
      // the selected rows, cell for cell
      for (let r = 0; r < pageRows.length; r++) {
        const text = plainText(pageRows[r]!).trimEnd();
        for (let c = 0; c < text.length; c++) expect({ r, c, codes: codesAt(pageRows[r]!, c) }).toEqual({ r, c, codes: codesAt(fileRows[r]!, c) });
      }
    });
  }
});

describe("SPEC-423 F2-2: a pane draws the declared lines of the buffer it shows", () => {
  const window = (id: string, buffer: TextBufferImpl): Window => ({ id, buffer, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
  /** Two panes side by side at 60 cells: the left one is focused and on `left`; the right one shows `right`. */
  const split = (editor: Editor, left: TextBufferImpl, right: TextBufferImpl): EditorState =>
    ({ ...frame(editor, false), currentBuffer: left, windows: [window("w-left", left), window("w-right", right)], currentWindowIndex: 0, faceSpans: undefined, bufferLanguages: undefined });
  for (const [renderer, rows] of RENDERERS) {
    test(`F2-2 ${renderer}: a pane that is not focused shows the declared lines of its own buffer; the focused pane shows none when its buffer declares none`, async () => {
      const editor = await createStartedEditor('(defun left (x) "L")');
      executeTlisp(editor, "(cursor-move 0 19)");
      const right = TextBufferImpl.create(TEXT).withLanguages([{ start: { line: 2, column: 0 }, end: { line: 2, column: TEXT.split("\n")[2]!.length }, language: "tlisp" }]) as TextBufferImpl;
      const screen = rows(split(editor, editor.getState().currentBuffer as TextBufferImpl, right), 60, 5);
      const row = screen[2]!; // the third row of the screen: line 2 of the right pane; the left pane has ONE line, so a filler there
      const first = screen[0]!; // the first row of the screen: line 0 in each pane
      const rightAt = plainText(row).lastIndexOf("(defun c (y)");
      expect(rightAt).toBeGreaterThan(0);                            // the witness: the right pane is on this row
      expect(plainText(row).includes("(defun left")).toBe(false);    // the left pane has no line on this row (nothing to read there)
      const leftAt = plainText(first).indexOf("(defun left");        // the witness: the left pane (focused) is on the first row
      expect(leftAt).toBeGreaterThanOrEqual(0);
      expect(codesAt(row, rightAt + 1)).toEqual([BOLD, KEYWORD]);    // the right pane: line 2 of its buffer is declared
      expect(codesAt(row, rightAt + 14)).toEqual([STRING]);
      expect(codesAt(first, leftAt + 1)).toEqual([]);                // the left pane (focused): its one line, and its buffer declares nothing
      expect(codesAt(first, leftAt + 15)).toEqual([]);               // the `L` of its string: no token
      expect(codesAt(screen[1]!, plainText(screen[1]!).indexOf("(b 1)") + 3)).toEqual([]); // the right pane: line 1 is not declared
    });
  }
});

describe("SPEC-423 F2-3: a buffer with a file keeps the colours of its file name; the declared ranges add to them", () => {
  test("F2-3 the capture: in each pane of a split on a buffer of TypeScript with a range declared Markdown, the keyword and the number of the file win over the token of Markdown that covers them", async () => {
    const editor = await createStartedEditor("**const n = 1**\nplain");
    executeTlisp(editor, "(cursor-move 1 0)");
    declare(editor, 0, 0, "markdown");
    const buffer = editor.getState().currentBuffer as TextBufferImpl;
    const pane = (id: string): Window => ({ id, buffer, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
    const row = captureFrame({ ...frame(editor, false, "x.ts"), windows: [pane("w-left"), pane("w-right")], currentWindowIndex: 0 }, 60, 5)[0]!;
    const alone = await createStartedEditor("**const n = 1**\nplain");
    executeTlisp(alone, "(cursor-move 1 0)");
    const aloneRow = captureFrame(frame(alone, false, "x.ts"), 60, 5)[0]!;
    const md = await createStartedEditor("**const n = 1**\nplain");
    executeTlisp(md, "(cursor-move 1 0)");
    const mdRow = captureFrame(frame(md, false, "x.md"), 60, 5)[0]!;
    const first = plainText(row).indexOf("**const");
    const second = plainText(row).lastIndexOf("**const");
    expect(second).toBeGreaterThan(first);
    const keyword = plainText(aloneRow).indexOf("const"), name = plainText(aloneRow).indexOf(" n ") + 1;
    for (const start of [first, second]) {
      for (const c of [keyword, keyword + 4, keyword + 10]) expect({ start, c, codes: codesAt(row, start + c) }).toEqual({ start, c, codes: codesAt(aloneRow, c) }); // the keyword and the number of the file
      expect(codesAt(aloneRow, name)).toEqual([]);                        // the `n`: nothing from the file
      expect(codesAt(row, start + name)).toEqual(codesAt(mdRow, name));
    }
  });

  test("F2-3 the capture: in each pane of a split on one buffer of Markdown, the title keeps the colour of the file over the comment of a range declared Python", async () => {
    const editor = await createStartedEditor("# x\nplain");
    executeTlisp(editor, "(cursor-move 1 0)");
    declare(editor, 0, 0, "python");
    const buffer = editor.getState().currentBuffer as TextBufferImpl;
    const pane = (id: string): Window => ({ id, buffer, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
    const row = captureFrame({ ...frame(editor, false, "x.md"), windows: [pane("w-left"), pane("w-right")], currentWindowIndex: 0 }, 60, 5)[0]!;
    const alone = await createStartedEditor("# x\nplain");
    executeTlisp(alone, "(cursor-move 1 0)");
    const aloneRow = captureFrame(frame(alone, false, "x.md"), 60, 5)[0]!;
    const first = plainText(row).indexOf("# x");
    const second = plainText(row).lastIndexOf("# x");
    expect(second).toBeGreaterThan(first);
    const ofTheFile = [0, 1, 2].map((c) => codesAt(aloneRow, plainText(aloneRow).indexOf("# x") + c)); // the three cells of the title in the file alone
    expect(ofTheFile[0]!.length).toBeGreaterThan(0);
    for (const start of [first, second]) for (const c of [0, 1, 2]) expect({ start, c, codes: codesAt(row, start + c) }).toEqual({ start, c, codes: ofTheFile[c]! });
  });

  // `const n = 1; # not typescript`: a file of TypeScript colours the keyword and the number and
  // gives the comment no colour (13 is the `#`); a range declared Python adds that of a comment.
  const LINE = "const n = 1; # not typescript";
  for (const [renderer, rows] of RENDERERS) {
    test(`F2-3 ${renderer}: the tokens of the file stay, and the declared language adds its own`, async () => {
      const editor = await createStartedEditor(`${LINE}\nsecond`);
      executeTlisp(editor, "(cursor-move 1 3)");
      const before = rows(frame(editor, false, "x.ts"), 40, 6);
      declare(editor, 0, 0, "python");
      const after = rows(frame(editor, false, "x.ts"), 40, 6);
      expect(codesAt(after[0]!, 0)).toEqual(codesAt(before[0]!, 0)); // `const`: the token of the file
      expect(codesAt(after[0]!, 0)).toContain(KEYWORD);
      expect(codesAt(after[0]!, 9)).toEqual(codesAt(before[0]!, 9)); // `1`: the token of the file
      expect(LINE.indexOf("#")).toBe(13);
      expect(codesAt(before[0]!, 13)).toEqual([]);                   // the comment: no colour from the file
      // the colour of a comment (the theme gives a comment one colour, whatever the language): that of `# x` in a file of Python
      const comment = await createStartedEditor("# not typescript\nplain");
      executeTlisp(comment, "(cursor-move 1 0)");
      const ofAComment = codesAt(rows(frame(comment, false, "x.py"), 40, 3)[0]!, 15); // the cell of `not`
      expect(ofAComment.length).toBeGreaterThan(0);                 // the premise: a comment has a colour in a file of Python
      expect(codesAt(after[0]!, 15)).toEqual(ofAComment);           // and the same colour on the declared line
      // a cell where both have a token: `def` of `// def` is a keyword to Python and a comment to
      // TypeScript; the token of the file is drawn (its token begins before, at `//`)
      const both = await createStartedEditor("lambda x: 1 // def\nplain");
      executeTlisp(both, "(cursor-move 1 0)");
      declare(both, 0, 0, "python");
      const row = rows(frame(both, false, "x.ts"), 40, 4)[0]!;
      expect(codesAt(row, 0)).toContain(KEYWORD);                    // `lambda`: a keyword of Python only
      // the three cells of `def` (columns 15, 16 and 17), where the comment of the file (TypeScript) covers a
      // keyword of the declared language (Python): the colour of the comment, and no keyword
      const LINE_BOTH = "lambda x: 1 // def";
      expect(LINE_BOTH.indexOf("def")).toBe(15);                     // the premise, read and not counted: where `def` begins
      const asPython = await createStartedEditor(`${LINE_BOTH}\nplain`);
      executeTlisp(asPython, "(cursor-move 1 0)");
      const pythonRow = rows(frame(asPython, false, "x.py"), 40, 4)[0]!;
      const colourOfAComment = codesAt(rows(frame(comment, false, "x.py"), 40, 3)[0]!, 15);
      for (const c of [15, 16, 17]) {
        expect({ c, keywordToPython: codesAt(pythonRow, c).includes(KEYWORD) }).toEqual({ c, keywordToPython: true }); // the witness: to Python alone, `def` is a keyword
        expect({ c, codes: codesAt(row, c) }).toEqual({ c, codes: colourOfAComment }); // on the declared line of a file of TypeScript: the comment of the file
      }
      // a cell where both tokens BEGIN on it: `# x` is a title to Markdown and a comment to
      // Python; the token of the file is drawn
      const title = await createStartedEditor("# x\nplain");
      executeTlisp(title, "(cursor-move 1 0)");
      declare(title, 0, 0, "python");
      // (the row of a file of Markdown begins with a mark of the fold: the title begins one cell later)
      const titleRow = rows(frame(title, false, "x.md"), 40, 4)[0]!;
      const alone = await createStartedEditor("# x\nplain");
      executeTlisp(alone, "(cursor-move 1 0)");
      const aloneRow = rows(frame(alone, false, "x.md"), 40, 4)[0]!;
      const at = plainText(titleRow).indexOf("# x");
      expect(at).toBe(1);
      expect(codesAt(aloneRow, at).length).toBeGreaterThan(0);             // the premise: a file of Markdown colours the title
      for (const c of [at, at + 1, at + 2]) expect({ c, codes: codesAt(titleRow, c) }).toEqual({ c, codes: codesAt(aloneRow, c) }); // the same codes with the declared range
      const py = await createStartedEditor("# x\nplain");
      executeTlisp(py, "(cursor-move 1 0)");
      const pyRow = rows(frame(py, false, "x.py"), 40, 4)[0]!;
      expect(plainText(pyRow).indexOf("# x")).toBe(at);
      expect(codesAt(pyRow, at)).not.toEqual(codesAt(titleRow, at));        // and not the comment of Python
      // a declared token that BEGINS BEFORE tokens of the file and covers them: `**const n = 1**`
      // is one token (bold) to Markdown; the keyword and the number of TypeScript keep their
      // colours on their cells, and a cell the file does not colour (the `n`) has the colour of
      // the token of Markdown, as in a file of Markdown
      const quoted = "**const n = 1**";
      const covering = await createStartedEditor(`${quoted}\nplain`);
      executeTlisp(covering, "(cursor-move 1 0)");
      declare(covering, 0, 0, "markdown");
      const coveringRow = rows(frame(covering, false, "x.ts"), 40, 4)[0]!;
      const fileAlone = await createStartedEditor(`${quoted}\nplain`);
      executeTlisp(fileAlone, "(cursor-move 1 0)");
      const fileRow = rows(frame(fileAlone, false, "x.ts"), 40, 4)[0]!;
      const mdAlone = await createStartedEditor(`${quoted}\nplain`);
      executeTlisp(mdAlone, "(cursor-move 1 0)");
      const mdRow = rows(frame(mdAlone, false, "x.md"), 40, 4)[0]!;
      const keyword = quoted.indexOf("const"), number = quoted.indexOf("1"), name = quoted.indexOf(" n ") + 1;
      expect(codesAt(fileRow, keyword)).toContain(KEYWORD);               // the premise: the keyword of the file
      expect(codesAt(fileRow, number)).toContain(NUMBER);
      expect(codesAt(fileRow, name)).toEqual([]);                         // and nothing on the `n`
      expect(codesAt(mdRow, name).length).toBeGreaterThan(0);              // the premise: Markdown colours the cell of the name
      for (let c = keyword; c < keyword + 5; c++) expect({ c, codes: codesAt(coveringRow, c) }).toEqual({ c, codes: codesAt(fileRow, c) }); // the file wins
      expect(codesAt(coveringRow, number)).toEqual(codesAt(fileRow, number));
      expect(codesAt(coveringRow, name)).toEqual(codesAt(mdRow, name));    // the declared language adds
      expect(codesAt(coveringRow, 0)).toEqual(codesAt(mdRow, 0));
      expect(after[1]).toBe(before[1]);                              // outside the range
    });
  }
});

describe("SPEC-423 F2-2: what the composition of the spans costs", () => {
  test("F2-2 the composition copies the lines of its base that have a span: it does not walk to the last index of a base whose lines with a span are far down a buffer", () => {
    // the base: the result of a merge whose only line with a span is the line 500 000; a proxy
    // counts the times a cell of it is READ (a copy that walks to the last index reads them all)
    const span: HighlightSpan = { start: 0, end: 1, style: { bold: true } };
    const sparse: HighlightSpan[][] = [];
    sparse[500000] = [span];
    let reads = 0;
    const base = new Proxy(sparse, { get(target, key) { reads++; return target[key as unknown as number]; } });
    const merged = mergeUnderSpans(base, { 1: [span] })!;
    expect(Object.keys(merged)).toEqual(["1", "500000"]);
    expect(merged[1]).toEqual([span]);
    expect(merged[500000]).toEqual([span]); // the span under is cut around the cell the base styles
    expect({ reads, limit: 1000, passed: reads < 1000 }).toEqual({ reads, limit: 1000, passed: true });
    // a spread of the same base reads every index up to the last one: the measure tells the two apart
    let spreadReads = 0;
    const base2 = new Proxy(sparse, { get(target, key) { spreadReads++; return target[key as unknown as number]; } });
    [...base2];
    expect(spreadReads).toBeGreaterThan(500000);
  });
});

describe("SPEC-423 F2-5 and F2-6: a buffer with no declared range, and the text for a program", () => {
  test("F2-5 the field absent and the field empty give the same capture; a declared range changes the capture", () => {
    // (the six tests of F1-9 in test/unit/faces.test.ts compare the frames of the three sample
    // files with those of main; they run with these tests)
    const recorded = JSON.parse(readFileSync(new URL("../fixtures/faces-423/main-frames.json", import.meta.url), "utf8")) as { main: string; cases: { case: { name: string; wrap: boolean; width: number; height: number }; capture: string[]; client: string[] }[] };
    expect(recorded.cases.length).toBe(6);
    expect(recorded.main).toBe("ffb9fd03");
    const buffer = TextBufferImpl.create("(defun a (x) \"one\")\nplain");
    const state = {
      currentBuffer: buffer, cursorPosition: { line: 1, column: 2 }, mode: "normal", statusMessage: "", viewportTop: 0, viewportLeft: 0,
      config: { ...CONFIG_NO_NUMBERS, wordWrap: false }, commandLine: "", mxCommand: "", activeMinorModes: [],
    } as EditorState;
    const none = captureFrame(state, 40, 4);
    expect(captureFrame({ ...state, bufferLanguages: [] }, 40, 4)).toEqual(none);
    expect(captureFrame({ ...state, bufferLanguages: undefined }, 40, 4)).toEqual(none);
    // a buffer that declares a range is the one case that differs (F2-2 proves what it draws)
    const range = { start: { line: 0, column: 0 }, end: { line: 0, column: TEXT.split("\n")[0]!.length }, language: "tlisp" };
    const declared = buffer.withLanguages([range]);
    expect(captureFrame({ ...state, currentBuffer: declared, bufferLanguages: [range], languageSpans: languageSpansOf(declared) }, 40, 4)).not.toEqual(none);
    // the renderers read the tokens from the field of the state and tokenize nothing (F2-7): a state that
    // carries a declared range without its tokens draws as one with no range
    expect(captureFrame({ ...state, currentBuffer: declared, bufferLanguages: [range] }, 40, 4)).toEqual(none);
    expect(captureFrame({ ...state, currentBuffer: declared, languageSpans: languageSpansOf(declared) }, 40, 4)).not.toEqual(none); // the ranges themselves are not read by a renderer
  });

  test("F2-6 the text for a program is the same text: no colour code and no marker goes into buffer-text or buffer-line", async () => {
    const editor = await createStartedEditor(TEXT);
    const before = String(executeTlisp(editor, "(buffer-text)").value);
    const linesBefore = [0, 1, 2, 3].map((n) => line(editor, n));
    declare(editor, 0, 3);
    expect(String(executeTlisp(editor, "(buffer-text)").value)).toBe(before);
    expect([0, 1, 2, 3].map((n) => line(editor, n))).toEqual(linesBefore);
    for (const n of [0, 1, 2, 3]) expect(line(editor, n)).not.toContain("\x1b");
    expect(before).toBe(TEXT);
    expect(Number(executeTlisp(editor, "(buffer-line-count)").value)).toBe(4);
  });
});

/** A buffer whose declared range holds a string of several lines, with a line after the range. */
const LONG = '(defun a ()\n  "a string\nthat goes on\nand ends here")\nplain';
/** The text of line N of the buffer a state shows, or `<none>` above or below what it holds. */
const textOf = (state: EditorState, n: number): string => {
  const line = state.currentBuffer!.getLine(n);
  return Either.isRight(line) ? line.right : "<none>";
};

describe("SPEC-423 F2-7: the tokens of the declared lines travel with the state: a client has the rows of its window and tokenizes none", () => {
  for (const [renderer, rows] of RENDERERS) {
    test(`F2-7 ${renderer}: a state deserialized from the wire, whose window begins INSIDE a string of several lines of a declared range, colours that string, cell for cell as the whole buffer does`, async () => {
      const editor = await createStartedEditor(LONG);
      declare(editor, 0, 3);
      executeTlisp(editor, "(cursor-move 4 5)"); // the block cursor leaves the cells this test reads
      const whole = frame(editor, false);
      expect(whole.languageSpans?.[3]?.length).toBeGreaterThan(0); // the witness: the tokens are on the state of the editor
      // the reference: the whole buffer, its window at line 2 (the client draws the same rows)
      const reference = rows({ ...whole, viewportTop: 2 }, 40, 4);
      expect(plainText(reference[0]!).trimEnd()).toBe("that goes on");
      // the wire carries the rows of the window only: three rows of the buffer from line 2, and no line above or below them
      const json = editorStateToJson({ ...whole, viewportTop: 2 }, 4, 40);
      const onTheClient = jsonToEditorState(json as never);
      const held = (n: number): string => textOf(onTheClient, n);
      expect({ above: held(1), first: held(2), second: held(3), third: held(4), below: held(5) }).toEqual({ above: "", first: "that goes on", second: 'and ends here")', third: "plain", below: "" });
      expect(onTheClient.languageSpans).toEqual(whole.languageSpans); // and yet the tokens of the range are there, those of its first lines too
      const drawn = rows(onTheClient, 40, 4);
      expect(plainText(drawn[0]!).trimEnd()).toBe("that goes on"); // the window begins inside the string: a line of the string only
      expect(codesAt(drawn[0]!, 5)).toEqual([STRING]);
      for (const i of [0, 1]) for (let c = 0; c < textOf(onTheClient, 2 + i).length; c++) expect({ i, c, codes: codesAt(drawn[i]!, c) }).toEqual({ i, c, codes: codesAt(reference[i]!, c) });
      expect(codesAt(drawn[2]!, 3)).toEqual([]); // `plain` keeps no token
    });
  }

  test("F2-7 the client repaints when the tokens of the declared lines change and nothing else does: a declaration changes no text, no cursor and no mode", async () => {
    const editor = await createStartedEditor(LONG);
    const none = frame(editor, false);
    declare(editor, 0, 3);
    const declared = frame(editor, false);
    expect(declared.languageSpans).toBeDefined();
    expect({ cursor: declared.cursorPosition, mode: declared.mode }).toEqual({ cursor: none.cursorPosition, mode: none.mode });
    for (const n of [0, 1, 2, 3, 4]) expect(declared.currentBuffer!.getLine(n)).toEqual(none.currentBuffer!.getLine(n)); // the text is the same
    expect(shouldRepaint(repaintSnapshot(none, 1, 1), repaintSnapshot(declared, 1, 1))).toBe(true);
    expect(shouldRepaint(repaintSnapshot(declared, 1, 1), repaintSnapshot({ ...declared }, 1, 1))).toBe(false);
  });

  test("F2-7 the tokens of a declared range are made once for a buffer and follow its text: an edit of a declared line makes another buffer, whose tokens are read again", async () => {
    const editor = await createStartedEditor(LONG);
    declare(editor, 0, 4); // the last line too: the edit lands in the range
    expect(editor.getState().languageSpans?.[4]).toBeUndefined(); // the witness: `plain` has no token before the edit
    const first = editor.getState().languageSpans!;
    expect(Object.keys(first).length).toBeGreaterThan(0); // the witness: the range has tokens
    expect(editor.getState().languageSpans).toBe(first); // the same buffer: the same tokens, not made again
    // frozen at its four levels: the map, each row, each span and the style of a span
    const spans = Object.values(first).flat();
    expect({ map: Object.isFrozen(first), rows: Object.values(first).every((row) => Object.isFrozen(row)), spans: spans.every((span) => Object.isFrozen(span)), styles: spans.every((span) => Object.isFrozen(span.style)) })
      .toEqual({ map: true, rows: true, spans: true, styles: true });
    // the style of a span is a COPY: not the object of the theme, which the tokenizer returns as it is, and which
    // is neither frozen nor handed out. The same token read both ways: the keyword `defun` of the first line.
    const ofTheTokenizer = computeHighlightSpans((n) => LONG.split("\n")[n]!, 0, 1, "x.tlisp")[0]![0]!;
    const ofTheSpan = first[0]!.find((span) => span.start === ofTheTokenizer.start && span.end === ofTheTokenizer.end); // the span of the same token
    expect(ofTheSpan).toBeDefined();                                   // the witness: the token of the tokenizer is among the spans of the declared line
    expect(ofTheSpan!.style).not.toBe(ofTheTokenizer.style);
    expect(Object.isFrozen(ofTheTokenizer.style)).toBe(false);         // the object of the theme is left as it was
    expect({ ...ofTheSpan!.style }).toEqual({ ...ofTheTokenizer.style }); // and the copy says the same
    executeTlisp(editor, '(cursor-move 4 0)');
    executeTlisp(editor, '(buffer-insert "42 ")');
    const after = editor.getState().languageSpans;
    expect(after).not.toBe(first);
    expect(after?.[4]?.some((span) => span.style.fg !== undefined)).toBe(true); // line 4 (`42 plain`) has a token now
    expect(editor.getState().languageSpans).toBe(after);
  });

  test("F2-7 a declared range whose lines have no token is tokenized ONCE: the answer that there is none is kept, as the tokens are", () => {
    /** The buffer behind a proxy that counts how many times its lines are read. */
    const counted = (text: string, lastColumn: number): { buffer: TextBufferImpl; lineReads: () => number } => {
      let reads = 0;
      const real = TextBufferImpl.create(text).withLanguages([{ start: { line: 0, column: 0 }, end: { line: text.split("\n").length - 1, column: lastColumn }, language: "tlisp" }]) as TextBufferImpl;
      const proxy = new Proxy(real, {
        get(target, property) {
          if (property === "getLine") return (...args: unknown[]) => { reads += 1; return (target.getLine as unknown as (...a: unknown[]) => unknown)(...args); };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as TextBufferImpl;
      return { buffer: proxy, lineReads: () => reads };
    };
    const tokenless = counted("plain\nplain too", 9); // no line a tokenizer of T-Lisp colours
    expect(languageSpansOf(tokenless.buffer)).toBeUndefined();
    expect(tokenless.lineReads()).toBeGreaterThan(0); // the witness: the lines were read to learn that there is no token
    const reads = tokenless.lineReads();
    expect(languageSpansOf(tokenless.buffer)).toBeUndefined();
    expect(tokenless.lineReads()).toBe(reads); // and not read again at the next read of the same buffer
    const tokened = counted('(defun a () "s")', 15);
    expect(Object.keys(languageSpansOf(tokened.buffer) ?? {}).length).toBeGreaterThan(0); // the witness: tokens
    const readsToo = tokened.lineReads();
    expect(Object.keys(languageSpansOf(tokened.buffer) ?? {}).length).toBeGreaterThan(0);
    expect(tokened.lineReads()).toBe(readsToo);
  });

  test("F2-7 each frame of the daemon carries the tokens of the declared lines of ITS buffer: two frames on two buffers that declare differently, whatever buffer the editor shows", async () => {
    const home = mkdtempSync(join(tmpdir(), "tmax-423p2-home-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const server = new TmaxServer(testSocketPath("languages-423p2"), true);
    try {
      await server.startEditor();
    } finally {
      process.env.HOME = oldHome;
    }
    const run = (code: string): void => {
      const r = (server as unknown as { editor: { getInterpreter(): { execute(code: string): unknown } } }).editor.getInterpreter().execute(code);
      if (r && typeof r === "object" && "_tag" in r && r._tag === "Left") throw new Error(`${code}: ${JSON.stringify(r)}`);
    };
    const send = async (method: string, params?: unknown): Promise<Record<string, unknown>> => {
      const response = (await (server as unknown as { processRequest: (r: unknown) => Promise<unknown> }).processRequest({ jsonrpc: "2.0", id: 1, method, params })) as { result?: unknown; error?: { message: string } };
      if (response.error) throw new Error(response.error.message);
      return response.result as Record<string, unknown>;
    };
    /** What a frame carries, as plain data. */
    const carriedBy = async (frameId: string): Promise<unknown> => {
      const carried = (await send("render-state", { frameId })).languageSpans;
      return carried === undefined ? undefined : JSON.parse(JSON.stringify(carried));
    };
    /** The tokens of a text with a declared range, made apart from the editor: what the frame is to carry. */
    const expectedOf = (text: string, last: number): unknown => JSON.parse(JSON.stringify(languageSpansOf(TextBufferImpl.create(text).withLanguages([{ start: { line: 0, column: 0 }, end: { line: last, column: text.split("\n")[last]!.length }, language: "tlisp" }]) as TextBufferImpl)));
    const OTHER = '(defun b (y) "B")\nx\ny'; // another buffer: its first line alone has a token
    try {
      run('(buffer-create "a.tlisp")'); // the buffer the editor opens with is read-only
      run('(switch-to-buffer "a.tlisp")');
      run(`(buffer-insert-at-position 0 0 ${JSON.stringify(LONG)})`);
      run(`(buffer-set-languages (list (list 0 3 "tlisp")))`);
      run("(cursor-move 3 0)");
      run("(viewport-top-set 2)"); // the first frame is left with its window inside the string: it begins at line 2, and the string opens on line 1
      const frameA = server.createFrame("client-423p2-a", "tui");
      expect(await carriedBy(frameA)).toEqual(expectedOf(LONG, 3)); // the frame on A carries the tokens of A
      run('(buffer-create "b.tlisp")');
      run('(switch-to-buffer "b.tlisp")');
      run(`(buffer-insert-at-position 0 0 ${JSON.stringify(OTHER)})`);
      const frameB = server.createFrame("client-423p2-b", "tui");
      // B declares nothing while the editor shows B and the buffer of the other frame declares: B's frame carries none, A's still carries A's
      expect(await carriedBy(frameB)).toBeUndefined();
      expect(await carriedBy(frameA)).toEqual(expectedOf(LONG, 3));
      run('(buffer-set-languages (list (list 0 2 "tlisp")))');
      const a = await carriedBy(frameA);
      const b = await carriedBy(frameB);
      expect(a).toEqual(expectedOf(LONG, 3));
      expect(b).toEqual(expectedOf(OTHER, 2));
      expect(JSON.stringify(a)).not.toBe(JSON.stringify(b)); // the witness: the two buffers declare differently
      // the editor shows B: the tokens of ITS state are those of B, and not those of the other frame
      const held = JSON.parse(JSON.stringify((server as unknown as { editor: { getState(): EditorState } }).editor.getState().languageSpans));
      expect({ heldIsB: JSON.stringify(held) === JSON.stringify(b), heldIsA: JSON.stringify(held) === JSON.stringify(a) }).toEqual({ heldIsB: true, heldIsA: false });
      // the declarations of B are cleared: the frame on B carries none; the frame on A still carries those of A
      run('(buffer-set-languages (list))');
      expect(await carriedBy(frameB)).toBeUndefined();
      expect(await carriedBy(frameA)).toEqual(expectedOf(LONG, 3));
      // the capture of the frame left on A, whose window begins inside the string, while the editor shows B: the text of A, and its string coloured
      const linesA = (await send("capture", { frameId: frameA, width: 40, height: 4 })).lines as string[];
      const rowsA = linesA.filter((r) => plainText(r).includes("that goes on") || plainText(r).includes('and ends here")'));
      expect(rowsA.length).toBe(2);
      expect(rowsA.every((r) => r.includes(STRING))).toBe(true);
      const linesB = (await send("capture", { frameId: frameB, width: 40, height: 4 })).lines as string[];
      expect(linesB.some((r) => plainText(r).includes('(defun b (y) "B")'))).toBe(true); // the witness: the capture of B is of B
      expect(linesB.some((r) => plainText(r).includes("that goes on"))).toBe(false); // and holds no text of A
    } finally {
      await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
