/**
 * @file render-width-paths.test.ts
 * @description #379 member 9 — one width function: the four render paths that
 *   still counted string length (grading round 1, finding 2).
 *
 * THE RULE: a row is measured in CELLS, by the render layer's one width
 * function, wherever a width decides what is shown — the command line
 * (src/frontend/render/command-input.ts), the status line
 * (status-line.ts), the which-key overlay (which-key-overlay.ts) and
 * Steep's markdown table (src/steep/oolong/table.ts). A wide character took
 * one "cell" there, so a row grew past the terminal's width and columns
 * did not line up.
 *
 * PLAIN ASCII: the first tests of each part hold the output of main's own
 * sources (c0517dd6) for the same input, pasted from a run of those sources;
 * the rows must be exactly that, byte for byte.
 */
import { describe, expect, test } from "bun:test";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { renderCommandInput } from "../../src/frontend/render/command-input.ts";
import { renderStatusLine } from "../../src/frontend/render/status-line.ts";
import { computeWhichKeyPopup, renderWhichKeyOverlay } from "../../src/frontend/render/which-key-overlay.ts";
import { formatTable, padCell } from "../../src/steep/oolong/table.ts";

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const cells = (text: string): number => Bun.stringWidth(text);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function state(overrides: object): EditorState {
  return {
    mode: "normal", commandLine: "", mxCommand: "", currentFilename: "test.tlisp", currentMajorMode: "fundamental",
    activeMinorModes: [], cursorPosition: { line: 4, column: 7 }, ...overrides,
  } as unknown as EditorState;
}
const commandLine = (line: string, width: number): string => renderCommandInput(state({ mode: "command", commandLine: line }), width);

describe("#379 member 9 — the command line", () => {
  test("plain ASCII: the rows of main, byte for byte", () => {
    expect(commandLine("q", 10)).toBe("\x1b[38;5;231m:q       \x1b[0m\x1b[38;5;16m\x1b[48;5;231m \x1b[0m");
    expect(commandLine("w file", 12)).toBe("\x1b[38;5;231m:w file    \x1b[0m\x1b[38;5;16m\x1b[48;5;231m \x1b[0m");
    expect(commandLine("quit-all-now", 8)).toBe("\x1b[38;5;231m:quit-a\x1b[0m\x1b[38;5;16m\x1b[48;5;231m \x1b[0m");
    expect(renderCommandInput(state({ mode: "mx", mxCommand: "buf" }), 10)).toBe("\x1b[38;5;231mM-x buf  \x1b[0m\x1b[38;5;16m\x1b[48;5;231m \x1b[0m");
  });

  test("wide characters: the row is the terminal's width in cells", () => {
    // Before: 4 characters were under 5, so nothing was cut and the row was 8 cells.
    // The budget is 4 cells: `:` and one 中; the second 中 needs two more.
    const row = commandLine("中中中", 5);
    expect(stripAnsi(row)).toBe(":中  ");
    expect(cells(stripAnsi(row))).toBe(5);
    expect(cells(stripAnsi(renderCommandInput(state({ mode: "mx", mxCommand: "中" }), 8)))).toBe(8);
  });

  test("an emoji at the cut is left out whole, never split", () => {
    // Before: slice(0, 4) cut inside the pair.
    const row = commandLine("ab😀c", 5);
    expect(row).not.toMatch(LONE_SURROGATE);
    expect(stripAnsi(row)).toBe(":ab  ");
    // A wide character that fits the budget exactly is kept.
    expect(stripAnsi(commandLine("ab中", 6))).toBe(":ab中 ");
  });

  test("a width of one cell holds the cursor's cell only", () => {
    expect(cells(stripAnsi(commandLine("quit", 1)))).toBe(1);
  });
});

