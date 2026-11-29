/**
 * @file scrolled-row-block-cursor.test.ts
 * @description #382 — in a row the editor has scrolled sideways, the block
 *   cursor sits on the cursor's character.
 *
 *   A scrolled row starts with the `«` marker, which takes the first cell.
 *   The block cursor was painted at the cursor's cell in the row WITHOUT
 *   that marker, so it sat one cell to the left of the cursor's character.
 *
 *   Each case renders the row, finds the cell the block is painted on and
 *   the cell the cursor's character is at (counted from the row's text,
 *   and from the hardware cursor's column), and asks that they are equal.
 */

import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { renderBufferLines, getCursorScreenOffset } from "../../src/frontend/render/buffer-lines.ts";

function makeState(content: string, cursor: { line: number; column: number }, viewportLeft: number, showLineNumbers: boolean): EditorState {
  const buf = TextBufferImpl.create(content);
  return {
    currentBuffer: buf as any,
    cursorPosition: cursor,
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    viewportLeft,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "",
    mxCommand: "",
    currentFilename: "note.md",
    currentMajorMode: "fundamental",
    activeMinorModes: [],
  };
}

const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
// Cells as the terminal counts them (the gutter's `│` is one cell wide, though its code point is high).
const cells = (t: string): number => Bun.stringWidth(t);

