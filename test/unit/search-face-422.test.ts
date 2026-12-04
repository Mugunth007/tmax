/**
 * @file search-face-422.test.ts
 * @description #422 / SPEC-422: the matches of a search have a background of their own, under the
 * tokens of the language; the match the cursor is on has a second one.
 *
 * Three levels, each with its own proof:
 * 1. THE REAL PATH (S-1): the terminal client in a pseudo-terminal of 80 by 24, on a daemon of
 *    this process. The search runs as its primitives run them — `search-incremental-start`, then
 *    `search-incremental-update` a character at a time — asked through the daemon. (No key of the
 *    editor reaches these primitives today: after `/` the letters typed go to the normal mode,
 *    measured in the spec, section 2.)
 * 2. THE SEARCH IN AN EDITOR (S-2 to S-6): the same primitives in an editor; the rows of the
 *    capture and of the terminal client, cell by cell, next to the same cell with no match.
 * 3. THE WIRE (S-7): the state of the editor, the state of a frame, the round trip, the repaint.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditorState, Window } from "../../src/core/contracts/editor.ts";
import type { Range } from "../../src/core/contracts/primitives.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";
import { editorStateToJson, jsonToEditorState } from "../../src/server/serialize.ts";
import { repaintSnapshot, shouldRepaint } from "../../src/client/repaint-decision.ts";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import { modelToEditorState } from "../../src/editor/functional/model.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
// A namespace import: on a main without the export the one test that needs it fails, not the file.
import * as tui from "../../src/client/tui-client.ts";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";

/** The background of a match of the search on the terminal: `#3e4451`, the colour of the selection. */
const MATCH = "\x1b[48;2;62;68;81m";
/** The background of the match the cursor is on: `#4b5263`. */
const CURRENT = "\x1b[48;2;75;82;99m";
/** The background and the foreground of the block cursor (`CURSOR_FACE`: black on white). */
const CURSOR_BG = "\x1b[48;5;231m";
const CURSOR_FG = "\x1b[38;5;16m";
const BOLD = "\x1b[1m";

/** A T-Lisp file of six lines. `d` is on the first four (column 2, 11, 4 and 2); `defun` on lines 1, 3 and 4.
 *  The last line is for the cursor of the editor that has no match to compare with. */
const LINES = ['(defun one ()', '  "two words")', ";; defun comment", "(defun two ())", "x", "z"];
const FILE = LINES.join("\n");
/** The line of the cursor of the editor that has no match to compare with. */
const PLAIN_CURSOR_LINE = 5;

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
      else if (p === "22") open = open.filter((c) => !c.startsWith("\x1b[1m") && !c.startsWith("\x1b[2m"));
      else if (p === "24") open = open.filter((c) => !c.startsWith("\x1b[4m"));
      else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
      else open.push(`\x1b[${p}m`);
    }
  }
  text += row.slice(last);
  if (text) out.push({ text, codes: [...open] });
  return out;
}
const plainText = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
/** The cells of a row: one a character, each with the codes in force on it. */
type Cell = { text: string; codes: string[] };
const cells = (row: string): Cell[] => runs(row).flatMap((r) => [...r.text].map((ch) => ({ text: ch, codes: r.codes })));
const has = (cell: Cell | undefined, code: string): boolean => cell?.codes.includes(code) ?? false;
const colour = (cell: Cell | undefined): boolean => (cell?.codes ?? []).some((c) => c.startsWith("\x1b[38;"));

/** How a row reached the test. The capture cuts every row to the width of the frame with
 *  `Bun.sliceAnsi`, and on the FIRST cell of a row that cut may drop or keep any of the codes
 *  that were in force before the block cursor (the block keeps its own two codes). The terminal
 *  client cuts nothing. */
type Renderer = "capture" | "client";

/** What a cell of a row with a match has: the background of a match (`match`); the match the cursor
 *  is on (`current`); the block cursor on a cell (`cursor`: the second background is under it
 *  where the cell is that of the current match); nothing (`none`). */
type Kind = "match" | "current" | "cursor" | "cursor-bare" | "none";
/** The first COUNT cells of ROW next to the same cells of PLAIN (the same row, with no match and
 *  no cursor on it). A cell of a match keeps the codes it had and takes the background; the cell
 *  of the cursor has what it had, the background under the block, and the two codes of the block
 *  (on a row of the capture only the two codes of the block are asked for). */
function expectCells(row: string, plain: string, count: number, kindOf: (cell: number) => Kind, what: string, renderer: Renderer = "capture"): void {
  const withMatch = cells(row);
  const without = cells(plain);
  expect(plainText(row)).toBe(plainText(plain)); // the same row: a match draws no text
  for (let i = 0; i < count; i++) {
    const kind = kindOf(i);
    const had = without[i]?.codes ?? [];
    const under = kind === "match" ? MATCH : kind === "cursor" || kind === "current" ? CURRENT : undefined;
    const codes = kind === "cursor" || kind === "cursor-bare" ? [...new Set([...had, ...(under ? [under] : [])]), CURSOR_FG, CURSOR_BG] : under ? [...new Set([...had, under])] : had;
    const got = withMatch[i]?.codes ?? ["NO CELL"];
    if ((kind === "cursor" || kind === "cursor-bare") && renderer === "capture") {
      expect({ what, cell: i, block: got.slice(-2) }).toEqual({ what, cell: i, block: [CURSOR_FG, CURSOR_BG] });
    } else {
      expect({ what, cell: i, kind, had, codes: got }).toEqual({ what, cell: i, kind, had, codes });
    }
  }
}
const all = (kind: Kind) => (): Kind => kind;
/** One span of cells, from FROM to TO (both included), with the cursor on CURSOR. */
const span = (from: number, to: number, cursor = -1) => (cell: number): Kind => (cell === cursor ? "cursor" : cell >= from && cell <= to ? "match" : "none");

type Look = { wrap?: boolean };
const NO_NUMBERS = { showLineNumbers: false, relativeLineNumbers: false };
/** The state of the editor as a frame carries it, without wrap and without a gutter. */
const stateOf = (editor: Editor, look: Look = {}): EditorState => {
  const s = editor.getState();
  // the line numbers are a minor mode of the editor (`line-numbers`): the modes are rebuilt
  const modes = (s.activeMinorModes ?? []).filter((m) => !["visual-line", "auto-fill", "line-numbers", "relative-line-numbers"].includes(m));
  return { ...s, activeMinorModes: look.wrap ? [...modes, "visual-line"] : modes, config: { ...s.config, ...NO_NUMBERS } };
};
const rowsOf = (state: EditorState, width: number, height = 8): string[] => captureFrame(state, width, height);
const WIDTH = 20;
const HEIGHT = 10;

