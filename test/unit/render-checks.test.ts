/**
 * @file render-checks.test.ts
 * @description #379 — the checks of the acceptance matrix, tested on broken rows.
 *
 * A check that passes a wrong row proves nothing. Each test here takes a
 * screen the renderer draws correctly, breaks it in ONE way, and asks the
 * checks (test/helpers/row-defects.ts) to name the defect. The tests were
 * written against the checks of grading round 1, which let most of these
 * through: a screen with no cursor at all, a cursor on the wrong unit, a
 * mark apart from its base away from the cursor, an unfinished escape
 * sequence, a `~` row of the wrong width.
 */
import { describe, expect, test } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";
import { scanScreen, stripAnsi, type Defect } from "../helpers/row-defects.ts";

const WIDTH = 20;
const BLOCK = "\x1b[38;5;16m\x1b[48;5;231m";

function screen(line: string, column: number, lineNumbers = false): string[] {
  const state = {
    currentBuffer: TextBufferImpl.create(line + "\nsecond"),
    cursorPosition: { line: 0, column },
    mode: "normal", statusMessage: "", viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: lineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental", activeMinorModes: [],
  } as unknown as EditorState;
  return renderBufferLines(state, WIDTH, 6);
}

/** The defects the checks name on a screen, without the row suffix. */
function defectsOf(rows: string[], line: string, column: number): string[] {
  return scanScreen(rows, WIDTH, { line, column }, false).map(d => d.kind.replace(/ \(row \d+\)$/, ""));
}
const kindOf = (rows: string[], line: string, column: number): Defect[] => scanScreen(rows, WIDTH, { line, column }, false);

/** The row without its cursor block: the cell shows its character, plain. */
const withoutCursor = (row: string): string => row.replace(/\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/g, "$1");
/** The row with a cursor block painted around the character that is at CELL
 *  of its plain text (a wide character owns two cells: CELL may be either). */
function blockAt(row: string, cell: number): string {
  const plain = stripAnsi(row);
  const characters = Array.from(plain);
  let index = 0; // the character at CELL
  let start = 0; // the cell it starts at
  while (index < characters.length && start + Bun.stringWidth(characters[index]!) <= cell) {
    start += Bun.stringWidth(characters[index]!);
    index++;
  }
  const before = characters.slice(0, index).join("");
  const unit = characters[index] ?? "";
  return before + BLOCK + unit + "\x1b[0m" + plain.slice(before.length + unit.length);
}

describe("#379 — the checks on a correct screen", () => {
  test("a screen the renderer draws correctly has no defect", () => {
    expect(defectsOf(screen("x😀y", 1), "x😀y", 1)).toEqual([]);
    expect(defectsOf(screen("ab《cd", 3, true), "ab《cd", 3)).toEqual([]);
  });
});

describe("#379 — the checks on a screen with no cursor", () => {
  test("a screen without any cursor block is a defect", () => {
    const rows = screen("x😀y", 1).map(withoutCursor);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D3 no cursor block on the screen");
  });

  test("a screen with two cursor blocks is a defect", () => {
    const rows = screen("x😀y", 1);
    rows[2] = blockAt(rows[2]!, 1);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D3 two cursor blocks on the screen");
  });
});

