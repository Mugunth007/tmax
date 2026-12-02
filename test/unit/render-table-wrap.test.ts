/**
 * @file render-table-wrap.test.ts
 * @description SPEC-417 — with word wrap on, every row of a pipe table that
 *   is wider than the window breaks after the SAME cell; a row breaks only
 *   at a cell edge (before the pipe that separates two cells).
 *
 * THE RULES (the spec's completion criteria, each a test):
 *   C1  The header, the delimiter row and every data row break after the
 *       same cell; where the cells are equally wide, the pipes of the
 *       wrapped rows stand in the columns of the pipes above them.
 *   C2  No row of a table breaks inside a cell: the delimiter row (no
 *       space in a cell) and a row with no space in any cell included.
 *   C3  The break cells are the same for every row over any number of
 *       wrapped rows (30 columns at 76 and at 36).
 *   C4  Outside a table nothing changes: a paragraph, a path, a pipe line
 *       that is no table row, and a table of one row break as today (the
 *       rows are pinned from the code before the fix).
 *   C5  What exists stays: the cursor block and the hardware cursor on the
 *       same cell of a wrapped table row, the colours under wrap (#416),
 *       the wiki-link transform in a table row, and a stated limit (a cell
 *       wider than the window).
 *   C6  A table that fits the window is one row per line, as today.
 *
 * Line numbers are off in these screens, so the content width is the width
 * given and a row's text is the whole row.
 */
import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { renderBufferLines, getWrappedCursorRow, getWrappedCursorColumn } from "../../src/frontend/render/buffer-lines.ts";

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*m/g, "");
const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/;
const cursorCell = (row: string): { text: string; at: number } | undefined => {
  const m = CURSOR_CELL.exec(row);
  return m ? { text: m[1]!, at: stripAnsi(row.slice(0, m.index)).length } : undefined;
};
const pipeColumns = (row: string): number[] => [...row].map((ch, i) => (ch === "|" ? i : -1)).filter(i => i >= 0);

interface Opts { cursorLine?: number; column?: number; lineNumbers?: boolean; minorModes?: string[]; }

function makeState(content: string, filename: string, opts: Opts = {}): EditorState {
  return {
    currentBuffer: TextBufferImpl.create(content),
    cursorPosition: { line: opts.cursorLine ?? 0, column: opts.column ?? 0 },
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: opts.lineNumbers ?? false, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "",
    currentFilename: filename,
    currentMajorMode: "markdown",
    activeMinorModes: opts.minorModes ?? ["visual-line"],
  } as unknown as EditorState;
}

/** The screen of CONTENT, its rows without codes. The cursor is on line 0
 *  unless said (line 0 is where the window starts from). */
function screen(content: string, width: number, height: number, opts: Opts = {}): string[] {
  const state = makeState(content, "note.md", opts);
  return renderBufferLines(state, width, height).map(row => stripAnsi(row));
}

/** The rows of the text (no `~` filler, trailing blanks cut), and their count per line. */
function textRows(content: string, width: number, height: number, opts: Opts = {}): string[] {
  return screen(content, width, height, opts).map(row => row.trimEnd()).filter(row => row !== "~" && row !== "");
}

// ── fixtures ──────────────────────────────────────────────────────────────

/** The table of #417: 8 columns, every cell 13 characters wide. */
const cells13 = (make: (n: number) => string): string => Array.from({ length: 8 }, (_, i) => `| ${make(i + 1)}`.padEnd(13)).join("") + "|";
const HEADER = cells13(n => `Col ${n}`);                      // "| Col 1      | Col 2      | ... | Col 8      |"
const DELIMITER = "|" + Array.from({ length: 8 }, () => "------------").join("|") + "|";
const DATA = cells13(n => `r1c${n}-xxxxx`);                    // cells of 13, like the header
const TABLE = [HEADER, DELIMITER, DATA].join("\n");

