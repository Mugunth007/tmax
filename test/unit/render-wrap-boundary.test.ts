/**
 * @file render-wrap-boundary.test.ts
 * @description #379 member 7 — a wide character at the boundary of a wrapped row,
 *   and the block cursor on a row that is exactly full.
 *
 * THE RULES:
 *   - A wide character that does not fit at the end of a wrapped row starts
 *     the next row, whole. The row before it is padded to exactly the content
 *     width. Never is a wide character cut, and never is a wrapped row
 *     shorter or longer than the content width (line numbers on or off).
 *   - A cursor past the end of a row: the block goes on the row's LAST
 *     character (a blank when the row has padding; the last character when
 *     the row is exactly full — vim's rule for a cursor at the end of a full
 *     row). A row never grows: before, a block was APPENDED after a full row,
 *     which made the row one cell too long, and the terminal wrapped it.
 *     The client hides the terminal cursor, so the painted block is the only
 *     cursor: on a full row it cannot simply be left out.
 */
import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { renderBufferLines, getWrappedCursorRow, getWrappedCursorColumn } from "../../src/frontend/render/buffer-lines.ts";

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const cells = (text: string): number => Bun.stringWidth(text);
const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/;
const cursorCell = (row: string): { text: string; at: number } | undefined => {
  const m = CURSOR_CELL.exec(row);
  return m ? { text: m[1]!, at: cells(stripAnsi(row.slice(0, m.index))) } : undefined;
};

function screenState(line: string, column: number, lineNumbers = false): EditorState {
  return {
    currentBuffer: TextBufferImpl.create(line + "\nsecond"),
    cursorPosition: { line: 0, column },
    mode: "insert",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: lineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental",
    activeMinorModes: ["visual-line"],
  } as unknown as EditorState;
}

function screen(line: string, column: number, width: number, lineNumbers: boolean): string[] {
  const state = {
    currentBuffer: TextBufferImpl.create(line + "\nsecond"),
    cursorPosition: { line: 0, column },
    mode: "insert",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: lineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental",
    // Wrap is a per-buffer minor mode (#334): the renderer reads this list.
    activeMinorModes: ["visual-line"],
  } as unknown as EditorState;
  return renderBufferLines(state, width, 6);
}

/** The gutter takes 4 cells with line numbers (" 1 │"), 0 without. */
const gutter = (lineNumbers: boolean): number => (lineNumbers ? 4 : 0);

describe("#379 member 7 — a wide character at the boundary of a wrapped row", () => {
  for (const lineNumbers of [false, true]) {
    const name = lineNumbers ? "with line numbers" : "without line numbers";

    test(`${name}: the character starts the next row; the row before is padded to the content width`, () => {
      // Content width 3: "ab" takes cells 0-1; 中 needs two cells and does not fit.
      const rows = screen("ab中cd", 0, 3 + gutter(lineNumbers), lineNumbers);
      const content = rows.map(row => stripAnsi(row ?? "").slice(gutter(lineNumbers)));
      expect(content[0]).toBe("ab ");
      expect(content[1]).toBe("中c");
      expect(content[2]).toBe("d".padEnd(3));
      for (const row of rows.slice(0, 2)) expect(cells(stripAnsi(row)), JSON.stringify(content)).toBe(3 + gutter(lineNumbers));
    });

    test(`${name}: an emoji at the boundary starts the next row whole`, () => {
      const rows = screen("ab😀cd", 0, 3 + gutter(lineNumbers), lineNumbers);
      const content = rows.map(row => stripAnsi(row ?? "").slice(gutter(lineNumbers)));
      expect(content[0]).toBe("ab ");
      expect(content[1]).toBe("😀c");
      for (const row of rows.slice(0, 2)) {
        expect(cells(stripAnsi(row))).toBe(3 + gutter(lineNumbers));
        expect(row).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
      }
    });

    test(`${name}: only wide characters: every row is full and every character is whole`, () => {
      const rows = screen("中中中中中", 0, 5 + gutter(lineNumbers), lineNumbers);
      const content = rows.map(row => stripAnsi(row ?? "").slice(gutter(lineNumbers)));
      expect(content[0]).toBe("中中 "); // 4 cells of text, padded to the content width
      expect(content[1]).toBe("中中 ");
      expect(content[2]).toBe("中   "); // 2 cells of text, padded to 5
      for (const row of rows.slice(0, 3)) expect(cells(stripAnsi(row))).toBe(5 + gutter(lineNumbers));
    });

    test(`${name}: the cursor right after the wide character that started a row is on the character at its cell`, () => {
      // Column 3 of ab中cd is right after 中. 中 starts row 1 at cell 0, so
      // the cursor is at row 1, cell 2: the block is on `c`, the character there.
      const rows = screen("ab中cd", 3, 3 + gutter(lineNumbers), lineNumbers);
      expect(cursorCell(rows[0]!)).toBeUndefined();
      expect(cursorCell(rows[1]!)).toEqual({ text: "c", at: gutter(lineNumbers) + 2 });
      expect(cursorCell(rows[2]!)).toBeUndefined();
    });

    test(`${name}: the cursor exactly at a row boundary is on the next row (the rule of #328)`, () => {
      // Column 4 is between c and d: d starts row 2.
      const rows = screen("ab中cd", 4, 3 + gutter(lineNumbers), lineNumbers);
      expect(cursorCell(rows[1]!)).toBeUndefined();
      expect(cursorCell(rows[2]!)).toEqual({ text: "d", at: gutter(lineNumbers) });
    });
  }
});

