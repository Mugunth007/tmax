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
const GHOST = "gh";

interface Options { lineNumbers?: boolean; wrap?: boolean; width?: number; ghost?: boolean; lines?: number; highlight?: [number, number] }

/** The buffer the screens are drawn from: the line, then `lines - 1` more. */
const bufferText = (line: string, lines = 2): string => [line, ...Array.from({ length: lines - 1 }, (_, i) => `line ${i + 2}`)].join("\n");

/** The gutter a screen with line numbers must show, from the FIXTURE: its
 *  width follows the number of lines of the buffer (three cells for a number,
 *  one more when the numbers need two digits, and the separator). */
const gutterOf = (lines: number): { width: number; lineNumber: number } => ({ width: Math.max(3, String(lines).length + 1) + 1, lineNumber: 1 });

function screen(line: string, column: number, options: Options = {}): string[] {
  const lines = options.lines ?? 2;
  const state = {
    currentBuffer: TextBufferImpl.create(bufferText(line, lines)),
    cursorPosition: { line: 0, column },
    mode: "normal", statusMessage: "", viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: !!options.lineNumbers, relativeLineNumbers: false, wordWrap: !!options.wrap },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental",
    activeMinorModes: options.wrap ? ["visual-line"] : [],
  } as unknown as EditorState;
  if (options.ghost) {
    (state as { ghostText?: string }).ghostText = GHOST;
    (state as { ghostAnchor?: { line: number; column: number } }).ghostAnchor = { line: 0, column };
  }
  return renderBufferLines(state, options.width ?? WIDTH, 6, options.highlight ? [[{ start: options.highlight[0], end: options.highlight[1], style: { fg: "#56b6c2" } }]] : undefined);
}

/** What the checks are told the screen must show — from the fixture, never from the row. */
const expectationOf = (line: string, column: number, options: Options): Parameters<typeof scanScreen>[2] => ({
  line, column, ghost: options.ghost ? GHOST : undefined,
  gutter: options.lineNumbers ? gutterOf(options.lines ?? 2) : undefined,
});

/** The defects the checks name on a screen, without the row suffix. */
function defectsOf(rows: string[], line: string, column: number, options: Options = {}): string[] {
  return kindOf(rows, line, column, options).map(d => d.kind.replace(/ \(row \d+\)$/, ""));
}
const kindOf = (rows: string[], line: string, column: number, options: Options = {}): Defect[] =>
  scanScreen(rows, options.width ?? WIDTH, expectationOf(line, column, options), false);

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
    expect(defectsOf(screen("ab《cd", 3, { lineNumbers: true }), "ab《cd", 3, { lineNumbers: true })).toEqual([]);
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
    const rows = screen("x😀y", 3, { lineNumbers: true }).map(withoutCursor);
    rows[0] = blockAt(rows[0]!, 0);
    expect(defectsOf(rows, "x😀y", 3, { lineNumbers: true })).toContain("D3 the cursor block is at row 0 cell 0, not row 0 cell 7");
  });
});