/** An editor on FILE, in normal mode, the cursor at LINE, COLUMN (zero-based). */
const open = async (line = 0, column = 0): Promise<EditorFixture> => {
  const fixture = await createEditorFixture({ initialContent: FILE, bufferName: "x.tlisp" });
  executeTlisp(fixture.editor, '(set-buffer-filename "x.tlisp")');
  executeTlisp(fixture.editor, `(cursor-move ${line} ${column})`);
  return fixture;
};
/** The search as its primitives run it: the start, then one character at a time. */
const search = (editor: Editor, ...characters: string[]): void => {
  executeTlisp(editor, '(search-incremental-start "forward")');
  for (const ch of characters) executeTlisp(editor, `(search-incremental-update "${ch}")`);
};
/** The matches the editor holds, as its state carries them. */
const matchesOf = (editor: Editor): Range[] | undefined => editor.getState().searchMatches;
const range = (line: number, from: number, to: number): Range => ({ start: { line, column: from }, end: { line, column: to } });

/** Two editors on FILE: `found` after SEARCH (a function on the editor), and `plain` with its cursor on the last line. */
async function pair(searching: (editor: Editor) => void) {
  const found = await open();
  const plain = await open(PLAIN_CURSOR_LINE, 0);
  await searching(found.editor);
  return {
    found: found.editor,
    plain: plain.editor,
    rows: (width = WIDTH, height = HEIGHT): { with: string[]; without: string[] } => ({ with: rowsOf(stateOf(found.editor), width, height), without: rowsOf(stateOf(plain.editor), width, height) }),
    done: (): void => { found.dispose(); plain.dispose(); },
  };
}

