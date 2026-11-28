/**
 * @file render-split-window.test.ts
 * @description #379 member 8 — the split-window path of the renderer.
 *
 * The acceptance matrix (render-wide-ansi.test.ts) goes through the
 * single-window path. A split screen goes through another branch of
 * renderBufferLines, which lays the panes out by cell and writes each pane's
 * rows into the screen row. The same six checks are run here on that path:
 *   D1 a colour code printed as text      D2 an ESC that starts no sequence
 *   D3 a cursor cell with no character    D4 a row not exactly the width
 *   D5 a surrogate pair cut               D6 a combining mark apart from its base
 *
 * WHAT THE PROBE SHOWED: of the 704 states in two panes, 108, 48 and 12
 * showed a defect of family A, B and C on main (a state counts in every
 * family it shows), and the three nested layouts failed the same checks.
 * All of it came through the cursor function the two paths share, which
 * steps 2-4 fixed (#378, #379); the split branch itself needed no change.
 * This file keeps the path covered:
 *   - the matrix in two vertical panes (704 states), the cursor in either;
 *   - the nested layouts through a real editor: a split tree, three columns,
 *     two rows, at widths 40, 80 and 120.
 */
import { describe, expect, test } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { createEditorFixture } from "../helpers/editor-fixture.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";
import { cursorOf } from "../helpers/row-defects.ts";