/** A table of 30 columns, every cell 10 characters wide. */
const cells10 = (make: (n: number) => string): string => Array.from({ length: 30 }, (_, i) => `| ${make(i + 1)}`.padEnd(10)).join("") + "|";
const WIDE = [
  cells10(n => `C${String(n).padStart(2, "0")}`),              // "| C01       | C02       | ... | C30       |"
  "|" + Array.from({ length: 30 }, () => "---------").join("|") + "|",
  cells10(n => `r${String(n).padStart(2, "0")}xxxxx`),
].join("\n");

// ── C1 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C1 — every row of the table breaks after the same cell", () => {
  test("the table of #417 at a content width of 76: header, delimiter and data break after cell 5, each at its own pipe", () => {
    // Five cells of 13 end at 65; a sixth would end at 78, past 76.
    const rows = textRows(TABLE, 76, 8);
    expect(rows).toEqual([
      "| Col 1      | Col 2      | Col 3      | Col 4      | Col 5",
      "| Col 6      | Col 7      | Col 8      |",
      DELIMITER.slice(0, 65),                               // five cells
      DELIMITER.slice(65),                                  // three cells, each row starting with its pipe
      "| r1c1-xxxxx | r1c2-xxxxx | r1c3-xxxxx | r1c4-xxxxx | r1c5-xxxxx", // 13 wide like the header
      "| r1c6-xxxxx | r1c7-xxxxx | r1c8-xxxxx |",
    ]);
  });

  test("the pipes of the wrapped rows stand in the columns of the pipes above them", () => {
    const rows = textRows(TABLE, 76, 8);
    for (const first of [0, 2, 4]) {
      expect(pipeColumns(rows[first]!.trimEnd()), `row ${first}`).toEqual([0, 13, 26, 39, 52]);
      expect(pipeColumns(rows[first + 1]!.trimEnd()), `row ${first + 1}`).toEqual([0, 13, 26, 39]);
    }
    for (const row of rows.slice(0, 6)) expect(row.length).toBeLessThanOrEqual(76);
  });

  test("a table of one row breaks at its cells too (today its last row is a lone pipe)", () => {
    // Pipes at 0, 7, 14, 21: two cells end at 14, inside 16; three would end at 21.
    // The next row begins with the pipe of cell 3, so cells 3 and 4 end at 28
    // from 14: 14 cells; cell 5 would need 21.
    expect(textRows("| aaa | bbb | ccc | ddd | eee |", 16, 6)).toEqual(["| aaa | bbb", "| ccc | ddd", "| eee |"]);
  });

  test("a table row of one cell wider than the window has no cell edge to break at: it breaks as any text", () => {
    // Pinned from the code before the fix: the row has two pipes, so one
    // cell, and no edge but its own ends.
    expect(textRows("| only the two edge pieces |", 5, 8)).toEqual(["|", "only", "the", "two", "edge", "piece", "s |"]);
  });

  test("a data row that alone keeps a sixth cell gives it up to the table", () => {
    // Cells of 12 (`|r1c1-xxxxx `: no space after the pipe): six end at 72,
    // inside 76. Alone the row keeps six cells; under a header that keeps
    // five it breaks after five.
    const narrow = Array.from({ length: 8 }, (_, i) => `|r1c${i + 1}-xxxxx `).join("") + "|";
    const alone = textRows(narrow, 76, 4);
    expect(alone).toEqual([
      "|r1c1-xxxxx |r1c2-xxxxx |r1c3-xxxxx |r1c4-xxxxx |r1c5-xxxxx |r1c6-xxxxx",
      "|r1c7-xxxxx |r1c8-xxxxx |",
    ]);
    const inTable = textRows([HEADER, DELIMITER, narrow].join("\n"), 76, 8);
    expect(inTable[4]!.trimEnd().endsWith("|r1c5-xxxxx")).toBe(true);
    expect(inTable[5]).toBe("|r1c6-xxxxx |r1c7-xxxxx |r1c8-xxxxx |");
    // And the cursor in its sixth cell is on that second row (a cursor helper
    // that wrapped the row alone would put it on the first).
    const column = narrow.indexOf("r1c6");
    const state = makeState([HEADER, DELIMITER, narrow].join("\n"), "note.md", { cursorLine: 2, column });
    const screenRows = renderBufferLines(state, 76, 8);
    expect(getWrappedCursorRow(state, 8, 76)).toBe(5);
    expect(cursorCell(screenRows[5]!)).toEqual({ text: "r", at: 1 });
    expect(cursorCell(screenRows[4]!)).toBeUndefined();
  });
});