describe("#379 — the checks on a cursor at the wrong place", () => {
  test("the block is on another cell of the row", () => {
    const rows = screen("x😀y", 3).map(withoutCursor);
    rows[0] = blockAt(rows[0]!, 0);
    expect(defectsOf(rows, "x😀y", 3)).toContain("D3 the cursor block is at row 0 cell 0, not row 0 cell 3");
  });

  test("the block is on the wrong unit: a complete character, but not the one at the column", () => {
    // Column 1 of x😀y is the emoji; the block is on y.
    const rows = screen("x😀y", 1).map(withoutCursor);
    rows[0] = blockAt(rows[0]!, 3);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D3 the cursor block is at row 0 cell 3, not row 0 cell 1");
  });

  test("the block holds one half of what it should: the mark is missing from the unit", () => {
    // Column 0 of e+mark x: the block must hold e AND its mark.
    const rows = screen("éx", 0);
    rows[0] = rows[0]!.replace(/(\x1b\[38;5;16m\x1b\[48;5;231m)e\x1b\[0m/u, "$1e\x1b[0m").replace(/́/u, "");
    expect(defectsOf(rows, "éx", 0)).toContain("D3 the cursor block holds `e`, not `é`");
  });

  test("with line numbers the gutter is part of the cell", () => {
    const rows = screen("x😀y", 3, true).map(withoutCursor);
    rows[0] = blockAt(rows[0]!, 0);
    expect(defectsOf(rows, "x😀y", 3)).toContain("D3 the cursor block is at row 0 cell 0, not row 0 cell 7");
  });
});

describe("#379 — the checks on broken text", () => {
  test("a combining mark apart from its base, away from the cursor", () => {
    const rows = screen("éx", 2).map(withoutCursor);
    rows[0] = "e ́x" + " ".repeat(17) + BLOCK + " \x1b[0m";
    expect(defectsOf(rows, "éx", 2)).toContain("D6 a combining mark apart from its base");
  });

  test("the row does not show the line the buffer holds: a character is missing", () => {
    const rows = screen("ab《cd", 3).map(withoutCursor);
    rows[0] = "abcd" + " ".repeat(16);
    expect(defectsOf(rows, "ab《cd", 3)).toContain("D7 the row shows `abcd`, not the line `ab《cd`");
  });

  test("the row shows a whole character at the wrong place", () => {
    const rows = screen("ab《cd", 3).map(withoutCursor);
    rows[0] = "a《bcd" + " ".repeat(15);
    expect(defectsOf(rows, "ab《cd", 3)).toContain("D7 the row shows `a《bcd`, not the line `ab《cd`");
  });
});

describe("#379 — the checks on broken escape sequences", () => {
  test("an unfinished colour code (no final letter) at the end of a row", () => {
    const rows = screen("x😀y", 1);
    rows[1] = stripAnsi(rows[1]!) + "\x1b[38;5";
    expect(defectsOf(rows, "x😀y", 1)).toContain("D2 an escape sequence that is not complete");
  });

  test("a colour code cut in the middle, the rest of the row printed after it", () => {
    // `ESC[38;5` and then text: the terminal would take the next letter as
    // the end of the code. The renderer writes only `m`-codes.
    const rows = screen("x😀y", 1);
    rows[1] = "\x1b[38;5" + stripAnsi(rows[1]!);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D2 an escape sequence the renderer does not write");
  });

  test("a lone ESC", () => {
    const rows = screen("x😀y", 1);
    rows[1] = "\x1b" + stripAnsi(rows[1]!);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D2 an escape sequence that is not complete");
  });

  test("an unfinished title sequence (OSC without its end)", () => {
    const rows = screen("x😀y", 1);
    rows[1] = "\x1b]0;title" + stripAnsi(rows[1]!);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D2 an escape sequence that is not complete");
  });

  test("a complete title sequence (OSC ended by BEL or ESC \\) is not a defect", () => {
    const rows = screen("x😀y", 1);
    const plain = stripAnsi(rows[1]!);
    rows[1] = "\x1b]0;title\x07" + plain.slice(0, 6) + "\x1b]0;t\x1b\\" + plain.slice(6);
    expect(defectsOf(rows, "x😀y", 1).filter(k => k.startsWith("D2"))).toEqual([]);
  });
});

describe("#379 — the checks on a wrong width", () => {
  test("a `~` row that is not the width", () => {
    const rows = screen("x😀y", 1);
    const at = rows.findIndex(row => stripAnsi(row).includes("~"));
    expect(at).toBeGreaterThan(0);
    rows[at] = "~";
    expect(defectsOf(rows, "x😀y", 1)).toContain(`D4 the row is 1 cells, not ${WIDTH}`);
  });

  test("a row before the status line that is one cell short", () => {
    const rows = screen("x😀y", 1);
    rows[1] = stripAnsi(rows[1]!).slice(0, 5);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D4 the row is 5 cells, not 20");
  });

  test("the status line is not measured against the content width", () => {
    const rows = screen("x😀y", 1);
    rows[rows.length - 1] = "status";
    expect(defectsOf(rows, "x😀y", 1).filter(k => k.startsWith("D4"))).toEqual([]);
  });
});

describe("#379 — the report of a defect", () => {
  test("says which row, and shows the row", () => {
    const rows = screen("x😀y", 1);
    rows[2] = "\x1b[38;5";
    const defects = kindOf(rows, "x😀y", 1).filter(d => d.kind.startsWith("D2"));
    expect(defects.map(d => d.kind)).toEqual(["D2 an escape sequence that is not complete (row 2)"]);
    const defect = defects[0];
    expect(defect?.row).toBe(2);
    expect(defect?.family).toBe("A");
    expect(defect?.text).toContain("ESC[38;5");
  });
});