describe("#379 member 7 — the block cursor at the end of a row that is exactly full", () => {
  for (const lineNumbers of [false, true]) {
    const name = lineNumbers ? "with line numbers" : "without line numbers";

    test(`${name}: the block is on the last character and the row stays the content width`, () => {
      // Before: the block was appended after the full row: one cell too long.
      const width = 3 + gutter(lineNumbers);
      const rows = screen("中a", 2, width, lineNumbers);
      expect(cells(stripAnsi(rows[0]!))).toBe(width);
      expect(stripAnsi(rows[0]!)).toBe(" 1 │中a".slice(gutter(lineNumbers) ? 0 : 4));
      expect(cursorCell(rows[0]!)).toEqual({ text: "a", at: gutter(lineNumbers) + 2 });
    });

    test(`${name}: plain ASCII at the right margin`, () => {
      const rows = screen("ab", 2, 2 + gutter(lineNumbers), lineNumbers);
      expect(cells(stripAnsi(rows[0]!))).toBe(2 + gutter(lineNumbers));
      expect(cursorCell(rows[0]!)).toEqual({ text: "b", at: gutter(lineNumbers) + 1 });
    });

    test(`${name}: a row that ends with a wide character: the block covers it whole`, () => {
      const rows = screen("a中", 2, 3 + gutter(lineNumbers), lineNumbers);
      expect(cells(stripAnsi(rows[0]!))).toBe(3 + gutter(lineNumbers));
      expect(cursorCell(rows[0]!)).toEqual({ text: "中", at: gutter(lineNumbers) + 1 });
    });
  }
});