// ── C2 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C2 — no row of a table breaks inside a cell", () => {
  test("the delimiter row, which has no space in a cell, breaks at its pipes", () => {
    // Five cells end at 65; the rest of the line is three cells, 40 characters.
    // A row ends with a cell (`-`) or, the last one, with the line's pipe.
    const rows = textRows([HEADER, DELIMITER, DATA].join("\n"), 76, 8).slice(2, 4);
    expect(rows).toEqual([DELIMITER.slice(0, 65), DELIMITER.slice(65)]);
    expect(DELIMITER.slice(65).length).toBe(40);
  });

  test("a row with no space in any cell breaks at its pipes, like the header above it", () => {
    const head = "| h1         | h2         | h3         |";
    const solid = "|aaaaaaaaaaaaaaaa|bbbbbbbbbbbbbbbb|cccccccccccccccc|dddddddddddddddd|";
    // Two cells of the solid row end at 34, inside 40; three would end at 51.
    // The header breaks after the same cell, two, though three would fit it.
    const rows = textRows([head, solid].join("\n"), 40, 6);
    expect(rows).toEqual([
      "| h1         | h2",
      "| h3         |",
      "|aaaaaaaaaaaaaaaa|bbbbbbbbbbbbbbbb",
      "|cccccccccccccccc|dddddddddddddddd|",
    ]);
  });
});

// ── C3 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C3 — the same break cells over any number of wrapped rows", () => {
  for (const [width, perRow, count] of [[76, 7, 5], [36, 3, 10]] as const) {
    test(`30 columns at a content width of ${width}: ${count} wrapped rows, the pipes in the same columns on the header, the delimiter and the data`, () => {
      const rows = textRows(WIDE, width, 40);
      expect(rows.length).toBe(3 * count);
      const of = (line: number): string[] => rows.slice(line * count, (line + 1) * count);
      const header = of(0);
      for (const line of [1, 2]) {
        for (let r = 0; r < count; r++) {
          expect(pipeColumns(of(line)[r]!.trimEnd()), `line ${line}, wrapped row ${r}`).toEqual(pipeColumns(header[r]!.trimEnd()));
        }
      }
      // The first wrapped row keeps its first cells (7 at 76, 3 at 36); the
      // pipe after the last of them begins the next row.
      expect(header[0]!.trimEnd().startsWith(perRow === 7 ? "| C01     | C02     | C03     | C04     |" : "| C01     | C02     | C03")).toBe(true);
      expect(header[0]!.trimEnd().endsWith(perRow === 7 ? "| C07" : "| C03")).toBe(true);
      // Every wrapped row after the first begins with the pipe of its first cell.
      for (const row of header.slice(1)) expect(row.trimEnd().startsWith("|")).toBe(true);
      // The last wrapped row holds what is left: cells 29 and 30 at 7 per row, 28 to 30 at 3.
      const last = header[count - 1]!.trimEnd();
      expect(last).toBe(perRow === 7 ? "| C29     | C30     |" : "| C28     | C29     | C30     |");
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(width);
    });
  }

  test("the pipes of the wrapped parts at 76: seven cells, their pipes at 0, 10 … 60, on every wrapped row; two cells on the last", () => {
    // The first row keeps cells 1 to 7: its pipes at 0, 10 … 60 (the pipe
    // after cell 7, at 70, begins the next row). A row that begins with
    // that pipe keeps cells 8 to 14 the same way.
    const rows = textRows(WIDE, 76, 40);
    expect(pipeColumns(rows[0]!.trimEnd())).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(pipeColumns(rows[1]!.trimEnd())).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(pipeColumns(rows[3]!.trimEnd())).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(pipeColumns(rows[4]!.trimEnd())).toEqual([0, 10, 20]); // the last row keeps its closing pipe
  });
});