describe("SPEC-422 S-2: the search in an editor — the cells that have a background, and no other", () => {
  test("S-2 the start of a search holds no match, and no row changes", async () => {
    const p = await pair((ed) => { executeTlisp(ed, '(search-incremental-start "forward")'); });
    try {
      expect(matchesOf(p.found)).toEqual([]);
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, (c) => (c === 0 ? "cursor" : "none"), "line 1"); // the cursor did not move
      for (const i of [1, 2, 3, 4]) expectCells(rows[i]!, plain[i]!, LINES[i]!.length, all("none"), `line ${i + 1}`); // the line of the cursor of neither editor is not compared
    } finally { p.done(); }
  });

  test("S-2 one letter (d): every d of the four lines has the background; the match the cursor is on is the first", async () => {
    const p = await pair((ed) => search(ed, "d"));
    try {
      expect(matchesOf(p.found)).toEqual([range(0, 1, 2), range(1, 10, 11), range(2, 3, 4), range(3, 1, 2)]);
      expect(p.found.getState().cursorPosition).toEqual({ line: 0, column: 1 });
      const { with: rows, without: plain } = p.rows();
      // line 1: the d under the cursor (a keyword: bold and coloured, kept under the block)
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, span(1, 1, 1), "line 1");
      // line 2: the d of the string keeps the colour of the string over the background
      expect(cells(plain[1]!)[10]!.codes.some((c) => c.startsWith("\x1b[38;"))).toBe(true); // the witness: a coloured token
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, span(10, 10), "line 2");
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, span(3, 3), "line 3");
      expectCells(rows[3]!, plain[3]!, LINES[3]!.length, span(1, 1), "line 4");
      expectCells(rows[4]!, plain[4]!, LINES[4]!.length, all("none"), "line 5");
    } finally { p.done(); }
  });

  test("S-2 the letters given one at a time (d, e, f, u, n): the last matches cover every cell of each match and no other", async () => {
    const p = await pair((ed) => search(ed, "d", "e", "f", "u", "n"));
    try {
      expect(matchesOf(p.found)).toEqual([range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)]);
      expect(p.found.getState().cursorPosition).toEqual({ line: 0, column: 1 });
      const { with: rows, without: plain } = p.rows();
      // line 1: the match the cursor is on: the cursor on its first cell, the second background on the four others
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, (c) => (c === 1 ? "cursor" : c >= 2 && c <= 5 ? "current" : "none"), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, all("none"), "line 2"); // its d is no more a match
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, span(3, 7), "line 3");
      expectCells(rows[3]!, plain[3]!, LINES[3]!.length, span(1, 5), "line 4");
      // the comment is still dim and coloured on every cell of the match: the codes of the plain row and the background
      for (const i of [3, 4, 5, 6, 7]) expect({ cell: i, codes: cells(rows[2]!)[i]!.codes }).toEqual({ cell: i, codes: [...cells(plain[2]!)[i]!.codes, MATCH] });
      expect(cells(plain[2]!)[3]!.codes).toContain("\x1b[2m"); // the witness: the comment is dim
    } finally { p.done(); }
  });

  test("S-2 matches that overlap (aaa in aaaa): the match the cursor is on takes its whole range over the other", async () => {
    const text = "aaaa\nzzzz"; // the matches are on the first line; the cursor of the plain editor on the second
    const found = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    const plain = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    try {
      search(found.editor, "a", "a", "a"); // from the first cell: the matches are columns 0 to 2 and 1 to 3; the cursor on the first
      expect(matchesOf(found.editor)).toEqual([range(0, 0, 3), range(0, 1, 4)]);
      expect(found.editor.getState().cursorPosition).toEqual({ line: 0, column: 0 });
      const plainState: EditorState = { ...stateOf(plain.editor), cursorPosition: { line: 1, column: 0 } };
      let row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
      expectCells(row, rowsOf(plainState, WIDTH)[0]!, 4, (c) => (c === 0 ? "cursor" : c <= 2 ? "current" : "match"), "the cursor on the first match");
      // the cursor on the second cell: the match that starts there is the one the cursor is on, over the cells it shares with the first
      executeTlisp(found.editor, "(cursor-move 0 1)");
      row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
      expectCells(row, rowsOf(plainState, WIDTH)[0]!, 4, (c) => (c === 0 ? "match" : c === 1 ? "cursor" : "current"), "the cursor on the second match");
      // the cursor on a cell where no match starts: every cell the first background
      executeTlisp(found.editor, "(cursor-move 0 2)");
      row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
      expectCells(row, rowsOf(plainState, WIDTH)[0]!, 4, (c) => (c === 2 ? "cursor" : "match"), "the cursor on no match"); // the block alone on its cell: no second background there
      // a selection over the line does not take the cells of the match the cursor is on
      executeTlisp(found.editor, "(progn (cursor-move 0 0) (visual-enter-line-mode) (cursor-move 0 1))");
      expect(stateOf(found.editor).visualSelection?.mode).toBe("line");
      row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
      expectCells(row, rowsOf(plainState, WIDTH)[0]!, 4, (c) => (c === 0 ? "match" : c === 1 ? "cursor" : "current"), "a selection over the line"); // the first cell keeps the colour of the selection, the same one
    } finally { found.dispose(); plain.dispose(); }
  });

  const BOTH_ORDERS: [string, Range[]][] = [["the longer range last", [range(0, 0, 2), range(0, 0, 4)]], ["the longer range first", [range(0, 0, 4), range(0, 0, 2)]]];
  for (const [order, ranges] of BOTH_ORDERS) {
    test(`S-2 several ranges that start at the cursor are together the match the cursor is on (${order})`, async () => {
      const found = await createEditorFixture({ initialContent: "abcdef\nzzzzzz", bufferName: "plain.txt" }); // the cursor of the plain editor is on the second line
      const plain = await createEditorFixture({ initialContent: "abcdef\nzzzzzz", bufferName: "plain.txt" });
      try {
        executeTlisp(found.editor, `(search-set-highlight-ranges (quote (${ranges.map((r) => `(0 ${r.start.column} ${r.end.column - r.start.column})`).join(" ")})))`);
        expect(matchesOf(found.editor)).toEqual(ranges);
        expect(found.editor.getState().cursorPosition).toEqual({ line: 0, column: 0 }); // the cursor on the cell where both start
        // without a selection: the cursor on the first cell, the second background to the END OF THE LONGER RANGE
        let row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
        expectCells(row, rowsOf(stateOf(plain.editor), WIDTH)[0]!, 6, (c) => (c === 0 ? "cursor" : c <= 3 ? "current" : "none"), order);
        // with a selection of the line: the same four cells; the selection keeps the two cells after them
        await found.editor.handleKey("V"); // line mode: the whole line is selected, the cursor on its first cell
        expect(stateOf(found.editor).visualSelection?.mode).toBe("line");
        row = rowsOf(stateOf(found.editor), WIDTH)[0]!;
        expectCells(row, rowsOf(stateOf(plain.editor), WIDTH)[0]!, 6, (c) => (c === 0 ? "cursor" : c <= 3 ? "current" : "match"), `${order}, with a selection`); // the colour of the selection is that of a match
      } finally { found.dispose(); plain.dispose(); }
    });
  }

  test("S-2 a pattern with no match: nothing has a background, and the cursor stays where the last match left it", async () => {
    const p = await pair((ed) => search(ed, "d"));
    try {
      expect(p.rows(30).with[3]).toContain(MATCH); // the witness: with the pattern d, the d of line 4 has the background
      executeTlisp(p.found, '(search-incremental-update "z")');
      expect(matchesOf(p.found)).toEqual([]);
      expect(p.found.getState().cursorPosition).toEqual({ line: 0, column: 1 });
      const { with: rows, without: plain } = p.rows();
      for (const i of [0, 1, 2, 3, 4]) expectCells(rows[i]!, plain[i]!, LINES[i]!.length, (c) => (i === 0 && c === 1 ? "cursor" : "none"), `line ${i + 1}`);
    } finally { p.done(); }
  });

  test("S-2 the backspace: a letter taken back narrows the pattern back; the last one taken back leaves nothing", async () => {
    const p = await pair((ed) => { search(ed, "d", "e", "f"); executeTlisp(ed, "(search-incremental-backspace)"); });
    try {
      expect(matchesOf(p.found)).toEqual([range(0, 1, 3), range(2, 3, 5), range(3, 1, 3)]);
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, (c) => (c === 1 ? "cursor" : c === 2 ? "current" : "none"), "line 1");
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, span(3, 4), "line 3");
      executeTlisp(p.found, "(search-incremental-backspace)"); // d
      executeTlisp(p.found, "(search-incremental-backspace)"); // nothing
      expect(matchesOf(p.found)).toEqual([]);
      expect(p.found.getState().cursorPosition).toEqual({ line: 0, column: 0 }); // back at the origin
      const empty = p.rows();
      for (const i of [0, 1, 2, 3]) expectCells(empty.with[i]!, empty.without[i]!, LINES[i]!.length, (c) => (i === 0 && c === 0 ? "cursor-bare" : "none"), `line ${i + 1}`);
    } finally { p.done(); }
  });

  test("S-2 ranges set by hand, and the cursor away from every match: each has the background of a match and none the second", async () => {
    const p = await pair((ed) => { executeTlisp(ed, "(cursor-move 4 0)"); executeTlisp(ed, "(search-set-highlight-ranges (quote ((0 1 5) (1 2 4))))"); });
    try {
      expect(matchesOf(p.found)).toEqual([range(0, 1, 6), range(1, 2, 6)]);
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, span(1, 5), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, span(2, 5), "line 2"); // the string keeps its colour under the background
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, all("none"), "line 3");

      // a range across two lines (the search makes none; built by hand on the state) is drawn on no line
      const across: EditorState = { ...stateOf(p.found), searchMatches: [range(1, 2, 6), { start: { line: 0, column: 1 }, end: { line: 2, column: 5 } }] };
      const rowsAcross = rowsOf(across, WIDTH);
      expect(cells(rowsAcross[0]!).slice(0, LINES[0]!.length).some((c) => has(c, MATCH) || has(c, CURRENT))).toBe(false); // not up to the column of its end, on its first line
      expect(cells(rowsAcross[2]!).slice(0, LINES[2]!.length).some((c) => has(c, MATCH) || has(c, CURRENT))).toBe(false); // and not on its last line
      expect(cells(rowsAcross[1]!).slice(0, LINES[1]!.length).map((c) => has(c, MATCH) ? "M" : ".").join("")).toBe("..MMMM........"); // the range on one line beside it is drawn
      // the cursor comes onto the first cell of a match: that match has the second background, the other does not
      executeTlisp(p.found, "(cursor-move 1 2)");
      const on = p.rows();
      expectCells(on.with[0]!, on.without[0]!, LINES[0]!.length, span(1, 5), "line 1");
      expectCells(on.with[1]!, on.without[1]!, LINES[1]!.length, (c) => (c === 2 ? "cursor" : c >= 3 && c <= 5 ? "current" : "none"), "line 2");
    } finally { p.done(); }
  });

  test("S-2 a range that reaches past the end of its line, and a range on a line that is not there: the cells of the line only", async () => {
    const p = await pair((ed) => { executeTlisp(ed, "(cursor-move 4 0)"); executeTlisp(ed, "(search-set-highlight-ranges (quote ((4 0 9) (7 0 3) (0 1 5))))"); });
    try {
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[4]!, plain[4]!, WIDTH, (c) => (c === 0 ? "cursor" : "none"), "line 5"); // `x`: one cell under the cursor, and no cell of the padding
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, span(1, 5), "line 1");
      for (const row of rows.slice(5)) expect(row.includes(MATCH) || row.includes(CURRENT)).toBe(false); // the filler rows
    } finally { p.done(); }
  });

  test("S-3 both renderers: the match the cursor is on keeps its colour under the second background, and the other matches theirs, in the capture and in the row the terminal client writes", async () => {
    const p = await pair((ed) => search(ed, "d", "e", "f", "u", "n"));
    try {
      const state = stateOf(p.found);
      const plainState = stateOf(p.plain);
      const rowOfClient = (s: EditorState, text: string): string => {
        const write = clientWrites(s, 40, HEIGHT).find((w) => plainText(w).includes(text));
        if (!write) throw new Error(`no row of the client shows ${JSON.stringify(text)}`);
        return write.slice(write.indexOf("H") + 1);
      };
      // the capture
      const captureRows = rowsOf(state, WIDTH);
      const plainCaptureRows = rowsOf(plainState, WIDTH);
      expectCells(captureRows[1]!, plainCaptureRows[1]!, LINES[1]!.length, all("none"), "capture, line 2");
      expectCells(captureRows[2]!, plainCaptureRows[2]!, LINES[2]!.length, span(3, 7), "capture, line 3");
      expectCells(captureRows[0]!, plainCaptureRows[0]!, LINES[0]!.length, (c) => (c === 1 ? "cursor" : c >= 2 && c <= 5 ? "current" : "none"), "capture, line 1");
      // the terminal client
      expectCells(rowOfClient(state, "two words"), rowOfClient(plainState, "two words"), LINES[1]!.length, all("none"), "client, line 2");
      expectCells(rowOfClient(state, "defun comment"), rowOfClient(plainState, "defun comment"), LINES[2]!.length, span(3, 7), "client, line 3", "client");
      // line 1: the cursor on the first cell of the current match; its background is in force under the block
      expectCells(rowOfClient(state, "(defun one"), rowOfClient(plainState, "(defun one"), LINES[0]!.length, (c) => (c === 1 ? "cursor" : c >= 2 && c <= 5 ? "current" : "none"), "client, line 1", "client");
    } finally { p.done(); }
  });
});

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