const E_COMBINING_X = "éx";
const LINES = ["- 《", "《", "中a", "a中b", "😀x", E_COMBINING_X, "《中", "ab《cd", "x😀y"];
const WIDTH = 40; // two panes of 19 cells and the separator column
const HEIGHT = 6;

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const showEsc = (row: string): string => JSON.stringify(row.replace(/\x1b/g, "ESC"));
const cells = (text: string): number => Bun.stringWidth(text);
const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/g;
const BLOCK_CURSOR = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/; // one lookup, not global
const startsWithMark = (text: string): boolean => text.length > 0 && /^\p{M}/u.test(text);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** The six checks on one row of a screen of `width` cells (the last row is the status line). */
function defectsOfRow(row: string, r: number, lastRow: number, width: number): string[] {
  const out: string[] = [];
  if (/(^|[^\x1b])\[[0-9;]+m/.test(row)) out.push("D1 a colour code is printed as text");
  if (/\x1b[^\[\]]/.test(row)) out.push("D2 an ESC that starts no sequence");
  for (const m of row.matchAll(CURSOR_CELL)) {
    if (m[1]!.includes("\x1b") || m[1] === "") out.push("D3 the cursor cell holds no character or an ESC");
    if (startsWithMark(m[1]!)) out.push("D6 the cursor cell holds a combining mark apart from its base");
    if (startsWithMark(row.slice(m.index + m[0].length))) out.push("D6 a combining mark follows the cursor cell, apart from its base");
  }
  if (LONE_SURROGATE.test(row)) out.push("D5 a surrogate pair is cut");
  const w = cells(stripAnsi(row));
  if (r < lastRow && w !== width) out.push(`D4 the row is ${w} cells, not ${width}`);
  return out.map(d => `${d} (row ${r})`);
}

function defectsOfScreen(screen: string[], width: number): string[] {
  const lastRow = screen.length - 1;
  return screen.flatMap((row, r) => defectsOfRow(row ?? "", r, lastRow, width).map(d => `${d}: ${showEsc(row ?? "").slice(0, 160)}`));
}

function highlightOf(line: string): HighlightSpan[][] | undefined {
  const characters = Array.from(line);
  if (characters.length < 2) return undefined;
  return [[{ start: 0, end: characters.slice(0, 2).join("").length, style: { fg: "#56b6c2" } }]];
}

function splitState(line: string, col: number, lineNumbers: boolean, wrap: boolean, focused: 0 | 1): EditorState {
  const buffer = TextBufferImpl.create(line + "\nsecond");
  const other = TextBufferImpl.create("中中中中中\nother pane\n");
  const buffers = focused === 0 ? [buffer, other] : [other, buffer];
  const windows = buffers.map((b, i) => ({
    id: `w${i}`, buffer: b, cursorLine: 0, cursorColumn: i === focused ? col : 0, viewportTop: 0, viewportLeft: 0,
    splitType: "vertical" as const, width: 19,
  }));
  return {
    currentBuffer: buffer,
    cursorPosition: { line: 0, column: col },
    mode: "insert",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: lineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental",
    // Wrap is a per-buffer minor mode (#334): the renderer reads this list.
    activeMinorModes: wrap ? ["visual-line"] : [],
    windows, currentWindowIndex: focused,
    windowWrap: { w0: wrap, w1: wrap },
  } as unknown as EditorState;
}

describe("#379 member 8 — the split-window path: the matrix in two vertical panes (704 states)", () => {
  for (const line of LINES) {
    test(`${JSON.stringify(line)}: every column, highlighted or not, line numbers or not, wrapped or not, cursor in either pane`, () => {
      const defects: string[] = [];
      for (let col = 0; col <= line.length + 1; col++) {
        for (const highlight of [false, true]) for (const lineNumbers of [false, true]) for (const wrap of [false, true]) for (const focused of [0, 1] as const) {
          const screen = renderBufferLines(splitState(line, col, lineNumbers, wrap, focused), WIDTH, HEIGHT, highlight ? highlightOf(line) : undefined);
          for (const d of defectsOfScreen(screen, WIDTH)) defects.push(`col ${col} hl=${+highlight} ln=${+lineNumbers} wrap=${+wrap} pane ${focused} — ${d}`);
        }
      }
      expect(defects.slice(0, 8)).toEqual([]);
    });
  }
});

describe("#379 member 8 — the split-window path: where the cursor is (704 states in two panes)", () => {
  test("one block, in the focused pane, on the unit at its column, at the cell where that unit starts", () => {
    const wrong: string[] = [];
    for (const line of LINES) for (let col = 0; col <= line.length + 1; col++) for (const lineNumbers of [false, true]) for (const focused of [0, 1] as const) {
      const screen = renderBufferLines(splitState(line, col, lineNumbers, false, focused), WIDTH, HEIGHT);
      const blocks = screen.flatMap((row, r) =>
        [...row.matchAll(CURSOR_CELL)].map(m => ({ row: r, cell: cells(stripAnsi(row.slice(0, m.index))), text: m[1]! })));
      const expected = cursorOf(line, col);
      const paneX = focused === 0 ? 0 : 20; // the right pane starts after 19 cells and the separator
      const want = `row 0 cell ${paneX + (lineNumbers ? 4 : 0) + expected.cell} holding ${JSON.stringify(expected.text)}`;
      const got = blocks.map(b => `row ${b.row} cell ${b.cell} holding ${JSON.stringify(b.text)}`).join(", ");
      if (blocks.length !== 1 || got !== want) wrong.push(`${JSON.stringify(line)} col ${col} ln=${+lineNumbers} pane ${focused}: ${got || "no block"}, not ${want}`);
    }
    expect(wrong.slice(0, 8)).toEqual([]);
  });
});

describe("#379 member 8 — the split-window path through a real editor", () => {
  // The third number is the cursor column; the fourth, when given, is the
  // unit the block must cover when the column lies INSIDE a character unit.
  const CASES: [string, string, number, string?][] = [
    ["'- one', the cursor after `- `", "- one\n- two\n- 《\n- three\n- four", 2],
    ["'x😀y', the cursor on the emoji", "x😀y\nplain\nline\nfour\nfive", 1],
    ["'- two', the cursor on the space after the dash", "- two\nplain\nline\nfour\nfive", 2],
    ["a line of wide characters, the cursor in the middle", "中中中中中中中\nsecond\nthird\nfourth\nfifth", 5],
    ["'ab中cd', the cursor after the wide character", "ab中cd\nsecond\nthird\nfourth\nfifth", 3],
    ["'x' + a ZWJ sequence + 'y', the cursor inside the sequence", "x\u{1F468}\u200D\u{1F469}\u200D\u{1F467}y\nplain\nline\nfour\nfive", 3, "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"],
    ["'x' + e with its mark + 'y', the cursor inside the unit", "xe\u0301y\nplain\nline\nfour\nfive", 2, "e\u0301"],
  ];
  const LAYOUTS: [string, string[]][] = [
    ["a nested split tree (a split, then a split of its pane)", ["horizontal", "vertical"]],
    ["three columns", ["vertical", "vertical"]],
    ["two rows", ["horizontal"]],
  ];

  for (const [layout, splits] of LAYOUTS) {
    test(`${layout}: 7 buffers, widths 40, 80 and 120`, async () => {
      const defects: string[] = [];
      for (const [label, content, col, insideUnit] of CASES) for (const width of [40, 80, 120]) {
        const fixture = await createEditorFixture({ initialContent: content, bufferName: "note" });
        try {
          const interpreter = fixture.editor.getInterpreter();
          for (const split of splits) interpreter.execute(`(split-window "${split}")`);
          interpreter.execute(`(cursor-move 0 ${col})`);
          interpreter.execute('(editor-set-mode "insert")');
          const state = fixture.editor.getState() as unknown as EditorState;
          const screen = renderBufferLines(state, width, 12);
          // The block cursor is on the screen, once, on the character at the
          // column. A pane may be too narrow for the line: then the row is
          // cut with dots and the column lies past the cut, so the block is
          // on the last cell of the row — the last dot.
          const withCursor = screen.filter(row => BLOCK_CURSOR.test(row));
          expect(withCursor).toHaveLength(1);
          const row = withCursor[0]!;
          const cut = BLOCK_CURSOR.exec(row)!;
          const unit = insideUnit ?? Array.from(content.split("\n")[0]!)[col] ?? " ";
          const rowIsCut = stripAnsi(row.slice(0, cut.index)).endsWith("..");
          expect(cut[1], `${label}, width ${width}: ${showEsc(row)}`).toBe(rowIsCut ? "." : unit);
          for (const d of defectsOfScreen(screen, width)) defects.push(`${label}, width ${width} — ${d}`);
        } finally { fixture.dispose(); }
      }
      expect(defects.slice(0, 8)).toEqual([]);
    }, 120000);
  }
});