// ── C4 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C4 — outside a table nothing changes", () => {
  // Pinned from the code before the fix (GRADE/417/evidence/probe-plain-rows.log).
  const pinned: [string, string, number, string[]][] = [
    ["a paragraph", "one two three four five six seven eight nine ten", 11, ["one two", "three four", "five six", "seven", "eight nine", "ten"]],
    ["a path without spaces", "/Users/mekael/Documents/programming/typescript/tmax/src/frontend/render/buffer-lines.ts", 20, ["/Users/mekael/Docume", "nts/programming/type", "script/tmax/src/fron", "tend/render/buffer-l", "ines.ts"]],
    ["a pipe line with no closing pipe", "| this line begins with a pipe but has no closing pipe at all", 20, ["| this line begins", "with a pipe but has", "no closing pipe at", "all"]],
  ];
  for (const [name, line, width, expected] of pinned) {
    test(`${name} breaks as it did before`, () => {
      expect(textRows(line, width, 12)).toEqual(expected);
    });
  }

  test("a line that is no table row ends the table: a row does not agree with a row on the other side of it", () => {
    // The header's sixth cell is 30 wide: its pipe is at 96. So under it a row
    // of 12-wide cells breaks after five (60), though alone six fit (72).
    const head = "| Col 1      | Col 2      | Col 3      | Col 4      | Col 5      | " + "w".repeat(29) + " | h7 | h8 |";
    const narrow = Array.from({ length: 8 }, (_, i) => `|r1c${i + 1}-xxxxx `).join("") + "|";
    const between = "not a table row at all, just a line of text between two tables";
    const rows = textRows([head, narrow, between, narrow].join("\n"), 76, 14);
    // under the header: after five
    expect(rows[2]!.trimEnd().endsWith("|r1c5-xxxxx")).toBe(true);
    expect(rows[3]).toBe("|r1c6-xxxxx |r1c7-xxxxx |r1c8-xxxxx |");
    // alone, below the plain line: after six
    const fourth = rows.findIndex((row, i) => i > 3 && row.startsWith("|r1c1-xxxxx"));
    expect(rows[fourth]!.trimEnd().endsWith("|r1c6-xxxxx")).toBe(true);
    expect(rows[fourth + 1]).toBe("|r1c7-xxxxx |r1c8-xxxxx |");
  });
});

