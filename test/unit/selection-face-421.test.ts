/**
 * @file selection-face-421.test.ts
 * @description #421 / SPEC-421: the selected region has a background of its own, under the tokens
 * of the language; the cursor block stays visible on it.
 *
 * Four levels, each with its own proof:
 * 1. THE REAL PATH (V-1): the terminal client in a pseudo-terminal of 80 by 24, on a daemon of
 *    this process: the keys of the issue, written to the terminal; the codes of the screen.
 * 2. THE THREE MODES IN AN EDITOR (V-2 to V-5): the keys in an editor; the rows of the capture
 *    and of the terminal client, cell by cell, next to the same cell with no selection.
 * 3. THE WAYS A ROW IS DRAWN (V-6): a wrapped line, a cut row, a scrolled row, two panes.
 * 4. THE WIRE (V-7): the state of the editor, the state of a frame, the round trip, the repaint.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditorState, Window } from "../../src/core/contracts/editor.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { editorStateToJson, jsonToEditorState } from "../../src/server/serialize.ts";
import { repaintSnapshot, shouldRepaint } from "../../src/client/repaint-decision.ts";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
// A namespace import: on a main without the export the one test that needs it fails, not the file.
import * as tui from "../../src/client/tui-client.ts";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";

/** The selection as the state of a frame carries it. */
type Selection = { mode: "char" | "line" | "block"; start: { line: number; column: number }; end: { line: number; column: number } };
type WithSelection = EditorState & { visualSelection?: Selection };

/** The background of the selection on the wire of the terminal: `#264F78`, the dark blue of #432 (it was `#3e4451`). */
const SEL = "\x1b[48;2;38;79;120m";
/** The background and the foreground of the block cursor (`CURSOR_FACE`: black on white). */
const CURSOR_BG = "\x1b[48;5;231m";
const CURSOR_FG = "\x1b[38;5;16m";
const BOLD = "\x1b[1m";

/** A T-Lisp file of five lines: a keyword, a string, a comment, a line of one cell, and a last
 *  line for the cursor of the editor that has no selection (no test reads that row). */
const LINES = ['(defun one ()', '  "two words")', ";; three comment", "x", "z"];
/** The line of the cursor of the editor without a selection. */
const PLAIN_CURSOR_LINE = 4;
const FILE = LINES.join("\n");
const CTRL_V = "\x16";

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
      else if (p === "22") open = open.filter((c) => c !== "\x1b[22m" && !c.startsWith("\x1b[1m") && !c.startsWith("\x1b[2m"));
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

/** What a cell of a selected row has: the selection under what it had (`selection`); the cursor
 *  on a selected cell (`cursor`); the cursor on a cell the selection does not reach, one past the
 *  end of a line (`cursor-bare`: the padding, or the last unit of a full row); nothing (`none`). */
type Kind = "selection" | "cursor" | "cursor-bare" | "none";
/** How a row reached the test. The capture cuts every row to the width of the frame with
 *  `Bun.sliceAnsi`, and on the FIRST cell of a row that cut may drop or keep any of the codes
 *  that were in force before the block cursor (measured: `GRADE/421/probe-2.log` and the probe
 *  of the cursor on a dim comment; the block keeps its own two codes). The terminal client cuts
 *  nothing: on its rows the codes in force under the block are read whole. */
type Renderer = "capture" | "client";

/** The first COUNT cells of ROW next to the same cells of PLAIN (the same row, with no selection
 *  and no cursor on it). A cell of the selection has the codes it had and the background. The
 *  cell of the cursor has the codes that were in force on it and, after them, the codes of the
 *  block cursor (`renderWithBlockCursorAnsi` opens the block over the style of the row) — whole
 *  on a row of the terminal client; on a row of the capture only the two codes of the block are
 *  asked for. Any other cell has what it had. */
function expectCells(row: string, plain: string, count: number, kindOf: (cell: number) => Kind, what: string, renderer: Renderer = "capture"): void {
  const withSelection = cells(row);
  const without = cells(plain);
  expect(plainText(row)).toBe(plainText(plain)); // the same row: the selection draws no text
  for (let i = 0; i < count; i++) {
    const kind = kindOf(i);
    const had = without[i]?.codes ?? [];
    const over = kind === "selection" || kind === "cursor" ? [...new Set([...had, SEL])] : had;
    const isCursor = kind === "cursor" || kind === "cursor-bare";
    const codes = isCursor ? [...over, CURSOR_FG, CURSOR_BG] : over;
    const got = withSelection[i]?.codes ?? ["NO CELL"];
    if (isCursor && renderer === "capture") {
      expect({ what, cell: i, block: got.slice(-2) }).toEqual({ what, cell: i, block: [CURSOR_FG, CURSOR_BG] });
    } else {
      expect({ what, cell: i, kind, had, codes: got }).toEqual({ what, cell: i, kind, had, codes });
    }
  }
}
const all = (kind: Kind) => (): Kind => kind;
const upto = (n: number) => (cell: number): Kind => (cell < n ? "selection" : "none");
/** The cells of a range, the cursor on one of them. */
const range = (from: number, to: number, cursor = -1) => (cell: number): Kind => (cell === cursor ? "cursor" : cell >= from && cell <= to ? "selection" : "none");

type Look = { wrap?: boolean; numbers?: boolean };
const NO_NUMBERS = { showLineNumbers: false, relativeLineNumbers: false };
/** The state of the editor as a frame carries it, without wrap; line numbers off unless asked. */
const stateOf = (editor: Editor, look: Look = {}): WithSelection => {
  const s = editor.getState();
  // the line numbers are a minor mode of the editor (`line-numbers`): the modes are rebuilt
  const modes = (s.activeMinorModes ?? []).filter((m) => !["visual-line", "auto-fill", "line-numbers", "relative-line-numbers"].includes(m));
  return {
    ...s,
    activeMinorModes: look.wrap ? [...modes, "visual-line"] : modes,
    config: look.numbers ? s.config : { ...s.config, ...NO_NUMBERS },
  };
};
const rowsOf = (state: EditorState, width: number, height = 8): string[] => captureFrame(state, width, height);