describe("SPEC-422 S-4: the search ends and the face goes with the matches", () => {
  for (const [said, end] of [["the finish of the search (Enter)", "(search-incremental-finish)"], ["the cancel of the search", "(search-incremental-cancel)"], [":nohl (search-clear-highlights)", "(search-clear-highlights)"]] as const) {
    test(`S-4 after ${said}: the editor holds no match and no row has a background`, async () => {
      const p = await pair(async (ed) => { search(ed, "d", "e", "f", "u", "n"); expect(rowsOf(stateOf(ed), WIDTH)[2]).toContain(MATCH); }); // the witness: matches before
      try {
        expect(matchesOf(p.found)?.length).toBe(3);
        executeTlisp(p.found, end);
        expect(matchesOf(p.found)).toEqual([]);
        const { with: rows } = p.rows();
        expect(rows.length).toBeGreaterThan(5);
        for (const row of rows.slice(0, 5)) {
          expect(plainText(row).trimEnd().length).toBeGreaterThan(0); // a row of the buffer, not a filler row
          expect(row.includes(MATCH) || row.includes(CURRENT)).toBe(false);
        }
      } finally { p.done(); }
    });
  }
});

describe("SPEC-422 S-5: the ways a row is drawn", () => {
  test("S-5 a wrapped line: a match cut by the break has its background on both rows; the match the cursor is on has the second", async () => {
    // 21 cells; rows of 9 that break at the last space before the edge: `one ` (columns 0 to 3), `twoone ` (4 to 10),
    // `twoone ` (11 to 17), `two` (18 to 20)
    const text = "one twoone twoone two";
    const found = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    const plain = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    try {
      search(found.editor, " ", "t"); // the matches ` t`: columns 3 and 4, 10 and 11, 17 and 18 — each cut by a break; the cursor on the first
      expect(matchesOf(found.editor)).toEqual([range(0, 3, 5), range(0, 10, 12), range(0, 17, 19)]);
      expect(found.editor.getState().cursorPosition).toEqual({ line: 0, column: 3 });
      const state = stateOf(found.editor, { wrap: true });
      // the plain editor: its cursor one past the end of the line, on the last cell of the last row (that row is read by marks only)
      const plainState: EditorState = { ...stateOf(plain.editor, { wrap: true }), cursorPosition: { line: 0, column: text.length } };
      const rows = rowsOf(state, 9, 8);
      const plainRows = rowsOf(plainState, 9, 8);
      for (const [i, textOfRow] of ["one", "twoone", "twoone", "two"].entries()) expect(plainText(rows[i]!).trimEnd()).toBe(textOfRow);
      expectCells(rows[0]!, plainRows[0]!, 4, (c) => (c === 3 ? "cursor" : "none"), "wrapped row 1"); // the space of the match, under the block: the last cell of the row
      expect(cells(rows[0]!)[3]!.codes.slice(-2)).toEqual([CURSOR_FG, CURSOR_BG]);
      expectCells(rows[1]!, plainRows[1]!, 7, (c) => (c === 0 ? "current" : c === 6 ? "match" : "none"), "wrapped row 2"); // the t of the match the cursor is on, the first cell of the row; the space of the second
      expectCells(rows[2]!, plainRows[2]!, 7, (c) => (c === 0 || c === 6 ? "match" : "none"), "wrapped row 3"); // the t of the second match, the first cell of the row; the space of the third, its last
      expect(cells(rows[3]!).slice(0, 3).map((c) => has(c, CURSOR_BG) ? "C" : has(c, CURRENT) ? "U" : has(c, MATCH) ? "M" : ".").join("")).toBe("M.."); // the t of the third match; the block of the found editor is not on this row
    } finally { found.dispose(); plain.dispose(); }
  });

  test("S-5 a scrolled row: the marker has nothing; a match behind it has the background where the row shows it", async () => {
    const p = await pair((ed) => { search(ed, "d", "e", "f", "u", "n"); executeTlisp(ed, "(progn (viewport-left-set 4))"); });
    try {
      executeTlisp(p.plain, "(viewport-left-set 4)");
      expect(p.found.getModel().viewportLeft).toBe(4);
      const { with: rows, without: plain } = p.rows(30);
      // the cut falls inside every match: the cells left of it are not shown, the cells behind the marker are
      expect(plainText(rows[2]!).trimEnd()).toBe("«efun comment"); // `;; defun comment`: its match on columns 4 to 8; the d is left of the cut
      expectCells(rows[2]!, plain[2]!, 13, span(1, 4), "line 3 scrolled");
      expect(plainText(rows[3]!).trimEnd()).toBe("«un two ())"); // `(defun two ()`: its match on columns 2 to 6
      expectCells(rows[3]!, plain[3]!, 11, span(1, 2), "line 4 scrolled");
      // line 1: the match the cursor is on; the block one cell right of the marker (#382)
      expect(plainText(rows[0]!).trimEnd()).toBe("«un one ()");
      expectCells(rows[0]!, plain[0]!, 10, (c) => (c === 1 ? "cursor" : c === 2 ? "current" : "none"), "line 1 scrolled");
      expect(plainText(rows[1]!).trimEnd()).toBe('«wo words")'); // no match on that line
      expectCells(rows[1]!, plain[1]!, 11, all("none"), "line 2 scrolled");
    } finally { p.done(); }
  });

  test("S-5 two panes on one buffer: the focused pane has the backgrounds, the other pane has none", async () => {
    const selected = await open();
    try {
      search(selected.editor, "d", "e", "f", "u", "n");
      const state = stateOf(selected.editor);
      const buffer = state.currentBuffer!;
      const window = (id: string): Window => ({ id, buffer, cursorLine: state.cursorPosition.line, cursorColumn: state.cursorPosition.column, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
      const split: EditorState = { ...state, windows: [window("w-left"), window("w-right")], currentWindowIndex: 0 };
      const row = rowsOf(split, 60, 5)[2]!;
      const text = plainText(row);
      const left = text.indexOf(";; ");
      const right = text.lastIndexOf(";; ");
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeGreaterThan(left); // two panes
      const rowCells = cells(row);
      expect(rowCells.slice(left, left + LINES[2]!.length).map((c) => has(c, MATCH) ? "M" : ".").join("")).toBe("...MMMMM........"); // the focused pane
      expect(rowCells.slice(right, right + LINES[2]!.length).some((c) => has(c, MATCH) || has(c, CURRENT))).toBe(false); // the other pane
    } finally { selected.dispose(); }
  });

  test("S-5 the gutter of line numbers and the padding of a row never take a background", async () => {
    const selected = await open();
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    try {
      search(selected.editor, "d", "e", "f", "u", "n");
      const rows = rowsOf(selected.editor.getState(), 30); // the state as it is: the line numbers are a minor mode of the editor
      const plainRows = rowsOf(plain.editor.getState(), 30);
      expect(plainText(rows[2]!).trimEnd().startsWith(" 3 │")).toBe(true); // a gutter of four cells
      const GUTTER = 4;
      const at = GUTTER + 3; // the match of line 3
      for (let i = 0; i < 30; i++) {
        const got = cells(rows[2]!)[i]!.codes;
        const had = cells(plainRows[2]!)[i]!.codes;
        const expected = i >= at && i < at + 5 ? [...new Set([...had, MATCH])] : had;
        expect({ cell: i, codes: got }).toEqual({ cell: i, codes: expected });
      }
    } finally { selected.dispose(); plain.dispose(); }
  });
});

describe("SPEC-422 S-7: the wire", () => {
  test("S-7 the matches ride the wire — those of the rows the wire carries, and no other — and come back whole; a change of the matches alone asks the client for a frame", async () => {
    const fixture = await open();
    try {
      search(fixture.editor, "d", "e", "f", "u", "n");
      const wire = JSON.parse(JSON.stringify(editorStateToJson(stateOf(fixture.editor), 24, 80)));
      expect(wire.searchMatches).toEqual([range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)]);
      const back = jsonToEditorState(wire);
      expect(back.searchMatches).toEqual([range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)]);
      // the rows of the capture of the state that came back: the match has its background there too
      const row = captureFrame({ ...back, config: { ...back.config, ...NO_NUMBERS }, cursorPosition: { line: 5, column: 0 } }, 30, 8)[2]!; // the cursor away from the row that is read
      expect(cells(row)[3]!.codes.includes(MATCH)).toBe(true);
      // a match on every line of a buffer of a hundred lines: the wire carries those of its rows, not a hundred
      const long = await createEditorFixture({ initialContent: Array.from({ length: 100 }, (_, i) => `line ${i} word`).join("\n"), bufferName: "long.txt" });
      try {
        executeTlisp(long.editor, "(progn (cursor-move 50 0) (viewport-top-set 40) (search-incremental-start \"forward\") (search-incremental-update \"line\"))");
        expect(matchesOf(long.editor)?.length).toBe(100);
        const rows = 12;
        const onTheWire = JSON.parse(JSON.stringify(editorStateToJson(long.editor.getState(), rows, 80))).searchMatches as Range[];
        expect(onTheWire.length).toBe(rows);
        expect(onTheWire[0]).toEqual(range(40, 0, 4));
        expect(onTheWire[rows - 1]).toEqual(range(40 + rows - 1, 0, 4));
        // the client repaints on a change of the matches alone: the cursor and the mode are the same
        const a: EditorState = { ...stateOf(fixture.editor), searchMatches: [range(0, 1, 6)] };
        const b: EditorState = { ...a, searchMatches: [range(0, 1, 6), range(2, 3, 8)] };
        expect(shouldRepaint(repaintSnapshot(a, 1, 1), repaintSnapshot(b, 1, 1))).toBe(true);
        expect(shouldRepaint(repaintSnapshot(a, 1, 1), repaintSnapshot({ ...a }, 1, 1))).toBe(false);
      } finally { long.dispose(); }
    } finally { fixture.dispose(); }
  });

  test("S-7 the matches are cells of the buffer they were found in: shown on that buffer only, through the state of the editor", async () => {
    const fixture = await open();
    const other = await createEditorFixture({ initialContent: "defun xxxxx\ndefun again\n", bufferName: "second.txt" });
    try {
      // in one editor: a second buffer beside the first
      executeTlisp(fixture.editor, '(progn (buffer-create "second") (switch-to-buffer "second"))');
      executeTlisp(fixture.editor, '(buffer-insert "defun xxxxx\ndefun again\n")');
      executeTlisp(fixture.editor, '(switch-to-buffer "x.tlisp")');
      search(fixture.editor, "d", "e", "f", "u", "n");
      expect(stateOf(fixture.editor).searchMatches?.length).toBe(3);
      expect(rowsOf(stateOf(fixture.editor), 30)[2]).toContain(MATCH); // shown on its buffer
      // the editor shows the other buffer: its text has `defun` where no match was found; nothing is drawn
      executeTlisp(fixture.editor, '(switch-to-buffer "second")');
      const away = stateOf(fixture.editor);
      expect(away.currentBufferName).toBe("second");
      expect(away.searchMatches).toBeUndefined(); // the state does not hand them to another buffer
      const secondRows = rowsOf(away, 30);
      expect(plainText(secondRows[0]!).startsWith("defun xxxxx")).toBe(true);
      for (const row of secondRows.slice(0, 2)) expect(row.includes(MATCH) || row.includes(CURRENT)).toBe(false);
      // a model that shows no buffer owns nothing: the same function that builds the state, asked by hand
      const bare = modelToEditorState({ ...fixture.editor.getModel(), currentBuffer: undefined, searchMatchesBuffer: undefined });
      expect(bare.searchMatches).toBeUndefined();
      // back on the first buffer, they are shown again: the search still holds them
      executeTlisp(fixture.editor, '(switch-to-buffer "x.tlisp")');
      expect(stateOf(fixture.editor).searchMatches?.length).toBe(3);
      expect(rowsOf(stateOf(fixture.editor), 30)[2]).toContain(MATCH);
      void other;
    } finally { fixture.dispose(); other.dispose(); }
  });

  test("S-7 a buffer of another workspace that carries the same name is another buffer: its frame carries none of the matches, and the editor shown on another workspace carries none", async () => {
    const home = mkdtempSync(join(tmpdir(), "tmax-422-home-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const server = new TmaxServer(testSocketPath("search-422-workspaces"), true);
    try {
      await server.startEditor();
    } finally {
      process.env.HOME = oldHome;
    }
    const editor = (server as unknown as { editor: { getInterpreter(): { execute(code: string): unknown }; getModel: () => { searchMatches?: Range[] } } }).editor;
    const run = (code: string): void => {
      const r = editor.getInterpreter().execute(code);
      if (r && typeof r === "object" && "_tag" in r && r._tag === "Left") throw new Error(`${code}: ${JSON.stringify(r)}`);
    };
    const send = async (method: string, params?: unknown): Promise<Record<string, unknown>> => {
      const response = (await (server as unknown as { processRequest: (r: unknown) => Promise<unknown> }).processRequest({ jsonrpc: "2.0", id: 1, method, params })) as { result?: unknown; error?: { message: string } };
      if (response.error) throw new Error(response.error.message);
      return response.result as Record<string, unknown>;
    };
    const matchesOfFrame = async (frameId: string): Promise<unknown[] | undefined> => (await send("render-state", { frameId })).searchMatches as unknown[] | undefined;
    const search = (): void => { run("(cursor-move 0 0)"); run('(search-incremental-start "forward")'); run('(search-incremental-update "defun")'); };
    try {
      // the first workspace: a buffer `dup` with the file in it, and a frame on it
      run('(buffer-create "dup")');
      run('(switch-to-buffer "dup")');
      run(`(buffer-insert-at-position 0 0 ${JSON.stringify(FILE)})`);
      const frameId = server.createFrame("client-422", "tui");
      search();
      expect(await matchesOfFrame(frameId)).toHaveLength(3);
      // a second workspace is made and the editor is switched to it: the model still holds the three
      // ranges (cells of the buffer that was shown), and the state of the editor carries none
      await send("workspace-new", { name: "second" });
      await send("workspace-switch", { name: "second" });
      expect((await send("render-state")).searchMatches).toBeUndefined();
      expect(editor.getModel().searchMatches?.length).toBe(3);
      // in the second workspace: a buffer that carries the SAME NAME, with a text of its own
      run('(buffer-create "dup")');
      run('(switch-to-buffer "dup")');
      run('(buffer-insert-at-position 0 0 "defun xxxxx")');
      // back to the first workspace: its buffers are made anew at the switch, so the old ranges are cells of no buffer shown
      await send("workspace-switch", { name: "default" });
      expect((await send("render-state")).searchMatches).toBeUndefined();
      expect((await send("render-state")).currentBufferName).toBe("dup");
      search(); // a search on the buffer as it is now
      expect(((await send("render-state")).searchMatches as unknown[] | undefined)?.length).toBe(3);
      // a frame of the SECOND workspace, on ITS buffer `dup`: another buffer, the same name. It carries none of
      // the matches, and its capture colours no cell of its text.
      const frameOfSecond = (server as unknown as { createFrameForWorkspace: (clientId: string, clientType: string, workspaceId: string) => string }).createFrameForWorkspace("client-422-second", "tui", "second");
      const ofSecond = await send("render-state", { frameId: frameOfSecond });
      expect(ofSecond.currentBufferName).toBe("dup");
      expect(ofSecond.searchMatches).toBeUndefined();
      const linesOfSecond = (await send("capture", { frameId: frameOfSecond, width: 40, height: 6 })).lines as string[];
      expect(linesOfSecond.some((r) => plainText(r).includes("defun xxxxx"))).toBe(true); // the witness: the frame shows the other buffer's text
      expect(linesOfSecond.some((r) => cells(r).some((c) => has(c, MATCH) || has(c, CURRENT)))).toBe(false);
      // the frame of the first workspace still carries the matches: it shows the buffer of the editor as it is now
      expect(await matchesOfFrame(frameId)).toHaveLength(3);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("S-7 a frame of the daemon carries the matches of the editor while it shows the buffer they are cells of, and its capture draws them; a frame on another buffer carries none", async () => {
    const home = mkdtempSync(join(tmpdir(), "tmax-422-home-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const server = new TmaxServer(testSocketPath("search-422"), true);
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
    try {
      run('(buffer-create "other")');
      run('(switch-to-buffer "other")');
      run(`(buffer-insert-at-position 0 0 ${JSON.stringify(FILE)})`);
      run("(cursor-move 0 0)");
      const frameId = server.createFrame("client-422", "tui");
      expect((await send("render-state", { frameId })).searchMatches).toBeUndefined(); // no search
      // A command asked through the socket does not reach the fields of a frame (#418): the frame keeps its own
      // cursor. The letters of the pattern are bound to the primitive by hand (the editor routes no key to the
      // search today) and pressed in the frame: at each key the frame and the editor are synced, as at any key.
      for (const ch of "defun") run(`(key-bind "${ch}" ${JSON.stringify(`(search-incremental-update "${ch}")`)} "normal")`);
      run('(search-incremental-start "forward")');
      await send("keypress", { key: "d", frameId });
      expect((await send("render-state", { frameId })).searchMatches).toEqual([range(0, 1, 2), range(1, 10, 11), range(2, 3, 4), range(3, 1, 2)]);
      for (const ch of "efun") await send("keypress", { key: ch, frameId });
      const state = await send("render-state", { frameId });
      expect(state.searchMatches).toEqual([range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)]);
      expect(state.cursorPosition).toEqual({ line: 0, column: 1 }); // on the first cell of the first match
      // the capture of the frame draws them: the second background on the match the cursor is on, the first on the others
      const lines = (await send("capture", { frameId, width: 40, height: 8 })).lines as string[];
      const line3 = lines.find((r) => plainText(r).includes("defun comment"))!;
      const at = plainText(line3).indexOf("defun");
      expect(cells(line3).slice(at, at + 5).map((c) => has(c, MATCH) ? "M" : has(c, CURRENT) ? "U" : ".").join("")).toBe("MMMMM");
      const line1 = lines.find((r) => plainText(r).includes("(defun one"))!;
      const at1 = plainText(line1).indexOf("(defun one");
      expect(cells(line1).slice(at1, at1 + 6).map((c) => has(c, CURSOR_BG) ? "C" : has(c, CURRENT) ? "U" : has(c, MATCH) ? "M" : ".").join("")).toBe(".CUUUU");
      const line4 = lines.find((r) => plainText(r).includes("(defun two"))!;
      const at4 = plainText(line4).indexOf("(defun two");
      expect(cells(line4).slice(at4 + 1, at4 + 6).every((c) => has(c, MATCH) && !has(c, CURRENT))).toBe(true);
      // A second frame is left on ANOTHER buffer: it carries none of these matches, and its capture
      // colours none of its cells (the ranges are cells of the first buffer).
      run('(buffer-create "second")');
      run('(switch-to-buffer "second")');
      run('(buffer-insert-at-position 0 0 "defun xxxxx")');
      run('(switch-to-buffer "other")');
      // a frame opens with the state of the editor: open it while the editor shows the other buffer
      const otherFrameId = (() => { run('(switch-to-buffer "second")'); const id = server.createFrame("client-422-other", "tui"); run('(switch-to-buffer "other")'); return id; })();
      const ofOther = await send("render-state", { frameId: otherFrameId });
      expect(ofOther.currentBufferName).toBe("second");
      expect(ofOther.searchMatches).toBeUndefined();
      const otherLines = (await send("capture", { frameId: otherFrameId, width: 40, height: 6 })).lines as string[];
      expect(otherLines.some((r) => cells(r).some((c) => has(c, MATCH) || has(c, CURRENT)))).toBe(false);
      // (the first frame still shows the buffer the matches are cells of: it carries them)
      expect(((await send("render-state", { frameId })).searchMatches as unknown[] | undefined)?.length).toBe(3);
      // the search ends: the frame carries none
      run("(search-incremental-finish)");
      expect((await send("render-state", { frameId })).searchMatches).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

/** One frame of the client's output as a terminal shows it: every cell with the codes in force on it. */
function screenCells(rawFrame: string): Cell[][] {
  const rows: Cell[][] = [];
  let row = 0;
  let col = 0;
  let open: string[] = [];
  for (const token of rawFrame.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[[0-9;]*m|\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]+/g)) {
    if (token[1] !== undefined) {
      row = Number(token[1]) - 1;
      col = Number(token[2]) - 1;
    } else if (token[0]!.startsWith("\x1b")) {
      if (token[0]!.endsWith("m")) {
        const params = token[0]!.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
        for (let i = 0; i < params.length; i++) {
          const p = params[i]!;
          if (p === "0") open = [];
          else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
          else open.push(`\x1b[${p}m`);
        }
      } else if (token[0] === "\x1b[K") {
        const cellsRow = (rows[row] ??= []);
        cellsRow.length = Math.min(cellsRow.length, col);
      }
    } else {
      const cellsRow = (rows[row] ??= []);
      for (const ch of token[0]!) cellsRow[col++] = { text: ch, codes: [...open] };
    }
  }
  return rows;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Poll PREDICATE until it holds; throws past the deadline. */
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

describe("#422 S-1: the real path — the terminal client in a pseudo-terminal of 80 by 24, the search run through the daemon", () => {
  const COLS = 80;
  const ROWS = 24;
  const CLEAR_SCREEN = "\x1b[2J\x1b[H";
  const MODE_LINE = /--(?:[A-Z]+|M-X)--/;
  const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
  const REPO = join(TUI, "../../..");
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let vault: string;
  let previousCwd: string;
  let tuiHandle: PTYHandle | undefined;
  let raw: string;
  let ended: boolean;

  type Frame = { text: string; cells: Cell[][] };
  const currentFrame = (since: number = 0): Frame => {
    const cellsOfScreen = screenCells(raw.slice(since).split(CLEAR_SCREEN).at(-1) ?? "");
    return { text: cellsOfScreen.map((r) => r.map((c) => c.text).join("")).join("\n"), cells: cellsOfScreen };
  };
  const waitForFrame = async (predicate: (frame: Frame) => boolean, what: string, since: number): Promise<Frame> => {
    let seen: Frame | undefined;
    await waitFor(() => {
      const frame = currentFrame(since);
      if (!MODE_LINE.test(frame.text) || !predicate(frame)) return false;
      seen = frame;
      return true;
    }, what, 15_000);
    return seen!;
  };
  /** The cells of the row of the screen that shows TEXT, from its first cell to its last. */
  const cellsOfText = (frame: Frame, text: string): Cell[] => {
    const row = frame.cells.find((r) => r.some((_, i) => r.slice(i, i + text.length).map((x) => x.text).join("") === text));
    if (!row) throw new Error(`no row of the screen shows ${JSON.stringify(text)}:\n${frame.text}`);
    const at = row.findIndex((_, i) => row.slice(i, i + text.length).map((x) => x.text).join("") === text);
    return row.slice(at, at + text.length);
  };
  /** A line of the screen, a cell a mark: C the block cursor, U the match the cursor is on, M a match, . nothing. */
  const pattern = (line: Cell[]): string => line.map((c) => (has(c, CURSOR_BG) ? "C" : has(c, CURRENT) ? "U" : has(c, MATCH) ? "M" : ".")).join("");
  const noBackground = (f: Frame): boolean => [LINES[0]!, LINES[1]!, LINES[2]!, LINES[3]!].every((line) => !/M|U/.test(pattern(cellsOfText(f, line))));

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i422-home-"));
    vault = mkdtempSync(join(tmpdir(), "i422-vault-"));
    previousCwd = process.cwd();
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    process.chdir(vault);
    server = new TmaxServer(testSocketPath("search-422-real"), true);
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
    process.chdir(previousCwd);
    rmSync(isoHome, { recursive: true, force: true });
    rmSync(vault, { recursive: true, force: true });
  });

  test("THE PROOF: while a search runs, every match on the screen has a background and the match the cursor is on a second; when the search ends, none has", async () => {
    const observer = new RemoteEditor(sockPath);
    await observer.start();
    const evalIn = async (code: string): Promise<string> => {
      const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
      return String(await inner.sendRequest("eval", { code }));
    };
    const editor = (server as unknown as { editor: { getState: () => EditorState } }).editor;
    const matchesHeld = (): Range[] | undefined => editor.getState().searchMatches;
    /** The screen and the state of the editor at a failure of a wait (written to the log of the run). */
    const screenAtFailure = (what: string, since: number): void => {
      const now = currentFrame(since);
      console.log(`THE SCREEN AT THE FAILURE (${what}); the editor holds ${JSON.stringify(matchesHeld())} and its cursor is ${JSON.stringify(editor.getState().cursorPosition)}:\n` +
        now.text.split("\n").map((r) => r.trimEnd()).filter((r) => r).slice(0, 7).join("\n") + "\nMARKS " +
        [LINES[0]!, LINES[1]!, LINES[2]!, LINES[3]!].map((l) => pattern(cellsOfText(now, l))).join(" | "));
    };
    await evalIn(`(progn (buffer-create "a.tlisp") (switch-to-buffer "a.tlisp") (buffer-insert-at-position 0 0 ${JSON.stringify(FILE)}) (cursor-move 0 0) nil)`);

    tuiHandle = spawnPty({
      command: "/bin/sh",
      // The PTY helper reports exit code 0 for every child (#351), so a shell runs the client
      // (the construction of test/unit/view-of-next-buffer-420.test.ts).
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
    let since = raw.length;
    await waitForFrame((frame) => frame.text.includes("defun comment"), "the buffer on the screen", since);
    let frame = currentFrame(since);
    expect(noBackground(frame)).toBe(true); // no search: no background

    // `/`: the key of the search. It starts the search (the status line says so); the editor holds no match yet.
    since = raw.length;
    tuiHandle.write("/");
    frame = await waitForFrame((f) => f.text.includes("I-search: "), "the search started by /", since);
    expect(matchesHeld()).toEqual([]);
    expect(noBackground(frame)).toBe(true);

    // The editor routes no typed letter to the search today (the spec, section 2): for the proof each letter of the
    // pattern is bound to the primitive by hand, through the socket. The letters are then real keys of the real
    // client: at each one the frame and the editor are synced, as at any key.
    for (const ch of "defun") await evalIn(`(key-bind "${ch}" ${(JSON.stringify(`(search-incremental-update "${ch}")`))} "normal")`);

    // a letter at a time, as the pattern is typed
    // the pattern and the marks of line 3 (`;; defun comment`, 16 cells) after each letter
    const steps: [string, string][] = [["d", "...M............"], ["de", "...MM..........."], ["def", "...MMM.........."], ["defu", "...MMMM........."], ["defun", "...MMMMM........"]];
    for (const [i, [prefix, marks3]] of steps.entries()) {
      since = raw.length;
      tuiHandle.write(prefix.at(-1)!);
      try {
        frame = await waitForFrame((f) => f.text.includes(`I-search: ${prefix}`) && pattern(cellsOfText(f, LINES[2]!)) === marks3, `the matches of ${prefix} on the screen`, since);
      } catch (error) {
        screenAtFailure(`after the letter ${prefix}`, since);
        throw error;
      }
      if (i === 0) { // one letter: the d of each of the four lines
        expect(pattern(cellsOfText(frame, LINES[1]!))).toBe("..........M..."); // the d of the string
        expect(pattern(cellsOfText(frame, LINES[0]!))).toBe(".C..........."); // the block on the d of line 1
        expect(pattern(cellsOfText(frame, LINES[3]!))).toBe(".M............"); // the d of line 4
      }
    }
    // the whole pattern: three matches; the match the cursor is on (line 1) has the second background on its four other cells
    expect(matchesHeld()).toEqual([range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)]);
    expect(pattern(cellsOfText(frame, LINES[0]!))).toBe(".CUUUU......."); // C: the block; U: the match the cursor is on
    expect(pattern(cellsOfText(frame, LINES[3]!))).toBe(".MMMMM........"); // five cells of line 4
    expect(pattern(cellsOfText(frame, LINES[1]!))).toBe(".".repeat(14)); // its d is no more a match
    expect(pattern(cellsOfText(frame, LINES[4]!))).toBe(".");
    expect(pattern(cellsOfText(frame, LINES[5]!))).toBe(".");

    // The search ends with Enter, the key of the issue: bound by hand to the primitive that ends the search
    // (M-x does not know `isearch-exit`, measured). A real key of the real client.
    await evalIn(`(key-bind "Enter" ${JSON.stringify("(search-incremental-finish)")} "normal")`);
    since = raw.length;
    tuiHandle.write("\r");
    try {
      frame = await waitForFrame((f) => f.text.includes("Found: defun") && noBackground(f), "the end of the search on the screen", since);
    } catch (error) {
      screenAtFailure("after Enter", since);
      throw error;
    }
    expect(matchesHeld()).toEqual([]);
    expect(pattern(cellsOfText(frame, LINES[0]!))).toBe(".C..........."); // the cursor stays on the first cell of the last match
    expect(pattern(cellsOfText(frame, LINES[3]!))).toBe(".".repeat(14));
  }, 120_000);
});