/** Where the block cursor is painted in a rendered row (the cursor face: 48;5;231), in cells. */
function blockCell(row: string): { cell: number; char: string } {
  const m = /\x1b\[48;5;231m([^\x1b]*)\x1b\[0m/.exec(row);
  if (!m) return { cell: -1, char: "" };
  return { cell: cells(stripAnsi(row.slice(0, m.index))), char: m[1]! };
}

/** Does the row carry a highlight (a colour code that is not the cursor's)? */
function hasHighlight(row: string): boolean {
  const others = row.replace(/\x1b\[[0-9;]*48;5;231[0-9;]*m/g, "").match(/\x1b\[3[0-9;]*m/g);
  return others !== null && others.length > 0;
}

describe("#382 — the block cursor in a row the editor has scrolled", () => {
  // The case of the issue: a line of 40 x, the cursor at column 25, the row scrolled by 10.
  const LINE = "x".repeat(40);

  for (const showLineNumbers of [false, true]) {
    for (const cursorColumn of [25, 10, 39]) {
      test(`the block sits on the cursor's character (cursor column ${cursorColumn}, ${showLineNumbers ? "with" : "without"} a gutter)`, () => {
        const state = makeState(LINE, { line: 0, column: cursorColumn }, 10, showLineNumbers);
        const rows = renderBufferLines(state, 80, 5);
        const row = rows[0]!;
        const block = blockCell(row);
        // The marker `«` takes cell 0 of the content; the cursor's character is 10 columns further right.
        const expected = 1 + (cursorColumn - 10);
        const stripped = stripAnsi(row);
        const gutterWidth = stripped.indexOf("«");
        expect(gutterWidth).toBeGreaterThanOrEqual(0);
        expect(block.cell).toBe(gutterWidth + expected);
        expect(block.char).toBe("x");
        // The character under the block is the cursor's: the 25th x of the line.
        expect(stripped.slice(gutterWidth + 1, gutterWidth + 1 + (cursorColumn - 10))).toBe("x".repeat(cursorColumn - 10));
        // The hardware cursor (what the terminal is told) is on the same cell.
        const hw = getCursorScreenOffset(state, 5, 80);
        expect(hw.col).toBe(block.cell);
        expect(hw.row).toBe(0);
      });
    }
  }

  test("a scrolled row that ends before the right edge (no » marker): the block still follows the «", () => {
    const state = makeState(LINE, { line: 0, column: 30 }, 30, false);
    const rows = renderBufferLines(state, 80, 5);
    const row = rows[0]!;
    const stripped = stripAnsi(row);
    expect(stripped.startsWith("«")).toBe(true);
    expect(stripped.includes("»")).toBe(false);
    expect(blockCell(row)).toEqual({ cell: 1, char: "x" });
  });

  test("the cursor at the very first scrolled column: the block is on the first character after «", () => {
    const state = makeState(LINE, { line: 0, column: 10 }, 10, false);
    const rows = renderBufferLines(state, 80, 5);
    expect(blockCell(rows[0]!)).toEqual({ cell: 1, char: "x" });
    expect(getCursorScreenOffset(state, 5, 80).col).toBe(1);
  });

  test("an unscrolled row is as before: the block is on the cursor's cell, no marker", () => {
    const state = makeState(LINE, { line: 0, column: 25 }, 0, false);
    const rows = renderBufferLines(state, 80, 5);
    const row = rows[0]!;
    expect(stripAnsi(row).startsWith("«")).toBe(false);
    expect(blockCell(row)).toEqual({ cell: 25, char: "x" });
    expect(getCursorScreenOffset(state, 5, 80).col).toBe(25);
  });
});

describe("#382 — the same with a highlight", () => {
  test("a highlighted markdown row, scrolled: the block is on the cursor's character and no colour code is printed as text", () => {
    // A list marker is highlighted in markdown; the cursor is on a character of the text after it.
    const line = "- " + "word ".repeat(9).trimEnd();
    const state = makeState(line, { line: 0, column: 12 }, 4, false);
    state.currentFilename = "note.md";
    const rows = renderBufferLines(state, 80, 5);
    const row = rows[0]!;
    const stripped = stripAnsi(row);
    expect(stripped.startsWith("«")).toBe(true);
    expect(hasHighlight(row)).toBe(true);
    // Column 12 of the line is its 13th character: in the scrolled row it is at 1 + (12 - 4).
    const block = blockCell(row);
    expect(block.cell).toBe(1 + (12 - 4));
    expect(block.char).toBe(line[12]!);
    expect(stripped.slice(1, block.cell)).toBe(line.slice(4, 12));
    // No escape sequence was printed as text.
    expect(stripped.includes("[3") || stripped.includes("[4")).toBe(false);
    expect(getCursorScreenOffset(state, 5, 80).col).toBe(block.cell);
  });
});

describe("#382 — a cut inside a wide character", () => {
  // Cells: a 0, b 1, 界 2-3, c 4, d 5, e 6 ...
  const LINE = "ab界cdefghijklmnop";

  test("the cut drops the wide character, and the block is on the cursor's character, not one further", () => {
    for (const showLineNumbers of [false, true]) {
      const state = makeState(LINE, { line: 0, column: 4 }, 3, showLineNumbers); // the cursor is on `d`
      const rows = renderBufferLines(state, 20, 3);
      const row = rows[0]!;
      const stripped = stripAnsi(row);
      const content = stripped.slice(stripped.indexOf("«"));
      expect(content.startsWith("«cd")).toBe(true);
      const block = blockCell(row);
      expect(block.char).toBe("d");
      expect(block.cell).toBe(cells(stripped.slice(0, stripped.indexOf("«"))) + 2);
      expect(getCursorScreenOffset(state, 3, 20).col).toBe(block.cell);
    }
  });

  test("the cut at the wide character's first cell keeps it, and the cursor's cell is counted from there", () => {
    const state = makeState(LINE, { line: 0, column: 4 }, 2, false);
    const rows = renderBufferLines(state, 20, 3);
    const row = rows[0]!;
    expect(stripAnsi(row).startsWith("«界")).toBe(true);
    // Cells: `«` 0, 界 1-2, `c` 3, `d` 4.
    expect(blockCell(row)).toEqual({ cell: 4, char: "d" });
    expect(getCursorScreenOffset(state, 3, 20).col).toBe(4);
  });

  test("the cursor on the wide character the cut dropped: the block is on the first character the row shows", () => {
    const state = makeState(LINE, { line: 0, column: 3 }, 3, false);
    const row = renderBufferLines(state, 20, 3)[0]!;
    expect(blockCell(row)).toEqual({ cell: 1, char: "c" });
    expect(getCursorScreenOffset(state, 3, 20).col).toBe(1);
  });

  test("a cut at a combining mark drops the base with it: the block is on the cursor's character", () => {
    // Columns: a 0, b 1, e 2, its mark 3, c 4, d 5. Cells: a 0, b 1, e 2, c 3.
    const line = "abe\u0301cdefghijklmnop";
    const state = makeState(line, { line: 0, column: 4 }, 3, false); // the cursor is on `c`
    const row = renderBufferLines(state, 20, 3)[0]!;
    expect(stripAnsi(row).startsWith("«cd")).toBe(true);
    expect(blockCell(row)).toEqual({ cell: 1, char: "c" });
    expect(getCursorScreenOffset(state, 3, 20).col).toBe(1);
  });
});

describe("#382 — a scrolled row with the » marker, and in a split screen", () => {
  const LINE = "x".repeat(40);

  for (const showLineNumbers of [false, true]) {
    test(`a narrow screen: the row ends with », and the block is on the cursor's character (${showLineNumbers ? "with" : "without"} a gutter)`, () => {
      const state = makeState(LINE, { line: 0, column: 25 }, 10, showLineNumbers);
      const rows = renderBufferLines(state, 20, 3);
      const row = rows[0]!;
      const stripped = stripAnsi(row);
      expect(stripped.includes("»")).toBe(true);
      const content = stripped.slice(stripped.indexOf("«"));
      expect(cells(content)).toBe(showLineNumbers ? 16 : 20);
      const block = blockCell(row);
      const gutter = cells(stripped.slice(0, stripped.indexOf("«")));
      // The cursor's character is the 16th cell of the content. Without a gutter the row
      // shows 18 characters before `»`: the block is on it. With a gutter the content is 16
      // cells and shows 14: the character lies past the right edge, and the block goes on
      // the row's last unit, the `»` (the rule of renderWithBlockCursorAnsi).
      expect(block).toEqual(showLineNumbers ? { cell: gutter + 15, char: "»" } : { cell: gutter + 16, char: "x" });
      expect(getCursorScreenOffset(state, 3, 20).col).toBe(block.cell);
    });
  }

  test("the cursor past the right edge of a scrolled row: the block is on the row's last unit, the » (and the hardware cursor with it)", () => {
    const state = makeState(LINE, { line: 0, column: 39 }, 10, false);
    const row = renderBufferLines(state, 20, 3)[0]!;
    const block = blockCell(row);
    expect(block.char).toBe("»");
    expect(block.cell).toBe(19);
    expect(getCursorScreenOffset(state, 3, 20).col).toBe(19);
  });

  test("in a split screen the focused pane is scrolled too: its block is on the cursor's character", () => {
    const buffer = TextBufferImpl.create(LINE + "\nsecond");
    const other = TextBufferImpl.create("other pane\n");
    const windows = [
      { id: "w0", buffer, cursorLine: 0, cursorColumn: 12, viewportTop: 0, viewportLeft: 0, splitType: "vertical" as const, width: 19 },
      { id: "w1", buffer: other, cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0, splitType: "vertical" as const, width: 19 },
    ];
    const base = makeState(LINE, { line: 0, column: 12 }, 10, false);
    const state = { ...base, currentBuffer: buffer, windows, currentWindowIndex: 0, windowWrap: { w0: false, w1: false } } as unknown as EditorState;
    const rows = renderBufferLines(state, 40, 3);
    const row = rows[0]!;
    const stripped = stripAnsi(row);
    expect(stripped.startsWith("«")).toBe(true);
    expect(stripped.includes("»")).toBe(true);
    const block = blockCell(row);
    expect(block.char).toBe("x");
    // The cursor's character is the third of the content: cell 3 (the `«` is cell 0).
    expect(block.cell).toBe(3);
  });
});

describe("#382 — a scroll that lies past the end of the line", () => {
  test("the row shows the marker only; the block and the hardware cursor are still together", () => {
    for (const showLineNumbers of [false, true]) {
      const state = makeState("test", { line: 0, column: 4 }, 20, showLineNumbers);
      const row = renderBufferLines(state, 20, 3)[0]!;
      const stripped = stripAnsi(row);
      const gutter = stripped.slice(0, stripped.indexOf("«"));
      expect(stripped.slice(gutter.length).trim()).toBe("«");
      const block = blockCell(row);
      expect(block.cell).toBeGreaterThanOrEqual(cells(gutter) + 1);
      expect(getCursorScreenOffset(state, 3, 20).col).toBe(block.cell);
    }
  });
});

