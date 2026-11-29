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
