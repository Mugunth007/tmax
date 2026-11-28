/**
 * @file render-ghost-text.test.ts
 * @description #379 member 6 — the ghost text is spliced into the cursor's row.
 *
 * THE RULE: the ghost goes at the cursor's SCREEN CELL (the cell where the
 * next character starts, #379 rule 1), before the character the block
 * cursor paints. The splice and every cut around it are made on the row's
 * tokens (escape sequences and character units), so:
 *   - no colour code is ever cut;
 *   - no surrogate pair and no base+marks unit is ever split;
 *   - the colour that was active at the cursor continues after the ghost
 *     (the ghost's own style ends with a reset);
 *   - the row is exactly the content width;
 *   - the cursor's cell stays the cursor's: the ghost is clipped to what fits
 *     beside the cursor's unit, and is not drawn when nothing does.
 * The text after the cursor stays visible when it fits (#248 r38).
 */
import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const showEsc = (row: string): string => row.replace(/\x1b/g, "ESC");
const cells = (text: string): number => Bun.stringWidth(text);
const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/;
const cursorCell = (row: string): { text: string; at: number } | undefined => {
  const m = CURSOR_CELL.exec(row);
  return m ? { text: m[1]!, at: cells(stripAnsi(row.slice(0, m.index))) } : undefined;
};

interface Options { ghost: string; highlight?: [number, number]; lineNumbers?: boolean }

function render(line: string, column: number, options: Options, width = 20, withGhost = true): string {
  const state = {
    currentBuffer: TextBufferImpl.create(line + "\nsecond"),
    cursorPosition: { line: 0, column },
    mode: "insert",
    statusMessage: "",
    viewportTop: 0,
    config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: !!options.lineNumbers, relativeLineNumbers: false, wordWrap: false },
    commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental", activeMinorModes: [],
  } as unknown as EditorState;
  if (withGhost) {
    (state as { ghostText?: string }).ghostText = options.ghost;
    (state as { ghostAnchor?: { line: number; column: number } }).ghostAnchor = { line: 0, column };
  }
  const spans: HighlightSpan[][] | undefined = options.highlight
    ? [[{ start: 0, end: options.highlight[1], style: { fg: "#56b6c2" } }]]
    : undefined;
  return renderBufferLines(state, width, 3, spans)[0]!;
}