describe("#379 — the checks on broken text", () => {
  test("a combining mark apart from its base, away from the cursor", () => {
    const rows = screen("éx", 2).map(withoutCursor);
    // The mark has moved onto a blank: the row does not show the line.
    rows[0] = "e ́x" + " ".repeat(17) + BLOCK + " \x1b[0m";
    expect(defectsOf(rows, "éx", 2)).toContain("D7 the row shows `e ́x`, not the line `éx`");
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

// ── grading round 2 ──────────────────────────────────────────────────────────
// Round 2 fed the checker two wrong screens it accepted: an EMPTY expected line
// (the cursor check was skipped), and `abcX ` for the line `abc` (the check
// took the longest matching start of the row and never looked at what came
// after it). With every wrong screen comes the correct one it must not report.

describe("#379 — the checks on an empty line", () => {
  test("a correct empty line: the block on the first blank", () => {
    expect(defectsOf(screen("", 0), "", 0)).toEqual([]);
    expect(defectsOf(screen("", 0, { lineNumbers: true }), "", 0, { lineNumbers: true })).toEqual([]);
  });

  test("the block on the second blank of an empty line is at the wrong cell", () => {
    const rows = screen("", 0);
    rows[0] = " " + BLOCK + " " + "\x1b[0m" + " ".repeat(18);
    expect(defectsOf(rows, "", 0)).toContain("D3 the cursor block is at row 0 cell 1, not row 0 cell 0");
  });

  test("no block at all on an empty line", () => {
    expect(defectsOf([" ".repeat(WIDTH), ...screen("", 0).slice(1)], "", 0)).toContain("D3 no cursor block on the screen");
  });
});

describe("#379 — the checks on a row that shows more than the line", () => {
  test("a correct row: the line, then padding", () => {
    expect(defectsOf(screen("abc", 0), "abc", 0)).toEqual([]);
    expect(defectsOf(screen("abc", 3), "abc", 3)).toEqual([]);
  });

  test("`abcX ` for the line `abc`: the text after the line is named", () => {
    const rows = screen("abc", 0);
    rows[0] = BLOCK + "a" + "\x1b[0m" + "bcX " + " ".repeat(15);
    expect(defectsOf(rows, "abc", 0)).toContain("D7 the row shows `abcX`, not the line `abc`");
  });

  test("the right width and the line at its start, a letter changed after it", () => {
    const rows = screen("ab《cd", 0);
    rows[0] = BLOCK + "a" + "\x1b[0m" + "b《cX" + " ".repeat(15);
    expect(defectsOf(rows, "ab《cd", 0)).toContain("D7 the row shows `ab《cX`, not the line `ab《cd`");
  });

  test("a wrapped continuation: extra text where the row's padding should be", () => {
    const options = { wrap: true, lineNumbers: true, width: 7 };
    const good = screen("ab 《cd", 0, options);
    expect(defectsOf(good, "ab 《cd", 0, options)).toEqual([]);
    // The line's rows: `ab ` | `《c` | `d  `. Put an X where the last row is blank after d.
    const last = good.findIndex(row => /[│~]\s*d\s*$/.test(stripAnsi(row)));
    expect(last).toBeGreaterThan(0);
    const broken = [...good];
    broken[last] = good[last]!.replace("d", "dX");
    expect(defectsOf(broken, "ab 《cd", 0, options)).toContain("D7 the row shows `ab 《cdX`, not the line `ab 《cd`");
    // And on the continuation row before it.
    const broken2 = [...good];
    broken2[last - 1] = good[last - 1]!.replace("《c", "《X");
    expect(defectsOf(broken2, "ab 《cd", 0, options).filter(k => k.startsWith("D7")).length).toBeGreaterThan(0);
  });

  test("a later line of the buffer is not padding and is not compared", () => {
    // `second` follows the line on the next row: no defect.
    expect(defectsOf(screen("ab", 2), "ab", 2)).toEqual([]);
  });
});

describe("#379 — the checks on correct screens of every row kind (controls)", () => {
  test("a line that ends with spaces keeps them", () => {
    expect(defectsOf(screen("ab ", 1), "ab ", 1)).toEqual([]);
    expect(defectsOf(screen("ab ", 3), "ab ", 3)).toEqual([]);
    expect(defectsOf(screen("a  b", 2), "a  b", 2)).toEqual([]);
  });

  test("a row that is exactly full, and the cursor at its end (rule 3)", () => {
    const line = "x".repeat(WIDTH);
    expect(defectsOf(screen(line, 0), line, 0)).toEqual([]);
    expect(defectsOf(screen(line, WIDTH), line, WIDTH)).toEqual([]);
    // With line numbers the gutter takes four cells: a wide character fills the last two.
    const wide = "x".repeat(WIDTH - 6) + "中";
    expect(defectsOf(screen(wide, WIDTH - 5, { lineNumbers: true }), wide, WIDTH - 5, { lineNumbers: true })).toEqual([]);
  });

  test("a wide unit at a wrap boundary, every column, with and without line numbers", () => {
    for (const lineNumbers of [false, true]) {
      const options = { wrap: true, lineNumbers, width: 7 };
      for (const line of ["ab《cd", "x😀y", "e\u0301x", "- 《", "ab e\u0301cd"]) {
        for (let column = 0; column <= line.length + 1; column++) {
          expect(defectsOf(screen(line, column, options), line, column, options), `${JSON.stringify(line)} col ${column} ln=${+lineNumbers}`).toEqual([]);
        }
      }
    }
  });

  test("with the ghost text, every column", () => {
    // (With line numbers the row holds 16 cells; the ghost and the cursor's
    // cell take three: a longer line is cut with dots — a row these checks
    // do not model.)
    for (const line of ["ab", "x😀y", "ab《cd", "e\u0301x", "xxxxxxxxxxxxx"]) {
      for (const lineNumbers of [false, true]) {
        for (let column = 0; column <= line.length + 1; column++) {
          expect(defectsOf(screen(line, column, { ghost: true, lineNumbers }), line, column, { ghost: true, lineNumbers }), `${JSON.stringify(line)} col ${column}`).toEqual([]);
        }
      }
    }
  });

  test("a column past the end of the line: the blanks between the line's end and the column's cell; nothing further", () => {
    expect(defectsOf(screen("ab", 3), "ab", 3)).toEqual([]);
    const rows = screen("ab", 3).map(withoutCursor);
    rows[0] = blockAt(rows[0]!, 4);
    expect(defectsOf(rows, "ab", 3)).toContain("D3 the cursor block is at row 0 cell 4, not row 0 cell 2, or anywhere up to row 0 cell 3");
  });
});

describe("#379 — the checks on wrong screens of other kinds (round 2)", () => {
  test("a wide character moved one cell", () => {
    const rows = screen("ab《cd", 3).map(withoutCursor);
    rows[0] = "ab 《cd" + " ".repeat(14);
    expect(defectsOf(rows, "ab《cd", 3)).toContain("D7 the row shows `ab 《cd`, not the line `ab《cd`");
  });

  test("a complete emoji at the wrong place", () => {
    const rows = screen("x😀y", 1).map(withoutCursor);
    rows[0] = "xy😀" + " ".repeat(16);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D7 the row shows `xy😀`, not the line `x😀y`");
  });

  test("no cursor on a wrapped line", () => {
    const options = { wrap: true, lineNumbers: true, width: 7 };
    const rows = screen("ab 《cd", 4, options).map(withoutCursor);
    expect(defectsOf(rows, "ab 《cd", 4, options)).toContain("D3 no cursor block on the screen");
  });

  test("a `~` row one cell too long", () => {
    const rows = screen("x😀y", 1);
    const at = rows.findIndex(row => stripAnsi(row).startsWith("~"));
    rows[at] += " ";
    expect(defectsOf(rows, "x😀y", 1)).toContain(`D4 the row is ${WIDTH + 1} cells, not ${WIDTH}`);
  });

  test("two cursors on two different rows", () => {
    const rows = screen("x😀y", 1);
    rows[2] = blockAt(rows[2]!, 0);
    expect(defectsOf(rows, "x😀y", 1)).toContain("D3 two cursor blocks on the screen");
  });
});

describe("#379 — the checks on an empty line that shows something (round 3)", () => {
  // Round 3: a width-5 screen — a correctly styled cursor blank, then `abc ` —
  // was accepted for an empty expected line: the check returned before it had
  // looked at the rest of the row.
  const EMPTY_WIDTH = 5;
  const blockBlank = (after: string): string => BLOCK + " " + "\x1b[0m" + after;

  test("the cursor's blank, then text: the row is not padding", () => {
    const rows = screen("", 0, { width: EMPTY_WIDTH });
    rows[0] = blockBlank("abc ");
    expect(defectsOf(rows, "", 0, { width: EMPTY_WIDTH })).toContain("D7 the row shows ` abc`, not the line ``");
  });

  test("a letter at each other cell of the row", () => {
    for (let cell = 1; cell < EMPTY_WIDTH; cell++) {
      const rows = screen("", 0, { width: EMPTY_WIDTH });
      rows[0] = BLOCK + " " + "\x1b[0m" + " ".repeat(cell - 1) + "X" + " ".repeat(EMPTY_WIDTH - cell - 1);
      // The row is named as it is: the cursor's blank, then the blanks, then the letter.
      expect(defectsOf(rows, "", 0, { width: EMPTY_WIDTH }), `cell ${cell}`).toContain(`D7 the row shows \`${" ".repeat(cell)}X\`, not the line \`\``);
    }
  });

  test("controls: an empty row is padding, with line numbers, with the ghost, with a later buffer line", () => {
    for (const lineNumbers of [false, true]) {
      expect(defectsOf(screen("", 0, { width: EMPTY_WIDTH, lineNumbers }), "", 0, { width: EMPTY_WIDTH, lineNumbers })).toEqual([]);
      // The ghost sits before the cursor's blank.
      expect(defectsOf(screen("", 0, { width: EMPTY_WIDTH, ghost: true }), "", 0, { width: EMPTY_WIDTH, ghost: true })).toEqual([]);
    }
    // The block itself is not text: it is the cursor on the first blank.
    expect(defectsOf(screen("", 0, { width: EMPTY_WIDTH }), "", 0, { width: EMPTY_WIDTH })).toEqual([]);
  });
});

// ── grading round 4 ──────────────────────────────────────────────────────────
// Round 4: the checker read the gutter off the row it was checking, so a row
// with an invented gutter (` 9 │` where ` 1 │` belongs, or any gutter where
// none should be) passed. The expectation now says what gutter the screen
// must show, from the fixture: its width and the cursor's line number.

describe("#379 — the checks on a wrong gutter", () => {
  test("no line numbers expected: an invented gutter on an empty line, and on `abc`", () => {
    let rows = screen("", 0, { width: 9 });
    rows[0] = " 9 │" + BLOCK + " " + "\x1b[0m" + "    ";
    expect(defectsOf(rows, "", 0, { width: 9 })).toContain("D7 the row shows ` 9 │`, not the line ``");
    rows = screen("abc", 0, { width: 9 });
    rows[0] = " 9 │" + BLOCK + "a" + "\x1b[0m" + "bc    ";
    expect(defectsOf(rows, "abc", 0, { width: 9 })).toContain("D7 the row shows ` 9 │abc`, not the line `abc`");
  });

  /** The row after its gutter's bar — the styles and the cursor kept. */
  const afterBar = (row: string): string => row.slice(row.indexOf("│") + 1);

  test("line numbers expected: the wrong number", () => {
    const rows = screen("abc", 0, { width: 9, lineNumbers: true });
    expect(stripAnsi(rows[0]!).startsWith(" 1 │")).toBe(true);
    rows[0] = " 9 │" + afterBar(rows[0]!);
    expect(defectsOf(rows, "abc", 0, { width: 9, lineNumbers: true })).toContain("D8 the row shows the gutter ` 9 │`, not ` 1 │`");
  });

  test("line numbers expected: no gutter at all, the cursor kept", () => {
    const rows = screen("abc", 0, { width: 9, lineNumbers: true });
    rows[0] = afterBar(rows[0]!);
    expect(stripAnsi(rows[0]!).startsWith("\x1b")).toBe(false);
    expect(defectsOf(rows, "abc", 0, { width: 9, lineNumbers: true })).toContain("D8 the row shows no gutter; ` 1 │` is expected");
  });

  test("line numbers expected: the gutter one cell narrow", () => {
    const rows = screen("abc", 0, { width: 9, lineNumbers: true });
    rows[0] = "1 │" + afterBar(rows[0]!);
    expect(defectsOf(rows, "abc", 0, { width: 9, lineNumbers: true })).toContain("D8 the row shows the gutter `1 │`, not ` 1 │`");
  });

  test("a wrapped continuation row shows a number where ` ~ ` belongs", () => {
    const options = { wrap: true, lineNumbers: true, width: 7 };
    const rows = screen("ab 《cd", 0, options);
    rows[1] = " 1 │" + stripAnsi(rows[1]!).slice(4);
    expect(defectsOf(rows, "ab 《cd", 0, options)).toContain("D8 the row shows the gutter ` 1 │`, not `  ~ `");
  });

  test("a wrapped continuation row with no gutter at all", () => {
    const options = { wrap: true, lineNumbers: true, width: 7 };
    const rows = screen("ab 《cd", 0, options);
    // The gutter of a continuation row ends with `~ `, not with a bar.
    rows[2] = rows[2]!.slice(rows[2]!.indexOf("~") + 2);
    expect(defectsOf(rows, "ab 《cd", 0, options)).toContain("D8 the row shows no gutter; `  ~ ` is expected");
  });

  test("the gutter grows with the number of lines: a hundred and twenty lines make it five cells", () => {
    const options = { lineNumbers: true, width: 12, lines: 120 };
    const rows = screen("abc", 0, options);
    // Five cells: two blanks, the number, a blank, the bar.
    expect(stripAnsi(rows[0]!).startsWith("  1 │")).toBe(true);
    expect(defectsOf(rows, "abc", 0, options)).toEqual([]);
    // A gutter four cells wide, as for a buffer of fewer lines.
    const narrow = [...rows];
    narrow[0] = " 1 │" + afterBar(rows[0]!);
    expect(defectsOf(narrow, "abc", 0, options)).toContain("D8 the row shows the gutter ` 1 │`, not `  1 │`");
  });

  test("a later row of the buffer without its gutter", () => {
    const rows = screen("abc", 0, { lineNumbers: true });
    const second = rows.findIndex(row => stripAnsi(row).endsWith("│line 2") || stripAnsi(row).includes("line 2"));
    expect(stripAnsi(rows[second]!).startsWith(" 2 │")).toBe(true);
    rows[second] = stripAnsi(rows[second]!).slice(4);
    expect(defectsOf(rows, "abc", 0, { lineNumbers: true })).toContain("D8 the row shows no gutter; one is expected");
  });
});

describe("#379 — the checks on content that looks like a gutter (controls)", () => {
  test("without line numbers: a line that begins like a gutter is text", () => {
    for (const line of [" 1 │abc", "~ x", "12│x", "  ~ ", " 9 │"]) {
      for (let column = 0; column <= line.length; column++) {
        expect(defectsOf(screen(line, column), line, column), `${JSON.stringify(line)} col ${column}`).toEqual([]);
      }
    }
  });

  test("with line numbers: the gutter, then a line that begins like another gutter", () => {
    for (const line of [" 1 │abc", "~ x", "  ~ "]) {
      expect(defectsOf(screen(line, 0, { lineNumbers: true }), line, 0, { lineNumbers: true }), JSON.stringify(line)).toEqual([]);
    }
  });
});

// ── grading round 5 ──────────────────────────────────────────────────────────
// Round 5: the checker took any dim-italic text off a row before looking at
// it, without asking whether it was the ghost the screen should show. A
// screen with `XX` for `gh` passed.
// THE RULE (the renderer's, kept): the ghost is drawn on the cursor's row,
// just before the cursor's character, cut to what fits beside it in whole
// units; it is not drawn when its first unit does not fit.

describe("#379 — the checks on the ghost text", () => {
  const ghostStyle = (text: string): string => `\x1b[2m\x1b[3m${text}\x1b[0m`;
  const plain = (row: string): string => stripAnsi(row);
  const GHOST = "gh";

  test("controls: the ghost as the renderer draws it, where it fits and where it does not", () => {
    // (A line wider than its row is cut with dots — a row these checks do not
    // model — so only lines that fit their row are asked about.)
    for (const options of [
      { ghost: true, width: 10 }, { ghost: true, width: 3 }, { ghost: true, width: 20 },
      { ghost: true, width: 10, lineNumbers: true }, { ghost: true, width: 7, wrap: true }, { ghost: true, width: 10, highlight: [0, 1] as [number, number] },
    ]) {
      for (const line of ["abc", "x😀y", "ab《cd", "e\u0301x", "中中中中", ""]) {
        if (Bun.stringWidth(line) > (options.width ?? WIDTH) - (options.lineNumbers ? 4 : 0)) continue;
        for (let column = 0; column <= line.length + 1; column++) {
          expect(defectsOf(screen(line, column, options), line, column, options), `${JSON.stringify(line)} col ${column} ${JSON.stringify(options)}`).toEqual([]);
        }
      }
    }
  });

  test("another text in the ghost's place", () => {
    const options = { ghost: true, width: 10 };
    const rows = screen("abc", 0, options);
    expect(plain(rows[0]!).startsWith(GHOST)).toBe(true);
    rows[0] = rows[0]!.replace(ghostStyle(GHOST), ghostStyle("XX"));
    expect(defectsOf(rows, "abc", 0, options)).toContain("D9 the ghost shown is `XX`, not `gh`");
  });

  test("no ghost, where one is expected", () => {
    const options = { ghost: true, width: 10 };
    const rows = screen("abc", 0, options);
    rows[0] = rows[0]!.replace(ghostStyle(GHOST), "");
    expect(defectsOf(rows, "abc", 0, options)).toContain("D9 no ghost is shown; `gh` is expected");
  });

  test("the ghost twice", () => {
    const options = { ghost: true, width: 10 };
    const rows = screen("abc", 0, options);
    rows[0] = rows[0]!.replace(ghostStyle(GHOST), ghostStyle(GHOST) + ghostStyle(GHOST));
    expect(defectsOf(rows, "abc", 0, options)).toContain("D9 the ghost is shown twice");
  });

  test("the ghost after the cursor's character instead of before it", () => {
    const options = { ghost: true, width: 10 };
    const rows = screen("abc", 0, options);
    rows[0] = rows[0]!.replace(ghostStyle(GHOST), "").replace("\x1b[0mbc", "\x1b[0m" + ghostStyle(GHOST) + "bc");
    expect(defectsOf(rows, "abc", 0, options).some(k => k.startsWith("D9 the ghost is at "))).toBe(true);
  });

  test("the ghost on another row", () => {
    const options = { ghost: true, width: 10 };
    const rows = screen("abc", 0, options);
    rows[0] = rows[0]!.replace(ghostStyle(GHOST), "");
    rows[1] = ghostStyle(GHOST) + rows[1]!;
    expect(defectsOf(rows, "abc", 0, options).some(k => k.startsWith("D9"))).toBe(true);
  });

  test("a ghost where none is expected", () => {
    const rows = screen("abc", 0, { width: 10 });
    rows[0] = ghostStyle(GHOST) + rows[0]!.replace("\x1b[0mbc", "\x1b[0m" + " ".repeat(2) + "bc");
    expect(defectsOf(rows, "abc", 0, { width: 10 })).toContain("D9 a ghost is shown; none is expected");
  });

  test("not cut to what fits beside the cursor", () => {
    // Width 5, `abcd`, the cursor on `d` (column 3): one cell beside the cursor, so `g`.
    const options = { ghost: true, width: 5 };
    const rows = screen("abcd", 3, options);
    expect(plain(rows[0]!).startsWith("abcg")).toBe(true);
    expect(defectsOf(rows, "abcd", 3, options)).toEqual([]);
    // `gh` in that one cell (the row is then too long as well).
    const wrong = [...rows];
    wrong[0] = "abc" + ghostStyle("gh") + BLOCK + "d" + "\x1b[0m";
    expect(defectsOf(wrong, "abcd", 3, options)).toContain("D9 the ghost shown is `gh`, not `g`");
  });

  test("a wide character of the ghost that does not fit is not drawn — and it is never shown anyway", () => {
    // Width 5, `abcd`, the cursor on `d`: one cell beside the cursor; the ghost is `中`.
    const expectation = { line: "abcd", column: 3, ghost: "中" };
    const draw = (ghost: string | undefined): string[] => {
      const state = {
        currentBuffer: TextBufferImpl.create("abcd\nsecond"), cursorPosition: { line: 0, column: 3 }, mode: "normal", statusMessage: "", viewportTop: 0,
        config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
        commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental", activeMinorModes: [],
      } as unknown as EditorState;
      if (ghost) { (state as { ghostText?: string }).ghostText = ghost; (state as { ghostAnchor?: object }).ghostAnchor = { line: 0, column: 3 }; }
      return renderBufferLines(state, 5, 6);
    };
    const kinds = (rows: string[]): string[] => scanScreen(rows, 5, expectation, false).map(d => d.kind.replace(/ \(row \d+\)$/, ""));
    expect(kinds(draw("中"))).toEqual([]);
    // The character shown anyway, before the cursor.
    const shown = draw(undefined);
    shown[0] = "abc" + ghostStyle("中") + shown[0]!.slice(shown[0]!.indexOf("\x1b[38;5;16m"));
    expect(kinds(shown)).toContain("D9 a ghost is shown (`中`), where nothing fits beside the cursor");
  });
});

describe("#379 — the checks on the ghost's row under wrap", () => {
  // The ghost takes cells of its row, and as many cells of that row's tail go
  // off it while it shows (the renderer's design, #248; the same without
  // wrap). The wrapped rows were laid out before the ghost: what went off the
  // ghost's row is not carried to the next one. The check accepts a loss of
  // up to the ghost's own width after the ghost's row, and names more.
  const options = { wrap: true, ghost: true, width: 7 };

  test("the row's tail went off with the ghost, up to the ghost's width: correct", () => {
    // `ab《cde` | `f`; the cursor at column 0: the ghost takes the first two cells, `de` goes off.
    const rows = screen("ab《cdef", 0, options);
    expect(stripAnsi(rows[0]!).startsWith("ghab《c")).toBe(true);
    expect(stripAnsi(rows[1]!)).toBe("f      ");
    expect(defectsOf(rows, "ab《cdef", 0, options)).toEqual([]);
  });

  test("more than the ghost's width lost", () => {
    // `de` went off with the ghost (its width), and `f` as well: one cell too many.
    const rows = screen("ab《cdef", 0, options);
    rows[1] = " ".repeat(7);
    expect(defectsOf(rows, "ab《cdef", 0, options).some(k => k.startsWith("D7"))).toBe(true);
    // A letter in the place of the text that should follow.
    const other = screen("ab《cdef", 0, options);
    other[1] = other[1]!.replace("f", "x");
    expect(defectsOf(other, "ab《cdef", 0, options).some(k => k.startsWith("D7"))).toBe(true);
  });
});

describe("#379 — the checks on a combining mark and its base (round 6)", () => {
  // Round 6: D6 called every mark that follows a blank "apart from its
  // base". The runtime's segmenter makes a blank and the mark after it ONE
  // unit, so a correct screen (`a`, a blank with its mark, `b`) was reported.
  // A mark that loses its base across rows leaves a row that ends inside a
  // unit: D7 names that (the line is compared in whole units).

  test("control: a blank with a combining mark is one unit — a correct screen", () => {
    const line = "a \u0301b";
    expect([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)].map(p => p.segment)).toEqual(["a", " \u0301", "b"]);
    for (let column = 0; column <= line.length + 1; column++) {
      for (const options of [{}, { wrap: true, width: 3 }, { ghost: true }, { lineNumbers: true }]) {
        expect(defectsOf(screen(line, column, options), line, column, options), `col ${column} ${JSON.stringify(options)}`).toEqual([]);
      }
    }
  });

  test("kept: a mark split from its base across two rows is named", () => {
    // `ab` + mark + `c` in rows of two cells: `ab`+mark | `c`. A screen that
    // puts the mark at the start of the second row still reads as the line —
    // only the units tell that the mark has lost its base.
    const line = "ab\u0301c";
    const options = { wrap: true, width: 2 };
    const rows = screen(line, 0, options);
    expect(rows.slice(0, 2).map(row => stripAnsi(row!))).toEqual(["ab\u0301", "c "]);
    expect(defectsOf(rows, line, 0, options)).toEqual([]);
    const wrong = [...rows];
    wrong[0] = stripAnsi(rows[0]!).replace("ab\u0301", "ab");
    wrong[1] = "\u0301" + stripAnsi(rows[1]!);
    expect(wrong.slice(0, 2).map(row => stripAnsi(row).trimEnd()).join("")).toBe(line);
    // It reads as the line; its units do not: the first row ends inside one.
    expect(defectsOf(wrong, line, 0, options)).toContain(`D7 the row shows \`ab\`, not the line \`ab\u0301c\``);
  });
});