describe("#379 member 9 — the status line", () => {
  test("plain ASCII: the rows of main, byte for byte", () => {
    expect(renderStatusLine(state({}), 60)).toBe("\x1b[48;5;21m\x1b[1m\x1b[38;5;46m--NORMAL--\x1b[0m          \x1b[38;5;231mtest.tlisp\x1b[0m           \x1b[38;5;231mL5 C8\x1b[0m\x1b[38;5;51m [fundamental]\x1b[0m\x1b[0m");
    expect(renderStatusLine(state({ currentFilename: "/a/very-long-file-name-here.tlisp" }), 40)).toBe("\x1b[48;5;21m\x1b[1m\x1b[38;5;46m--NORMAL--\x1b[0m\x1b[38;5;231mvery-lon...\x1b[0m\x1b[38;5;231mL5 C8\x1b[0m\x1b[38;5;51m [fundamental]\x1b[0m\x1b[0m");
    expect(renderStatusLine(state({ currentFilename: undefined, currentBufferName: "*scratch*", mode: "insert" }), 60)).toBe("\x1b[48;5;21m\x1b[1m\x1b[38;5;226m--INSERT--\x1b[0m           \x1b[38;5;231m*scratch*\x1b[0m           \x1b[38;5;231mL5 C8\x1b[0m\x1b[38;5;51m [fundamental]\x1b[0m\x1b[0m");
  });

  test("a file name with wide characters fits where its cells fit, and the row is the width", () => {
    // 中中.txt is 8 cells in 11 free cells. Before: counted as 6, padded with 3
    // and 2, then drawn 2 cells wider than that: 42 cells.
    const row = renderStatusLine(state({ currentFilename: "/notes/中中.txt" }), 40);
    expect(cells(stripAnsi(row))).toBe(40);
    expect(stripAnsi(row)).toBe("--NORMAL-- 中中.txt  L5 C8 [fundamental]");
  });

  test("a file name too wide is cut between characters, and the row is still the width", () => {
    // 15 free cells: 12 for the name, three dots. Before: 12 CHARACTERS of 中
    // were put in — 24 cells — and the row was 56 cells.
    const row = renderStatusLine(state({ currentFilename: "中".repeat(30) }), 44);
    expect(cells(stripAnsi(row))).toBe(44);
    expect(stripAnsi(row)).toContain("中".repeat(6) + "...");
    expect(row).not.toMatch(LONE_SURROGATE);
    // ASCII: 12 letters and the dots, as before.
    expect(stripAnsi(renderStatusLine(state({ currentFilename: "x".repeat(30) }), 44))).toContain("x".repeat(12) + "...");
    // A name that fits exactly is shown whole, with no dot.
    const exact = renderStatusLine(state({ currentFilename: "x".repeat(15) }), 44);
    expect(cells(stripAnsi(exact))).toBe(44);
    expect(stripAnsi(exact)).toContain("x".repeat(15));
  });
});