// ── C5 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C5 — the cursor on a wrapped table row", () => {
  test("the block cursor and the hardware cursor are on the same cell: the first character of cell 6 is on the second wrapped row", () => {
    // Column 67 is the `r` of `r1c6-xxxxx` (five cells of 13, then `| `: the
    // pipe at 65, the space at 66).
    const state = makeState(TABLE, "note.md", { cursorLine: 2, column: 67 });
    expect(DATA.slice(67, 68)).toBe("r");
    const rows = renderBufferLines(state, 76, 8);
    const row = getWrappedCursorRow(state, 8, 76);
    const column = getWrappedCursorColumn(state, 76);
    expect([row, column]).toEqual([5, 2]);
    expect(cursorCell(rows[5]!)).toEqual({ text: "r", at: 2 });
    for (const other of [0, 1, 2, 3, 4, 6, 7]) expect(cursorCell(rows[other]!), `row ${other}`).toBeUndefined();
  });

  test("the block and the hardware cursor agree at every column of the three rows", () => {
    for (const [line, text] of [[0, HEADER], [1, DELIMITER], [2, DATA]] as const) {
      for (const column of [0, 1, 5, 12, 13, 30, 52, 60, 64, 65, 66, 70, 75, 90]) {
        const state = makeState(TABLE, "note.md", { cursorLine: line, column });
        const rows = renderBufferLines(state, 76, 8);
        const cursorRow = getWrappedCursorRow(state, 8, 76);
        expect(cursorRow, `line ${line}, column ${column}: the cursor's row is on the screen`).toBeGreaterThanOrEqual(0);
        expect(cursorRow).toBeLessThan(8);
        const where = cursorCell(rows[cursorRow] ?? "");
        expect(where, `line ${line}, column ${column}: no block on the cursor's row`).toBeDefined();
        expect(where!.at, `line ${line}, column ${column}`).toBe(getWrappedCursorColumn(state, 76));
        if (column < text.length) expect(where!.text, `line ${line}, column ${column}`).toBe(text.slice(column, column + 1));
      }
    }
  });

  test("with line numbers the cursor of a wrapped table row is on its row, behind the gutter", () => {
    const state = makeState(TABLE, "note.md", { cursorLine: 2, column: 67, lineNumbers: true });
    const width = 80; // the gutter takes 4: the content width is 76
    const rows = renderBufferLines(state, width, 8);
    expect(getWrappedCursorRow(state, 8, width)).toBe(5);
    expect(cursorCell(rows[5]!)).toEqual({ text: "r", at: 4 + 2 });
    expect(stripAnsi(rows[4]!).startsWith(" 3 │")).toBe(true);
    expect(stripAnsi(rows[5]!).startsWith("  ~ ")).toBe(true);
  });

  test("the cursor deep in a long table is on the screen: the top advance counts the rows the renderer draws", () => {
    // Twelve rows of eight cells of 13: three wrapped rows each at 40 (after
    // cells 3 and 6). The cursor is in the third wrapped row of the last
    // line, in a window of six rows: that row is the last on the screen.
    const row8 = (n: number): string => Array.from({ length: 8 }, (_, i) => `| r${n}c${i + 1}`.padEnd(13)).join("") + "|";
    const table = Array.from({ length: 12 }, (_, i) => row8(i + 1)).join("\n");
    const last = row8(12);
    const column = last.indexOf("r12c7"); // cell 7: the third wrapped row
    expect(column).toBeGreaterThan(0);
    const state = makeState(table, "note.md", { cursorLine: 11, column });
    const rows = renderBufferLines(state, 40, 6);
    expect(stripAnsi(rows[5]!).startsWith("| r12c7")).toBe(true);   // the last row of the window
    expect(stripAnsi(rows[4]!).startsWith("| r12c4")).toBe(true);
    // The row is `| r12c7…`: the pipe at 0, a space, the `r` at 2.
    expect(cursorCell(rows[5]!)).toEqual({ text: "r", at: 2 });
    expect(getWrappedCursorRow(state, 6, 40)).toBe(5);
    expect(getWrappedCursorColumn(state, 40)).toBe(2);
    // The window holds the three rows of the line before, then those of the
    // cursor's line.
    expect(stripAnsi(rows[0]!).startsWith("| r11c1")).toBe(true);
  });

  test("a short row of a table is two rows for the top advance too: the cursor in it stays on the screen", () => {
    // The wide row's fourth cell is 20 wide (its pipe at 62): the table breaks
    // after cell 3 at 40. The short row (20 characters) fits one row alone,
    // but breaks after cell 3 like the table: two rows. Eight lines, wide and
    // short in turn. The cursor is in the short row of the last pair: the
    // window holds that pair, four rows, the cursor on the fourth. A row
    // count that wrapped each short row as ONE row would count three rows
    // per pair, start the window a pair higher, and leave the cursor's row
    // below the window.
    const wide = "| aaaaaaaaaa | bbbbbbbbbb | cccccccccc | " + "x".repeat(20) + " | e |";
    const short = "| s | t | u | v | w |";
    const table = Array.from({ length: 4 }, () => `${wide}\n${short}`).join("\n");
    const column = short.indexOf("w");
    const state = makeState(table, "note.md", { cursorLine: 7, column });
    const rows = renderBufferLines(state, 40, 5);
    expect(stripAnsi(rows[0]!).startsWith("| aaaaaaaaaa")).toBe(true);
    expect(stripAnsi(rows[2]!).startsWith("| s | t | u")).toBe(true);
    expect(stripAnsi(rows[3]!).trimEnd()).toBe("| v | w |");
    expect(cursorCell(rows[3]!)).toEqual({ text: "w", at: 6 }); // `| v | w |`: the pipe, a space, v, a space, the pipe, a space, w
    expect(getWrappedCursorRow(state, 5, 40)).toBe(3);
    expect(getWrappedCursorColumn(state, 40)).toBe(6);
  });

  test("a table row keeps its colours on each of its wrapped rows", () => {
    const red = { fg: "#ff0000" } as const;
    const spans: HighlightSpan[][] = [[], [{ start: 0, end: DELIMITER.length, style: red }], []];
    const rows = renderBufferLines(makeState(TABLE, "note.md"), 76, 8, spans).slice(2, 4);
    const OPEN = "\x1b[38;2;255;0;0m";
    for (const row of rows) {
      expect(row.startsWith(OPEN), JSON.stringify(row)).toBe(true);
      expect(row.trimEnd().endsWith("\x1b[0m"), JSON.stringify(row)).toBe(true); // closed on its own row
    }
    expect(stripAnsi(rows[0]!).trimEnd().endsWith("-----------")).toBe(true);
  });
});