/** An editor on FILE, in normal mode, the cursor on line COLUMN of the line LINE (zero-based). */
const open = async (line = 0, column = 0): Promise<EditorFixture> => {
  const fixture = await createEditorFixture({ initialContent: FILE, bufferName: "x.tlisp" });
  executeTlisp(fixture.editor, '(set-buffer-filename "x.tlisp")');
  executeTlisp(fixture.editor, `(cursor-move ${line} ${column})`);
  return fixture;
};
const press = async (editor: Editor, ...keys: string[]): Promise<void> => {
  for (const key of keys) await editor.handleKey(key);
};
/** The selection the editor holds, as its state carries it. */
const selectionOf = (editor: Editor): Selection | undefined => (editor.getState() as WithSelection).visualSelection;
/** The width of the content of a frame: the gutter of line numbers takes four cells. */
const CW = 20;
const WIDTH = CW;
const HEIGHT = 8;

/** A pair of editors on FILE: `selected` after KEYS, and `plain` in normal mode with its cursor
 *  on the last line (a row no test reads for its own sake): the rows without a selection. */
async function pair(keys: (editor: Editor) => Promise<void>, start: [number, number] = [0, 0], look: Look = {}, height = HEIGHT) {
  const selected = await open(...start);
  const plain = await open(PLAIN_CURSOR_LINE, 0);
  await keys(selected.editor);
  return {
    selected: selected.editor,
    plain: plain.editor,
    /** The rows of both, by the capture. (Under wrap, a height that keeps every line on the screen from the first: the top of the plain editor must not advance.) */
    rows: (width = WIDTH): { with: string[]; without: string[] } => ({ with: rowsOf(stateOf(selected.editor, look), width, height), without: rowsOf(stateOf(plain.editor, look), width, height) }),
      done: (): void => { selected.dispose(); plain.dispose(); },
  };
}