describe("#379 member 9 — the which-key overlay", () => {
  const BINDINGS = [
    { key: "z", command: "(zz)", mode: "normal" },
    { key: "z a", command: "zap", mode: "normal" },
    { key: "z b", command: "buffer-switch", mode: "normal", documentation: "switch" },
    { key: "z c", command: "copy", mode: "normal" },
  ];

  test("plain ASCII: the visible rows of main, and every row exactly the width", () => {
    const popup = computeWhichKeyPopup(BINDINGS, "z", 40, 10, "z — test");
    expect(popup.rows.map(r => r.map(e => [e.key, e.command]))).toEqual([[["z", "zz"], ["a", "zap"]], [["b", "buffer-switch"], ["c", "copy"]]]);
    const lines = renderWhichKeyOverlay(popup, 40);
    expect(lines.map(stripAnsi)).toEqual(["z — test                                ", "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500", "z : zz             a : zap              ", "b : buffer-switch  c : copy             "]);
    for (const line of lines) expect(cells(stripAnsi(line))).toBe(40);
  });

  test("a header with a wide character: the row is the width", () => {
    // Before: the label counted 1 cell and 39 spaces were added: 41 cells.
    const lines = renderWhichKeyOverlay({ prefixLabel: "《", rows: [], height: 0 }, 40);
    expect(lines.map(l => cells(stripAnsi(l)))).toEqual([40, 40]);
    expect(stripAnsi(lines[0]!).startsWith("《")).toBe(true);
  });

  test("a wide key is padded in cells: a 2-cell key and a 2-letter key give the same layout", () => {
    const lines = (key: string): string[] => renderWhichKeyOverlay({
      prefixLabel: "SPC", height: 1,
      rows: [[{ key, command: "x" }, { key: "b", command: "buffer-switch" }]],
    }, 40);
    // The cell of the n-th `: ` of a row.
    const colons = (line: string): number[] => {
      const plain = stripAnsi(line); const out: number[] = []; let from = 0;
      for (let n = 0; n < 2; n++) { const at = plain.indexOf(":", from); out.push(cells(plain.slice(0, at))); from = at + 1; }
      return out;
    };
    const wide = lines("《")[2]!;
    const reference = lines("ab")[2]!;
    for (const line of lines("《")) expect(cells(stripAnsi(line))).toBe(40);
    expect(colons(wide)).toEqual(colons(reference));
    // Before: 《 was padded as a 1-cell key and the row was 41 cells.
    expect(colons(wide)).toEqual([3, 23]);
    expect(stripAnsi(wide).startsWith("《 : x")).toBe(true);
    expect(stripAnsi(reference).startsWith("ab : x")).toBe(true);
  });

  test("the number of columns is chosen in cells", () => {
    // Two keys of 2 cells each: a column is 5 + 2 + 1 + 2 = 10 cells, so a
    // width of 20 holds ONE. Before: a column was counted as 8 cells: two.
    const popup = computeWhichKeyPopup([
      { key: "SPC 中中", command: "c", mode: "normal" },
      { key: "SPC 中b", command: "c", mode: "normal" },
    ], "SPC", 20, 10);
    expect(popup.rows).toHaveLength(2);
  });
});

describe("#379 member 9 — Steep's markdown table", () => {
  const cell = (value: string) => ({ type: "tableCell", children: [{ type: "text", value }] });
  const table = (cellsOf: string[][]): Parameters<typeof formatTable>[0] =>
    ({ type: "table", align: [], children: cellsOf.map(row => ({ type: "tableRow", children: row.map(cell) })) }) as unknown as Parameters<typeof formatTable>[0];

  test("plain ASCII: the answer of main", () => {
    expect(JSON.stringify(formatTable(table([["A", "B"], ["hello", "1"]])))).toBe("{\"rows\":[[\"A\",\"B\"],[\"hello\",\"1\"]],\"colWidths\":[5,3],\"align\":[null,null],\"separator\":\"| ----- | --- |\"}");
    expect(JSON.stringify([padCell("hi", 6, null), padCell("hi", 6, "right"), padCell("hi", 6, "center")])).toBe("[\"hi    \",\"    hi\",\"  hi  \"]");
  });

  test("a column's width is the widest cell in cells", () => {
    // Before: 中中 counted 2, and the column was made 3 wide for a 4-cell `abcd`.
    expect(formatTable(table([["中中", "abcd"], ["x", "y"]])).colWidths).toEqual([4, 4]);
  });

  test("padding is counted in cells, for each alignment", () => {
    expect(cells(padCell("中中", 4, null))).toBe(4);
    expect(padCell("中中", 4, null)).toBe("中中");
    expect(padCell("中中", 6, "right")).toBe("  中中");
    expect(padCell("中中", 7, "center")).toBe(" 中中  ");
    expect(padCell("中中", 2, null)).toBe("中中"); // a cell wider than its column is not cut
  });

  test("styled text is measured by what is visible", () => {
    expect(cells(stripAnsi(padCell("\x1b[1mab\x1b[0m", 5, null)))).toBe(5);
  });
});