describe("#379 — a character unit wider than its row", () => {
  // Found by PROBE/grader-pack.ts (round 4). The wrap, meeting a unit that
  // fits no row, fell back to its FIRST CODE POINT and went on after that
  // one: a unit of two code points was cut in two, and its second half was
  // gone from the screen (`a` + U+1100 + `가` + `z` in rows of three cells
  // showed `a`, then `ᄀ` alone under the cursor, then `z`).
  //
  // THE RULES: a unit is never cut, and a row is never longer than the
  // width. A unit wider than its row cannot satisfy both and be shown; it
  // has a row of its own, where it is clipped (as a plain wide character in
  // a one-cell row always was — main's answer), and the text goes on after
  // the WHOLE unit. The cursor on it shows on that row's blank.
  // (Shown overflowing its row, or a visible mark in its place, would be
  // another design: FOR THE USER.)
  const strip = (row: string): string => stripAnsi(row);
  const cursor = (row: string): string | undefined => CURSOR_CELL.exec(row)?.[1];
  const UNIT = "ᄀ가"; // LEADING JAMO + a precomposed syllable: one unit of four cells

  test("one unit, four cells: in rows of four it has its row, whole", () => {
    expect([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(`a${UNIT}z`)].map(p => p.segment)).toEqual(["a", UNIT, "z"]);
    expect(Bun.stringWidth(UNIT)).toBe(4);
    const rows = screen(`a${UNIT}z`, 99, 4, false);
    expect(rows.slice(0, 2).map(row => strip(row!))).toEqual(["a   ", UNIT]);
  });

  test("in rows of three: never cut, the row stays three cells, and the text goes on after the whole unit", () => {
    const rows = screen(`a${UNIT}z`, 99, 3, false);
    expect(rows.slice(0, 3).map(row => strip(row!))).toEqual(["a  ", "   ", "z  "]);
    for (const row of rows.slice(0, 3)) expect(Bun.stringWidth(strip(row!))).toBe(3);
    // The unit's row is one row: what follows is not pushed or lost.
    expect(strip(rows[3]!)).toBe("sec");
  });

  test("with line numbers: the same, the continuation gutter on the unit's row", () => {
    const rows = screen(`a${UNIT}z`, 99, 3 + gutter(true), true);
    // `  ~ ` is the continuation gutter (four cells); then three of padding.
    expect(rows.slice(0, 3).map(row => strip(row!))).toEqual([" 1 │a  ", "  ~    ", "  ~ z  "]);
    for (const row of rows.slice(0, 3)) expect(Bun.stringWidth(strip(row!))).toBe(7);
  });

  test("the cursor on that unit: on the blank of its row; never on half of it", () => {
    for (const column of [1, 2]) {
      const rows = screen(`a${UNIT}z`, column, 3, false);
      expect(cursor(rows[0]!)).toBeUndefined();
      expect(cursor(rows[1]!)).toBe(" ");
      expect(strip(rows[1]!)).not.toContain("ᄀ");
      expect(strip(rows[2]!)).toBe("z  ");
    }
    // The character after it.
    const rows = screen(`a${UNIT}z`, 3, 3, false);
    expect(cursor(rows[1]!)).toBeUndefined();
    expect(cursor(rows[2]!)).toBe("z");
  });

  test("the hardware cursor under wrap: the unit's row and cell", () => {
    expect(getWrappedCursorRow(screenState(`a${UNIT}z`, 1), 6, 3)).toBe(1);
    expect(getWrappedCursorColumn(screenState(`a${UNIT}z`, 1), 3)).toBe(0);
    expect(getWrappedCursorRow(screenState(`a${UNIT}z`, 3), 6, 3)).toBe(2);
  });

  test("kept: a plain wide character in a row of one cell — clipped, and the text goes on", () => {
    const rows = screen("中x", 0, 1, false);
    expect(rows.slice(0, 2).map(row => strip(row!))).toEqual([" ", "x"]);
    const family = screen("\u{1F468}\u200D\u{1F469}x", 0, 1, false);
    expect(family.slice(0, 2).map(row => strip(row!))).toEqual([" ", "x"]);
  });

  test("the clipped row is padded: it was emitted empty, with the cursor elsewhere", () => {
    // Before (on main too, for any character too wide for its row): the row
    // had no padding at all — zero cells without a gutter, the gutter alone
    // with one — and the client drew the line under it short.
    for (const [line, width, lineNumbers] of [["中中x", 1, false], ["中中x", 1, true], [`a${UNIT}z`, 3, false], [`a${UNIT}z`, 3, true]] as const) {
      const rows = screen(line, 99, width + gutter(lineNumbers), lineNumbers);
      for (const row of rows.slice(0, rows.length - 1)) expect(Bun.stringWidth(strip(row!)), `${JSON.stringify(line)} width ${width}`).toBe(width + gutter(lineNumbers));
    }
  });
});