describe("SPEC-421 V-2: the three modes in an editor — the cells that have the background, and no other", () => {
  test("V-2 line mode (V, j): every cell of the two lines has the background, the cursor cell the cursor alone, the line below nothing", async () => {
    const p = await pair((ed) => press(ed, "V", "j"));
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 1, column: 0 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, all("selection"), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, (c) => (c === 0 ? "cursor" : "selection"), "line 2");
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, all("none"), "line 3");
      expectCells(rows[3]!, plain[3]!, LINES[3]!.length, all("none"), "line 4");
      for (const row of rows.slice(2)) expect(row.includes(SEL)).toBe(false); // the lines below, the filler rows and the status line
    } finally { p.done(); }
  });

  test("V-2 character mode forward (v, l, l): the cells from the start to the cursor, the cursor cell included as the cursor", async () => {
    const p = await pair((ed) => press(ed, "v", "l", "l"));
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "char", start: { line: 0, column: 0 }, end: { line: 0, column: 2 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, range(0, 2, 2), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, all("none"), "line 2");
    } finally { p.done(); }
  });

  test("V-2 character mode backwards (the cursor left of the start): the cells between, the cursor cell included", async () => {
    const p = await pair((ed) => press(ed, "v", "h", "h"), [0, 5]);
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "char", start: { line: 0, column: 5 }, end: { line: 0, column: 3 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, range(3, 5, 3), "line 1");
    } finally { p.done(); }
  });

  test("V-2 character mode over two lines (v at column 5, j, l): to the end of the first line, and from its first cell to the cursor on the next", async () => {
    const p = await pair((ed) => press(ed, "v", "j", "l"), [0, 4]);
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "char", start: { line: 0, column: 4 }, end: { line: 1, column: 5 } }); // j keeps the column, l moves it by one
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, range(4, LINES[0]!.length), "line 1"); // from the column of the anchor to the end of the line
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, range(0, 5, 5), "line 2"); // from the first cell to the cursor
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, all("none"), "line 3");
    } finally { p.done(); }
  });

  test("V-2 character mode over three lines (v at column 5, j, j, l): the first line from the anchor, the line between whole, the last to the cursor", async () => {
    const p = await pair((ed) => press(ed, "v", "j", "j", "l"), [0, 4]);
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "char", start: { line: 0, column: 4 }, end: { line: 2, column: 5 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, range(4, LINES[0]!.length), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, all("selection"), "line 2"); // every cell, the first and the last
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, range(0, 5, 5), "line 3");
      expectCells(rows[3]!, plain[3]!, LINES[3]!.length, all("none"), "line 4");
    } finally { p.done(); }
  });

  test("V-2 the cursor one past the end of a line of one cell (v, l on that line): the cell has the background, the block sits on the padding after it", async () => {
    const p = await pair((ed) => press(ed, "v", "l"), [3, 0]);
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "char", start: { line: 3, column: 0 }, end: { line: 3, column: 1 } });
      const { with: rows, without: plain } = p.rows();
      // the cursor is past the end of the text: the block goes on the last unit of the row, a blank of the padding (#379 rule 3)
      expectCells(rows[3]!, plain[3]!, CW, (c) => (c === 0 ? "selection" : c === 1 ? "cursor-bare" : "none"), "line 4");
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, all("none"), "line 1");
    } finally { p.done(); }
  });

  test("V-2 block mode (C-v at column 4, j, l, l): the same three cells on both lines, the cursor cell included", async () => {
    const p = await pair((ed) => press(ed, CTRL_V, "j", "l", "l"), [0, 3]);
    try {
      expect(selectionOf(p.selected)).toEqual({ mode: "block", start: { line: 0, column: 3 }, end: { line: 1, column: 5 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[0]!, plain[0]!, LINES[0]!.length, (c) => (c >= 3 && c <= 5 ? "selection" : "none"), "line 1");
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, range(3, 5, 5), "line 2");
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, all("none"), "line 3");
    } finally { p.done(); }
  });

  test("V-2 block mode over a line shorter than the block (C-v at line 3 column 13, j, l): the block is columns 2 through 13 on both lines, and a line with no cell in them shows no background", async () => {
    const p = await pair((ed) => press(ed, CTRL_V, "j", "l"), [2, 12]);
    try {
      // on the line of one cell the cursor goes one past its end (column 2): the block runs from column 2 to column 13,
      // and the only cell of that line (column 1) is outside it
      expect(selectionOf(p.selected)).toEqual({ mode: "block", start: { line: 2, column: 12 }, end: { line: 3, column: 1 } });
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[2]!, plain[2]!, LINES[2]!.length, range(1, 12), "line 3");
      expectCells(rows[3]!, plain[3]!, CW, (c) => (c === 1 ? "cursor-bare" : "none"), "line 4");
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
/** The row of the buffer a write of the client holds: what follows its `ESC[row;1H`. */
const rowOf = (write: string): string => write.slice(write.indexOf("H") + 1);
/** The state of the editor after KEYS, by the capture and by the terminal client. */
async function bothRenderers(keys: (editor: Editor) => Promise<void>, start: [number, number], look: Look = {}): Promise<{ state: WithSelection; capture: string[]; client: string[] }> {
  const selected = await open(...start);
  await keys(selected.editor);
  const state = stateOf(selected.editor, look);
  // the rows of the buffer by the client: every write that holds a row of the buffer, in order
  const client = clientWrites(state, 40, HEIGHT).filter((w) => /^\x1b\[\d+;1H/.test(w)).map(rowOf);
  selected.dispose();
  return { state, capture: rowsOf(state, 40, HEIGHT), client };
}

describe("SPEC-421 V-3: a token keeps its colour and takes the background — both renderers", () => {
  test("V-3 line mode: the keyword is bold and coloured over the background, the string coloured over it, in the capture and in the terminal client", async () => {
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    const { state, capture, client } = await bothRenderers((ed) => press(ed, "V", "j"), [0, 0]);
    try {
      const plainRows = rowsOf(stateOf(plain.editor), 40, HEIGHT);
      // the witness of the tokens: without a selection the first cell of each line has a colour
      expect(cells(plainRows[0]!)[2]!.codes).toContain(BOLD);
      expect(cells(plainRows[0]!)[2]!.codes.some((c) => c.startsWith("\x1b[38;"))).toBe(true);
      expect(cells(plainRows[1]!)[3]!.codes.some((c) => c.startsWith("\x1b[38;"))).toBe(true);
      // the capture
      expectCells(capture[0]!, plainRows[0]!, LINES[0]!.length, all("selection"), "capture, line 1");
      expectCells(capture[1]!, plainRows[1]!, LINES[1]!.length, (c) => (c === 0 ? "cursor" : "selection"), "capture, line 2");
      // the terminal client
      const plainClient = clientWrites(stateOf(plain.editor), 40, HEIGHT).filter((w) => /^\x1b\[\d+;1H/.test(w)).map(rowOf);
      expectCells(client[0]!, plainClient[0]!, LINES[0]!.length, all("selection"), "client, line 1", "client");
      expectCells(client[1]!, plainClient[1]!, LINES[1]!.length, range(0, LINES[1]!.length, 0), "client, line 2", "client"); // the cursor on the first cell: its background is in force under the block
      expect(state.visualSelection?.mode).toBe("line");
    } finally { plain.dispose(); }
  });

  test("V-3 the page of a capture draws the background under the string, in the colour of the string", async () => {
    const { state } = await bothRenderers((ed) => press(ed, "V", "j"), [0, 0]);
    const html = ansiLinesToHtmlDocument(captureFrame(state, 40, 4), undefined);
    const row = html.split("\n").find((l) => l.includes("two words"))!;
    expect(row).toBeDefined();
    const style = row.match(/<span style="([^"]*)">"two words"/)?.[1];
    // the page writes one style for the run: the colour the string has with no selection, and the background of the selection
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    try {
      // eight rows: the cursor of that editor is on the last line, and the view follows it
      const plainRow = ansiLinesToHtmlDocument(captureFrame(stateOf(plain.editor), 40, 8), undefined).split("\n").find((l) => l.includes("two words"))!;
      const plainStyle = plainRow.match(/<span style="([^"]*)">"two words"/)?.[1];
      expect(plainStyle).toMatch(/^color:rgb\(\d+,\d+,\d+\)$/); // the witness: the string has a colour of its own
      expect(style).toBe(`${plainStyle};background:rgb(38,79,120)`); // the dark blue of #432
    } finally { plain.dispose(); }
  });
});

describe("SPEC-421 V-4: the cursor block stays visible on the selection", () => {
  test("V-4 the cursor inside a selected string (v at column 6, l): the cursor cell has the codes of the string, the background, and the cursor after them; the cells on each side keep the colour of the string", async () => {
    const p = await pair((ed) => press(ed, "v", "l"), [1, 5]);
    try {
      const { with: rows, without: plain } = p.rows();
      expectCells(rows[1]!, plain[1]!, LINES[1]!.length, range(5, 6, 6), "line 2");
      // the same cells on the row of the terminal client, the codes under the block whole
      const state = stateOf(p.selected);
      const clientRow = rowOf(clientWrites(state, 40, HEIGHT).find((w) => plainText(w).includes("two words"))!);
      const plainClientRow = rowOf(clientWrites(stateOf(p.plain!), 40, HEIGHT).find((w) => plainText(w).includes("two words"))!);
      expectCells(clientRow, plainClientRow, LINES[1]!.length, range(5, 6, 6), "line 2, the client", "client");
      // the witness of the string: the cells read have a colour
      expect(cells(plain[1]!)[5]!.codes.some((c) => c.startsWith("\x1b[38;"))).toBe(true);
      expect(cells(plain[1]!)[7]!.codes.some((c) => c.startsWith("\x1b[38;"))).toBe(true);
    } finally { p.done(); }
  });

  test("V-4 the cursor on a wide character inside the selection: the block paints the whole unit", async () => {
    const text = "ab 界x cd";
    const fixture = await createEditorFixture({ initialContent: text });
    try {
      await press(fixture.editor, "v", "l", "l", "l"); // the cursor on 界, which takes columns 4 and 5 of the row
      const state = stateOf(fixture.editor);
      const row = rowsOf(state, 20)[0]!;
      expect(plainText(row).trimEnd()).toBe(text);
      const rowCells = cells(row);
      expect(rowCells.slice(0, 3).map((c) => c.text + (c.codes.includes(SEL) ? "+" : ""))).toEqual(["a+", "b+", " +"]); // a, b and the space before the unit
      expect(rowCells.slice(3, 5).map((c) => c.text)).toEqual(["界", "x"]); // one unit: `界` is one cell of the row that takes two cells of the terminal
      expect(rowCells[3]!.codes).toEqual([SEL, CURSOR_FG, CURSOR_BG]); // selected, then painted by the cursor, whole
      expect(rowCells.slice(4).some((c) => c.codes.includes(SEL))).toBe(false); // x and what follows
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-421 V-5: the selection is gone with the mode", () => {
  for (const [key, said] of [["\x1b", "Escape"], ["y", "the yank of the selection"]] as const) {
    test(`V-5 after ${said}: no row has the background, and the state of the editor carries no selection`, async () => {
      const p = await pair(async (ed) => {
        await press(ed, "V", "j");
        expect(rowsOf(stateOf(ed), WIDTH)[0]).toContain(SEL); // the witness: the rows have the background before the key
        await press(ed, key);
      });
      try {
        expect(p.selected.getState().mode).toBe("normal");
        expect(selectionOf(p.selected)).toBeUndefined();
        const { with: rows } = p.rows();
        expect(rows.length).toBeGreaterThanOrEqual(4);
        for (const row of rows.slice(0, 4)) {
          expect(plainText(row).trimEnd().length).toBeGreaterThan(0); // a row of the buffer, not a filler row
          expect(row.includes(SEL)).toBe(false);
        }
      } finally { p.done(); }
    });
  }

  test("V-5 the state of the editor carries the selection in the visual mode only", async () => {
    const fixture = await open();
    try {
      expect(selectionOf(fixture.editor)).toBeUndefined(); // normal mode
      await press(fixture.editor, "V");
      expect(selectionOf(fixture.editor)).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 0, column: 0 } });
      await press(fixture.editor, "j");
      expect(selectionOf(fixture.editor)).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 1, column: 0 } });
      await press(fixture.editor, "\x1b");
      expect(fixture.editor.getState().mode).toBe("normal");
      expect(selectionOf(fixture.editor)).toBeUndefined();
    } finally { fixture.dispose(); }
  });

  test("V-5 the editor leaves the visual mode by a path that does not clear its selection: the state carries none and no row has the background", async () => {
    const fixture = await open();
    try {
      await press(fixture.editor, "V", "j");
      expect(rowsOf(stateOf(fixture.editor), WIDTH)[0]).toContain(SEL); // the witness: the background before
      // the update every command sends to change the mode, sent with no command around it
      fixture.editor.applyUpdate({ type: "SetMode", mode: "normal" });
      expect(fixture.editor.getState().mode).toBe("normal");
      expect(fixture.editor.getSelection()).toEqual({ start: { line: 0, column: 0 }, end: { line: 1, column: 0 }, mode: "line" }); // the editor still holds it
      expect(selectionOf(fixture.editor)).toBeUndefined(); // the state does not carry it
      for (const row of rowsOf(stateOf(fixture.editor), WIDTH).slice(0, 4)) expect(row.includes(SEL)).toBe(false);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-421 V-6: the ways a row is drawn", () => {
  test("V-6 a wrapped line: line mode colours the cells of each of its rows", async () => {
    const p = await pair((ed) => press(ed, "V"), [0, 0], { wrap: true }, 14);
    try {
      const { with: rows, without: plain } = p.rows(9); // `(defun ` (7 cells, to its last space), then `one ()` on its next row
      expect(plainText(rows[0]!).trimEnd()).toBe("(defun");
      expect(plainText(rows[1]!).trimEnd()).toBe("one ()");
      expectCells(rows[0]!, plain[0]!, 9, range(0, 6, 0), "wrapped row 1"); // the cursor stays on column 0
      expectCells(rows[1]!, plain[1]!, 6, all("selection"), "wrapped row 2");
    } finally { p.done(); }
  });

  test("V-6 a wrapped line: character mode (v at column 7, l) colours the last cell of the text of a row and the cursor sits on the first cell of the next", async () => {
    const p = await pair((ed) => press(ed, "v", "l"), [0, 6], { wrap: true }, 14);
    try {
      const { with: rows, without: plain } = p.rows(9);
      expect(plainText(rows[0]!).trimEnd()).toBe("(defun");
      expect(plainText(rows[1]!).trimEnd()).toBe("one ()");
      expectCells(rows[0]!, plain[0]!, 9, range(6, 6), "wrapped row 1"); // the space at the end of the text of the first wrapped row; the two cells after it are padding
      expectCells(rows[1]!, plain[1]!, 6, range(-1, -1, 0), "wrapped row 2"); // the `o` at the start of the next wrapped row is the cursor's cell
    } finally { p.done(); }
  });

  test("V-6 a cut row: the background covers what the row shows, the three dots included, and no cell of the padding", async () => {
    const width = 10; // `;; thre...` on the third line
    const selected = await open(0, 0);
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    try {
      await press(selected.editor, "V", "j", "j"); // the cursor on line 3, its first cell
      const rows = rowsOf(stateOf(selected.editor), width);
      const plainRows = rowsOf(stateOf(plain.editor), width);
      expect(plainText(rows[2]!).trimEnd()).toBe(";; thre...");
      expectCells(rows[2]!, plainRows[2]!, 7, range(0, 6, 0), "the shown cells");
      expectCells(rows[2]!, plainRows[2]!, width, (c) => (c === 0 ? "cursor" : "selection"), "the shown cells and the three dots");
      expect(cells(rows[2]!).slice(width).some((c) => c.codes.includes(SEL))).toBe(false); // the padding
    } finally { selected.dispose(); plain.dispose(); }
  });

  test("V-6 a scrolled row: the marker has nothing; the cells behind it have the background", async () => {
    const selected = await open(0, 0);
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    try {
      await press(selected.editor, "V", "j"); // the cursor on line 2: lines 1 and 3 are read
      executeTlisp(selected.editor, "(progn (viewport-left-set 4))");
      executeTlisp(plain.editor, "(viewport-left-set 4)");
      expect(selected.editor.getModel().viewportLeft).toBe(4);
      const rows = rowsOf(stateOf(selected.editor), 30);
      const plainRows = rowsOf(stateOf(plain.editor), 30);
      expect(plainText(rows[0]!).trimEnd()).toBe("«un one ()");
      // line 1 (no cursor on it), and line 2, the line of the cursor: the block sits on the first shown cell,
      // one cell right of the marker (#382); the cut falls inside the string (`  "t` is left of it)
      expect(plainText(rows[1]!).trimEnd()).toBe("«wo words\")");
      for (const [i, what, kinds] of [[0, "line 1 scrolled", range(1, 9)], [1, "line 2 scrolled", range(1, 10, 1)]] as const) {
        expectCells(rows[i]!, plainRows[i]!, 13, kinds, what);
      }
      // the line below the selection (line 3), scrolled too: nothing
      expect(plainText(rows[2]!).trimEnd()).toBe("«hree comment");
      expectCells(rows[2]!, plainRows[2]!, 13, all("none"), "line 3 scrolled");
      // line 4 (`x`) is shorter than the scroll: the marker and padding, nothing else
      expectCells(rows[3]!, plainRows[3]!, 13, all("none"), "line 4 scrolled");
    } finally { selected.dispose(); plain.dispose(); }
  });

  test("V-6 two panes on one buffer: the focused pane has the background, the other pane has none", async () => {
    const selected = await open(0, 0);
    try {
      await press(selected.editor, "V", "j");
      const state = stateOf(selected.editor);
      const buffer = state.currentBuffer!;
      const window = (id: string): Window => ({ id, buffer, cursorLine: 1, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
      const split: EditorState = { ...state, windows: [window("w-left"), window("w-right")], currentWindowIndex: 0 };
      const row = rowsOf(split, 60, 5)[0]!;
      const text = plainText(row);
      const left = text.indexOf("(defun");
      const right = text.lastIndexOf("(defun");
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeGreaterThan(left); // two panes
      const rowCells = cells(row);
      expect(rowCells.slice(left, left + LINES[0]!.length).every((c) => c.codes.includes(SEL))).toBe(true); // the focused pane
      expect(rowCells.slice(right, right + LINES[0]!.length).some((c) => c.codes.includes(SEL))).toBe(false); // the other pane
    } finally { selected.dispose(); }
  });

  test("V-6 a face and a flash over the selection: one with no background of its own takes the background under it; one with a background keeps it", async () => {
    const text = "plain words here";
    const selected = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    const plain = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    try {
      await press(selected.editor, "V");
      // a face with a weight alone (help-heading): it owns the cells no token styles
      executeTlisp(selected.editor, '(buffer-set-face 0 0 0 5 "help-heading")');
      executeTlisp(plain.editor, '(buffer-set-face 0 0 0 5 "help-heading")');
      expect((stateOf(selected.editor) as { faceSpans?: unknown }).faceSpans).toEqual({ 0: [{ start: 0, end: 5, style: { bold: true }, face: "help-heading" }] }); // the witness of the face
      const look = stateOf(selected.editor);
      // the plain row has a block cursor somewhere: put it on the last cell, which is not compared
      const plainLook: WithSelection = { ...stateOf(plain.editor), cursorPosition: { line: 0, column: text.length } };
      // a flash with a colour alone
      const FLASH = "\x1b[38;2;224;108;117m";
      const withFlash = (state: WithSelection): WithSelection => ({ ...state, flashSpans: [[{ start: 8, end: 13, style: { fg: "#e06c75" } }]] });
      const row = rowsOf(withFlash(look), WIDTH)[0]!;
      const plainRow = rowsOf(withFlash(plainLook), WIDTH)[0]!;
      // the witnesses: on the plain row the face is bold and the flash coloured
      expect(cells(plainRow)[1]!.codes).toEqual([BOLD]);
      expect(cells(plainRow)[8]!.codes).toEqual([FLASH]);
      // the cursor of the selected editor is on the first cell; every other cell: what it had and the background
      expectCells(row, plainRow, 15, range(0, 14, 0), "the face, the blanks and the flash");
      // a span with a background of its own keeps it on its cells, and only there
      const own = { start: 2, end: 7, style: { fg: "cyan", bg: "#000000" } };
      const OWN = "\x1b[48;2;0;0;0m";
      const ownCells = cells(renderBufferLines({ ...look, flashSpans: undefined }, WIDTH, 4, [[own]])[0]!).slice(0, text.length);
      expect(ownCells.slice(2, 7).map((c) => [c.codes.includes(OWN), c.codes.includes(SEL)])).toEqual([[true, false], [true, false], [true, false], [true, false], [true, false]]);
      expect(ownCells.slice(7).map((c) => [c.codes.includes(OWN), c.codes.includes(SEL)])).toEqual([[false, true], [false, true], [false, true], [false, true], [false, true], [false, true], [false, true], [false, true], [false, true]]);
    } finally { selected.dispose(); plain.dispose(); }
  });

  test("V-6 two panes as the wire carries them (three buffer objects, the names telling which is which): the focused pane that carries the name of the buffer of the editor has the background; a pane of another name has none, focused or not; a pane without a name is asked by its buffer object", async () => {
    const selected = await open(0, 0);
    try {
      await press(selected.editor, "V", "j");
      const state = stateOf(selected.editor);
      // After the wire every window has a buffer object of its own (src/server/serialize.ts): an empty one on the
      // real wire (no pane shows text then); here the same shape with the text in it. The names are what tells.
      const pane = (id: string, bufferName: string): Window => ({ id, buffer: TextBufferImpl.create(FILE) as Window["buffer"], bufferName, cursorLine: 1, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" });
      const left = pane("w-left", "x.tlisp");
      const right = pane("w-right", "other");
      expect(left.buffer).not.toBe(state.currentBuffer); // the witness of the shape: no pane holds the buffer of the state
      const split: EditorState = { ...state, windows: [left, right], currentWindowIndex: 0 };
      expect(split.currentBufferName).toBe("x.tlisp");
      const row = rowsOf(split, 60, 5)[0]!;
      const text = plainText(row);
      const at = text.indexOf("(defun");
      const other = text.lastIndexOf("(defun");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(other).toBeGreaterThan(at); // two panes, both showing their text
      const rowCells = cells(row);
      expect(rowCells.slice(at, at + LINES[0]!.length).every((c) => c.codes.includes(SEL))).toBe(true); // the focused pane: the name of the buffer of the editor
      expect(rowCells.slice(other, other + LINES[0]!.length).some((c) => c.codes.includes(SEL))).toBe(false); // the other pane: another buffer
      // the other pane takes the focus: it shows another buffer, so no pane has the background
      const focusedOther = rowsOf({ ...split, currentWindowIndex: 1 }, 60, 5)[0]!;
      expect(cells(focusedOther).some((c) => c.codes.includes(SEL))).toBe(false);
      // a window with no name is asked by its buffer object: one the state does not hold shows no background
      const unnamed: Window = { ...left, bufferName: undefined };
      const byObject = rowsOf({ ...split, windows: [unnamed, right], currentWindowIndex: 0 }, 60, 5)[0]!;
      expect(cells(byObject).slice(at, at + LINES[0]!.length).some((c) => c.codes.includes(SEL))).toBe(false);
    } finally { selected.dispose(); }
  });

  test("V-6 a tab inside a selected line: the editor writes the tab as it is, in the run with the background; the cells the terminal skips over it are not drawn by the editor", async () => {
    const text = "a\tb cd";
    const fixture = await createEditorFixture({ initialContent: text, bufferName: "plain.txt" });
    try {
      await press(fixture.editor, "V");
      const row = rowsOf(stateOf(fixture.editor), 20)[0]!;
      const rowCells = cells(row);
      expect(rowCells.slice(0, text.length).map((c) => c.text).join("")).toBe(text); // the tab is not expanded
      expect(rowCells[0]!.codes.slice(-2)).toEqual([CURSOR_FG, CURSOR_BG]); // the cursor stays on the first cell
      expect(rowCells.slice(1, text.length).every((c) => c.codes.includes(SEL))).toBe(true); // every other character of the line, the tab among them
    } finally { fixture.dispose(); }
  });

  test("V-6 the gutter of line numbers and the padding of a row never take the background", async () => {
    const selected = await open(0, 0);
    const plain = await open(PLAIN_CURSOR_LINE, 0);
    try {
      await press(selected.editor, "V", "j"); // lines 1 and 2; the cursor on line 2
      const rows = rowsOf(stateOf(selected.editor, { numbers: true }), 30);
      const plainRows = rowsOf(stateOf(plain.editor, { numbers: true }), 30);
      expect(plainText(rows[0]!).trimEnd().startsWith(" 1 │")).toBe(true); // a gutter of four cells
      const GUTTER = 4;
      /** The codes of a cell of the text of a row, next to the same cell of the plain row. */
      const textCells = (row: string, plainRow: string, line: number, kindOf: (cell: number) => Kind): void => {
        const offset = GUTTER;
        const text = plainText(row).slice(offset).trimEnd();
        const plainTextCells = cells(plainRow).slice(offset);
        const rowCells = cells(row).slice(offset);
        expect(text.length).toBe(LINES[line]!.length);
        for (let i = 0; i < LINES[line]!.length; i++) {
          const kind = kindOf(i);
          const had = plainTextCells[i]!.codes;
          const over = kind === "selection" || kind === "cursor" ? [...new Set([...had, SEL])] : had;
          const codes = kind === "cursor" ? [...over, CURSOR_FG, CURSOR_BG] : over;
          expect({ what: `line ${line + 1} with its gutter`, cell: i, codes: rowCells[i]!.codes }).toEqual({ what: `line ${line + 1} with its gutter`, cell: i, codes });
        }
      };
      textCells(rows[0]!, plainRows[0]!, 0, all("selection"));
      textCells(rows[1]!, plainRows[1]!, 1, range(0, LINES[1]!.length, 0));
      // the gutter of every row and the padding of every row: no background
      for (const row of rows.slice(0, 5)) {
        const rowCells = cells(row);
        expect(rowCells.slice(0, GUTTER).some((c) => c.codes.includes(SEL))).toBe(false);
        const text = plainText(row).trimEnd();
        const padding = rowCells.slice(text.length); // the cells right of the last non-blank of the row
        expect(padding.length).toBeGreaterThan(0);
        expect(padding.some((c) => c.text !== " ")).toBe(false); // blanks only: the witness of the padding
        expect(padding.some((c) => c.codes.includes(SEL))).toBe(false); // the padding has no background
      }
      // the witnesses: the gutter is four cells, the text of line 1 follows it, and every cell of that text has the background
      expect(plainText(rows[0]!).slice(GUTTER, GUTTER + LINES[0]!.length)).toBe(LINES[0]!);
      expect(cells(rows[0]!).slice(GUTTER, GUTTER + LINES[0]!.length).every((c) => c.codes.includes(SEL))).toBe(true);
    } finally { selected.dispose(); plain.dispose(); }
  });
});

describe("SPEC-421 V-7: the wire", () => {
  test("V-7 the selection rides the wire and comes back whole; a change of the selection alone asks the client for a frame", async () => {
    const fixture = await open();
    try {
      const normal = editorStateToJson(stateOf(fixture.editor), 20, HEIGHT);
      expect(JSON.parse(JSON.stringify(normal)).visualSelection).toBeUndefined();
      await press(fixture.editor, "V", "j");
      const json = JSON.parse(JSON.stringify(editorStateToJson(stateOf(fixture.editor), 20, HEIGHT)));
      expect(json.visualSelection).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 1, column: 0 } });
      const back = jsonToEditorState(json) as WithSelection;
      expect(back.visualSelection).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 1, column: 0 } });
      // the selection on the state is a copy: a reader that moves it does not move the selection of the editor
      const moved = stateOf(fixture.editor).visualSelection!;
      moved.end.line = 9;
      moved.mode = "block";
      expect(fixture.editor.getSelection()).toEqual({ start: { line: 0, column: 0 }, end: { line: 1, column: 0 }, mode: "line" });
      // the client repaints on a change of the selection alone: the cursor and the mode are the same
      const a: WithSelection = { ...stateOf(fixture.editor), visualSelection: { mode: "char", start: { line: 0, column: 0 }, end: { line: 0, column: 0 } } };
      const b: WithSelection = { ...a, visualSelection: { mode: "block", start: { line: 0, column: 0 }, end: { line: 0, column: 0 } } };
      expect(a.cursorPosition).toEqual(b.cursorPosition);
      expect(shouldRepaint(repaintSnapshot(a, 1, 1), repaintSnapshot(b, 1, 1))).toBe(true);
      expect(shouldRepaint(repaintSnapshot(a, 1, 1), repaintSnapshot({ ...a }, 1, 1))).toBe(false);
    } finally { fixture.dispose(); }
  });

  test("V-7 a frame of the daemon carries the selection while ITS mode is visual; the capture of that frame draws it", async () => {
    const home = mkdtempSync(join(tmpdir(), "tmax-421-home-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const server = new TmaxServer(testSocketPath("selection-421"), true);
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
      run('(buffer-insert-at-position 0 0 "alpha beta\\ngamma delta\\nepsilon zeta")');
      run("(cursor-move 0 0)"); // a frame opens with the cursor of the editor
      const frameId = server.createFrame("client-421", "tui");
      const selectionOnTheWire = (frame: Record<string, unknown>): unknown => frame.visualSelection;
      // the frame is in normal mode. The EDITOR enters the visual mode by its primitives (no key of the
      // frame): the state of the editor carries the selection, the frame carries none.
      run("(visual-enter-line-mode)");
      expect((await send("render-state", { frameId })).mode).toBe("normal");
      expect(selectionOnTheWire(await send("render-state", { frameId }))).toBeUndefined();
      expect(selectionOnTheWire(await send("render-state"))).toEqual({ mode: "line", start: { line: 0, column: 0 }, end: { line: 0, column: 0 } }); // no frame named: the editor's own state
      run("(visual-exit)");
      // the frame receives V: its mode is visual and it carries a selection on the line of ITS cursor
      const before = await send("render-state", { frameId });
      const cursor = before.cursorPosition as { line: number; column: number };
      expect(cursor.line).toBe(0); // the frame starts on the first line of the buffer
      await send("keypress", { key: "V", frameId });
      expect((await send("render-state", { frameId })).mode).toBe("visual");
      expect(selectionOnTheWire(await send("render-state", { frameId }))).toEqual({ mode: "line", start: cursor, end: cursor });
      // the editor goes to another buffer by a primitive: its cursor goes to the origin of that buffer and the
      // end of the selection follows it (the operators read the current buffer), so its own state still
      // carries a selection; the frame, which stayed on the first buffer with the visual mode, carries none
      run('(buffer-create "second")');
      run('(switch-to-buffer "second")');
      const ofEditor = await send("render-state");
      expect(ofEditor.currentBufferName).toBe("second");
      expect(ofEditor.mode).toBe("visual");
      expect(ofEditor.visualSelection).toEqual({ mode: "line", start: cursor, end: cursor });
      const ofFrame = await send("render-state", { frameId });
      expect(ofFrame.mode).toBe("visual"); // the mode the frame was left in
      expect(ofFrame.currentBufferName).toBe("other");
      expect(selectionOnTheWire(ofFrame)).toBeUndefined();
      run('(switch-to-buffer "other")');
      // a second frame opens with the state of the editor: the visual mode and the selection
      const otherFrame = server.createFrame("client-421-other", "tui");
      expect(selectionOnTheWire(await send("render-state", { frameId: otherFrame }))).toEqual({ mode: "line", start: cursor, end: cursor });
      // the same state draws the capture of the frame: its first line has the background on its text
      const row = ((await send("capture", { frameId, width: 40, height: 6 })).lines as string[])[0]!;
      const at = plainText(row).indexOf("alpha beta");
      expect(at).toBeGreaterThan(0); // the state of the server shows line numbers: the text begins after the gutter
      expect(cells(row)[at]!.codes).toContain(SEL);
      expect(cells(row)[at - 1]!.codes ?? []).not.toContain(SEL); // the gutter
      // j in the frame: the selection grows with the cursor
      // j in the frame: the selection grows with the cursor
      await send("keypress", { key: "j", frameId });
      expect(selectionOnTheWire(await send("render-state", { frameId }))).toEqual({ mode: "line", start: cursor, end: { line: cursor.line + 1, column: cursor.column } });
      // the editor leaves the visual mode by a primitive (not by a key of this frame): the frame keeps
      // the visual mode it was left in and carries no selection
      run("(visual-exit)");
      expect((await send("render-state", { frameId })).mode).toBe("visual");
      expect(selectionOnTheWire(await send("render-state", { frameId }))).toBeUndefined();
      // a frame without an id: the state of the editor, in normal mode: no selection
      expect(selectionOnTheWire(await send("render-state"))).toBeUndefined();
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
      open = []; // a write of the client places its row and begins with its own codes
    } else if (token[0]!.startsWith("\x1b") && token[0]!.endsWith("m")) {
      const params = token[0]!.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
      for (let i = 0; i < params.length; i++) {
        const p = params[i]!;
        if (p === "0") open = [];
        else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
        else open.push(`\x1b[${p}m`);
      }
    } else if (token[0]!.startsWith("\x1b")) {
      if (token[0] === "\x1b[K") { const cellsRow = (rows[row] ??= []); cellsRow.length = Math.min(cellsRow.length, col); }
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

describe("#421 V-1: the real path — the terminal client in a pseudo-terminal of 80 by 24", () => {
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
    const row = frame.cells.find((r) => r.some((c, i) => text.startsWith(c.text) && r.slice(i, i + text.length).map((x) => x.text).join("") === text));
    if (!row) throw new Error(`no row of the screen shows ${JSON.stringify(text)}:\n${frame.text}`);
    const at = row.findIndex((c, i) => row.slice(i, i + text.length).map((x) => x.text).join("") === text);
    return row.slice(at, at + text.length);
  };
  const kinds = (cellsOfLine: Cell[]): string[] => cellsOfLine.map((c) => (c.codes.includes(CURSOR_BG) ? "cursor" : c.codes.includes(SEL) ? "selection" : "none"));

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i421-home-"));
    vault = mkdtempSync(join(tmpdir(), "i421-vault-"));
    previousCwd = process.cwd();
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    process.chdir(vault);
    server = new TmaxServer(testSocketPath("selection-421-real"), true);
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

  test("THE PROOF: V and j put a background on the two selected lines of the screen, v and l on two cells, C-v on a block, and Escape removes it", async () => {
    // a.tlisp: a keyword, a string, a comment, and a line of one cell
    writeFileSync(join(vault, "a.tlisp"), FILE);
    const observer = new RemoteEditor(sockPath);
    await observer.start();
    const evalIn = async (code: string): Promise<string> => {
      const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
      return String(await inner.sendRequest("eval", { code }));
    };
    await evalIn('(find-file-open "a.tlisp")');

    tuiHandle = spawnPty({
      command: "/bin/sh",
      // The PTY helper reports exit code 0 for every child (#351), so a shell runs the
      // client (the construction of test/unit/view-of-next-buffer-420.test.ts).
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
    await waitForFrame((frame) => frame.text.includes("two words"), "the file on the screen", 0).catch((error: unknown) => { console.log("THE SCREEN AT THE FAILURE:\n" + currentFrame(0).text); throw error; });

    // The client draws its first frame BEFORE it attaches its key listener, so keys typed in
    // the first milliseconds are dropped. Buffer TEXT is the witness that keys arrive; the
    // text typed for the witness is erased again, and the editor is back in normal mode.
    const bufferText = async (): Promise<string> => evalIn("(buffer-text)");
    const original = await bufferText();
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (Date.now() > deadline) throw new Error("the client's key loop never came alive");
      tuiHandle.write("ix");
      const arrived = await waitFor(async () => (await bufferText()) === `x${original}`, "typed text to reach the daemon", 1_500).then(() => true, () => false);
      if (!arrived) continue; // dropped during startup: type again
      tuiHandle.write("\x7f\x1b");
      await waitForFrame((f) => f.text.includes("--NORMAL--"), "insert mode to be left", raw.length); // a frame drawn after the Escape
      if ((await bufferText()) === original) break;
      throw new Error("the buffer is not back to its text after the erase");
    }
    const mode = async (): Promise<string> => evalIn("(editor-mode)");
    expect(await mode()).toBe("normal");
    await evalIn("(cursor-move 0 0) nil");

    // Step 1 and 2 of the issue: V, then j.
    let since = raw.length;
    tuiHandle.write("V");
    const afterLineMode = await waitForFrame((f) => f.text.includes("--VISUAL--") && f.text.includes("L1 C1"), "line mode on line 1", since);
    expect(kinds(cellsOfText(afterLineMode, LINES[0]!))).toEqual(["cursor", ...LINES[0]!.split("").slice(1).map(() => "selection")]); // the cursor stays on line 1, column 1
    expect(kinds(cellsOfText(afterLineMode, LINES[1]!))).toEqual(LINES[1]!.split("").map(() => "none"));
    since = raw.length;
    tuiHandle.write("j");
    const afterJ = await waitForFrame((f) => f.text.includes("L2 C1"), "the cursor on line 2", since);
    expect(kinds(cellsOfText(afterJ, LINES[0]!))).toEqual(LINES[0]!.split("").map(() => "selection")); // no cursor on line 1 now
    expect(kinds(cellsOfText(afterJ, LINES[1]!))).toEqual(["cursor", ...LINES[1]!.split("").slice(1).map(() => "selection")]);
    expect(kinds(cellsOfText(afterJ, LINES[2]!))).toEqual(LINES[2]!.split("").map(() => "none"));
    expect(await evalIn("(list (editor-mode) (visual-get-selection))")).toBe("visual,0,0,1,0,line"); // through the daemon: the mode and the selection

    // Step 3: Escape removes it.
    since = raw.length;
    tuiHandle.write("\x1b");
    const afterEscape = await waitForFrame((f) => f.text.includes("--NORMAL--"), "visual mode to be left", since);
    for (const line of LINES) expect(kinds(cellsOfText(afterEscape, line))).not.toContain("selection");

    // Character mode: k (to line 1), v, l, l: columns 1 to 3 of line 1 — the background on columns 1 and 2, the cursor on column 3.
    since = raw.length;
    tuiHandle.write("kvll");
    const afterChar = await waitForFrame((f) => f.text.includes("--VISUAL--") && f.text.includes("L1 C3"), "character mode, the cursor on line 1 column 3", since);
    expect(kinds(cellsOfText(afterChar, LINES[0]!))).toEqual(["selection", "selection", "cursor", ...LINES[0]!.split("").slice(3).map(() => "none")]);

    // Block mode: Escape, C-v, j, l: columns 3 and 4 of lines 1 and 2; the cursor on line 2, column 4.
    since = raw.length;
    tuiHandle.write("\x1b\x16jl");
    const afterBlock = await waitForFrame((f) => f.text.includes("--VISUAL--") && f.text.includes("L2 C4"), "block mode, the cursor on line 2 column 4", since);
    expect(kinds(cellsOfText(afterBlock, LINES[0]!))).toEqual(["none", "none", "selection", "selection", ...LINES[0]!.split("").slice(4).map(() => "none")]);
    expect(kinds(cellsOfText(afterBlock, LINES[1]!))).toEqual(["none", "none", "selection", "cursor", ...LINES[1]!.split("").slice(4).map(() => "none")]);
    since = raw.length;
    tuiHandle.write("\x1b");
    const afterLastEscape = await waitForFrame((f) => f.text.includes("--NORMAL--"), "block mode to be left", since);
    for (const line of LINES) expect(kinds(cellsOfText(afterLastEscape, line))).not.toContain("selection");
  }, 120_000);
});