describe("SPEC-417 C5 — the wiki-link transform in a table row", () => {
  test("a row with a displayed link breaks with its table at the pipes", () => {
    const head = "| Name                  | Value                 | Third                 | Fourth                |";
    const row = "| see [[some-note]] here | a value in the cell   | third cell of the row | fourth cell of the row |";
    const rows = textRows([head, row].join("\n"), 60, 6, { minorModes: ["visual-line", "wiki-link-display"] });
    expect(rows.join("")).toContain("some-note");
    expect(rows.join("")).not.toContain("[[");
    // The pipes stand at 24, 48 and 72: 60 keeps two cells; three would end at 72.
    expect(rows[0]!.trimEnd().endsWith("| Value")).toBe(true);
    expect(rows[2]!.trimEnd().endsWith("| a value in the cell")).toBe(true);
    expect(rows[1]).toBe("| Third                 | Fourth                |");
    expect(rows[3]).toBe("| third cell of the row | fourth cell of the row |");
  });
});

describe("SPEC-417 — the stated limit: a cell wider than the window", () => {
  test("the wide cell is cut inside (no edge fits) and the row's other cells keep their edges; no row is too wide", () => {
    const table = ["| h1 | h2 |", `| ${"x".repeat(50)} | b |`].join("\n");
    const rows = textRows(table, 20, 8);
    // The wide row's first cell ends at 53: no edge of it fits. So the count
    // moves on by one cell, and the header breaks after cell 1 as well.
    expect(rows[0]).toBe("| h1");
    expect(rows[1]).toBe("| h2 |");
    expect(rows.length).toBeGreaterThan(4);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(20);
    expect(rows[rows.length - 1]).toBe("| b |");
  });
});

// ── C6 ────────────────────────────────────────────────────────────────────

describe("SPEC-417 C6 — a table that fits the window is drawn as today", () => {
  test("every row of a table narrower than the window is one row", () => {
    const table = ["| a | b |", "|---|---|", "| one | two |"].join("\n");
    expect(textRows(table, 40, 6)).toEqual(["| a | b |", "|---|---|", "| one | two |"]);
  });
});