/** What every ghost row must satisfy: no broken code, no cut pair, the full width. */
function expectWholeRow(row: string, width: number): void {
  // A colour code printed as text, or an ESC that starts no sequence.
  expect(/(^|[^\x1b])\[[0-9;]+m/.test(row)).toBe(false);
  expect(/\x1b[^\[\]]/.test(row)).toBe(false);
  expect(row).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  expect(cells(stripAnsi(row)), `the row is ${cells(stripAnsi(row))} cells, not ${width}: ${showEsc(row)}`).toBe(width);
}

describe("#379 member 6 — the ghost text after a wide character", () => {
  test("`- 《`, the cursor after the wide character (column 3): the ghost follows the character; the character is still there", () => {
    // The cursor's cell is 4 (the column is 3). Before: the row was cut at
    // cell 3, the right half of 《 — the character vanished and the row had 19 cells.
    const row = render("- 《", 3, { ghost: "gh" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("- 《gh")).toBe(true);
    expect(cursorCell(row)?.text).toBe(" "); // the block cursor follows the ghost
    expect(cursorCell(row)?.at).toBe(6);
  });

  test("the cursor ON the wide character (`- 《`, column 2): the ghost comes before it and the block covers the whole character", () => {
    const row = render("- 《", 2, { ghost: "gh" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("- gh《")).toBe(true);
    expect(cursorCell(row)?.text).toBe("《");
    expect(cursorCell(row)?.at).toBe(4);
  });

  test("after an emoji: the pair is not split by the splice", () => {
    const row = render("x😀y", 3, { ghost: "gh" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("x😀gh")).toBe(true);
    expect(cursorCell(row)?.text).toBe("y");
  });

  test("the ghost itself holds a wide character", () => {
    const row = render("ab", 2, { ghost: "《》" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("ab《》")).toBe(true);
  });
});

describe("#379 member 6 — the ghost text on a highlighted row", () => {
  test("no colour code is cut, and the text before the ghost keeps its colour", () => {
    // Before: the row held `ESC[39m`, the remains of a cut colour code.
    const row = render("ab《cd", 2, { ghost: "gh", highlight: [0, 2] });
    expectWholeRow(row, 20);
    expect(showEsc(row)).toContain("ESC[38;2;86;182;194mabESC[0m");
    expect(stripAnsi(row).startsWith("abgh《cd")).toBe(true);
  });

  test("the cursor inside the highlighted span: the colour continues after the ghost", () => {
    const row = render("ab《cd", 1, { ghost: "gh", highlight: [0, 2] });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("aghb《cd")).toBe(true);
    // The ghost ends with a reset; the highlight (it ends at b) is opened
    // again before the cursor's block. 《cd is outside the span: plain.
    expect(showEsc(row)).toMatch(/ESC\[2mESC\[3mghESC\[0mESC\[38;2;86;182;194mESC\[38;5;16mESC\[48;5;231mbESC\[0m/);
    expect(showEsc(row)).not.toMatch(/ESC\[38;2;86;182;194m《/);
  });

  test("the same with line numbers: the gutter is intact", () => {
    const row = render("ab《cd", 2, { ghost: "gh", highlight: [0, 2], lineNumbers: true });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith(" 1 │abgh《cd")).toBe(true);
  });
});

describe("#379 member 6 — the ghost text at the right edge", () => {
  // THE CURSOR'S CELL IS THE CURSOR'S: the ghost is clipped to what fits beside
  // the cursor's unit, and is not drawn when nothing does. Before, the ghost
  // took the whole remaining row and the block cursor — the only cursor, the
  // client hides the terminal's — was pushed off the row.

  test("the ghost is cut after what fits beside the cursor; no code is cut and no style is left open", () => {
    // Before: the row ended in `ESC[23mESC[22m`, the remains of the ghost's style.
    const row = render("abcdefghijklmnopqrs", 18, { ghost: "ghost" });
    expectWholeRow(row, 20);
    // a to q is 17 letters: the cursor is on `s` (cell 18); one cell is left
    // for the ghost.
    expect(stripAnsi(row)).toBe("abcdefghijklmnopqrgs");
    expect(cursorCell(row)).toEqual({ text: "s", at: 19 });
    expect(showEsc(row).endsWith("sESC[0m")).toBe(true); // every style is closed
    expect(showEsc(row)).not.toContain("ESC[23m");
  });

  test("after a wide character at the right edge", () => {
    const row = render("中中中中中中中中中", 9, { ghost: "ghost" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row)).toBe("中中中中中中中中中g ");
    expect(cursorCell(row)?.at).toBe(19);
  });

  test("a wide character of the ghost that does not fit is dropped whole, never split", () => {
    const row = render("abc", 1, { ghost: "《《" }, 4);
    expectWholeRow(row, 4);
    // Two cells for the ghost (one 《), one for the cursor on `b`.
    expect(stripAnsi(row)).toBe("a《b");
    expect(cursorCell(row)?.text).toBe("b");
  });

  test("a long ghost is clipped beside the cursor at a unit boundary", () => {
    const row = render("x中y", 4, { ghost: "a long ghost text" });
    expectWholeRow(row, 20);
    // Column 4 is one position past the end of `x中y` (3 characters): the cursor
    // sits on a blank cell at cell 5; 14 cells remain beside it for the ghost.
    expect(stripAnsi(row)).toBe("x中y a long ghost t ");
    expect(cursorCell(row)?.at).toBe(19);
  });

  test("no room beside the cursor: the ghost is not drawn, the cursor stays", () => {
    // Content width 4: `abcde` is truncated to `abc…`; the block is on the last
    // cell (a full row), so there is no cell for the ghost.
    const line = "abcde";
    expect(render(line, 5, { ghost: "g" }, 4)).toBe(render(line, 5, { ghost: "g" }, 4, false));
  });
});

describe("#379 member 6 — what the ghost row kept", () => {
  test("the text after the cursor stays visible when it fits (#248 r38)", () => {
    const row = render("hello world", 5, { ghost: "XY" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row).startsWith("helloXY world")).toBe(true);
    expect(cursorCell(row)?.text).toBe(" ");
  });

  test("plain ASCII with room: the same row as before", () => {
    const row = render("ab", 2, { ghost: "gh" });
    expectWholeRow(row, 20);
    expect(stripAnsi(row)).toBe("abgh".padEnd(20));
    expect(showEsc(row)).toBe("abESC[2mESC[3mghESC[0mESC[38;5;16mESC[48;5;231m ESC[0m" + " ".repeat(15));
  });

  test("a cursor past a truncated row: the ghost is not drawn and the row is unchanged", () => {
    const line = "abcdefghijklmnopqrstuvwxyz";
    expect(render(line, 30, { ghost: "gh" }, 10)).toBe(render(line, 30, { ghost: "gh" }, 10, false));
  });
});

describe("#379 member 6 — the ghost text under wrap", () => {
  // Found by the checker's ghost check (round 5). With the wrap minor mode on,
  // the renderer returned before the ghost was spliced in: the ghost text was
  // never drawn under wrap — on main too.
  function wrapped(line: string, column: number, ghost: string, width: number): string[] {
    const s = {
      currentBuffer: TextBufferImpl.create(line + "\nsecond"),
      cursorPosition: { line: 0, column },
      mode: "insert", statusMessage: "", viewportTop: 0,
      config: { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false },
      commandLine: "", mxCommand: "", currentFilename: "note.md", currentMajorMode: "fundamental",
      activeMinorModes: ["visual-line"],
      ghostText: ghost, ghostAnchor: { line: 0, column },
    } as unknown as EditorState;
    return renderBufferLines(s, width, 6);
  }

  test("a short line: the ghost is before the cursor's character, as without wrap", () => {
    // The ghost takes two cells; the block follows it on the cursor's unit.
    const cases: [string, number, string, number][] = [
      ["ab", 0, "a", 2], ["ab", 2, " ", 4], ["- 《", 3, " ", 6], ["x😀y", 1, "😀", 3],
    ];
    for (const [line, column, unit, at] of cases) {
      const rows = wrapped(line, column, "gh", 20);
      expectWholeRow(rows[0]!, 20);
      // After the text that precedes the cursor, the ghost; then the block.
      expect(stripAnsi(rows[0]!).startsWith(Array.from(line).slice(0, column).join("") + "gh")).toBe(true);
      expect(cursorCell(rows[0]!), `${JSON.stringify(line)} col ${column}`).toEqual({ text: unit, at });
    }
  });

  test("a wrapped line: the ghost is on the cursor's row", () => {
    // Width 7: `ab ` | `《cd ` | `ef gh` | `ij`; the cursor on `e` (column 7).
    const rows = wrapped("ab 《cd ef gh ij", 7, "gh", 7);
    expect(rows.slice(0, 4).map(row => stripAnsi(row!))).toEqual(["ab     ", "《cd   ", "ghef gh", "ij     "]);
    expect(cursorCell(rows[2]!)).toEqual({ text: "e", at: 2 });
    expect(rows.slice(0, 4).every(row => cells(stripAnsi(row)) === 7)).toBe(true);
  });

  test("kept under wrap: the right edge and a row that is exactly full", () => {
    // Nine characters in a row of nine: the cursor is on the last; nothing beside it.
    const full = wrapped("abcdefghi", 9, "gh", 9);
    expect(stripAnsi(full[0]!)).toBe("abcdefghi");
    expect(cursorCell(full[0]!)).toEqual({ text: "i", at: 8 });
    // Four wide characters in a row of ten: one cell beside the cursor.
    const edge = wrapped("中中中中", 4, "gh", 10);
    expectWholeRow(edge[0]!, 10);
    expect(stripAnsi(edge[0]!).startsWith("中中中中g")).toBe(true);
    expect(cursorCell(edge[0]!)).toEqual({ text: " ", at: 9 });
  });
});
