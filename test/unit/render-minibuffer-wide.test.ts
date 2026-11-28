/**
 * @file render-minibuffer-wide.test.ts
 * @description #379 member 10 — the minibuffer with wide characters.
 *
 * THE RULE: a minibuffer row is measured in CELLS, not in characters.
 *   - every row (the prompt line and each candidate row) is exactly the
 *     terminal width in cells;
 *   - the message sits at the right end of the prompt line;
 *   - the cursor column is the cell where the next character starts (rule 1
 *     of #379): the visible width of the prompt and of the input before
 *     the point;
 *   - a character that does not fit before the right edge is left out whole,
 *     never cut.
 * Before: the rows were counted in UTF-16 units and cut by code points, so a
 * wide character made a row longer than the terminal (which then wrapped it),
 * and the cursor column was the number of characters before it.
 */
import { describe, expect, test } from "bun:test";
import { renderMinibuffer } from "../../src/frontend/render/minibuffer.ts";

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const cells = (text: string): number => Bun.stringWidth(text);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const PROMPT = "Find file: "; // 11 cells

function render(view: { prompt: string; input: string; inputPoint?: number; message?: string; rows?: string[]; selectedRow?: number }, width: number) {
  return renderMinibuffer({
    prompt: view.prompt,
    input: view.input,
    inputPoint: view.inputPoint ?? view.input.length,
    message: view.message ?? "",
    rows: (view.rows ?? []).map((text, i) => ({ selected: i === view.selectedRow, segments: [{ text, face: "completion-match" }] })),
  }, width);
}

describe("#379 member 10 — the prompt line is the terminal width in cells", () => {
  test("a wide character in the prompt", () => {
    // Before: 44 cells for a width of 40, and the cursor at column 10 instead of 14.
    const r = render({ prompt: "查找文件: ", input: "src/" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!).startsWith("查找文件: src/")).toBe(true);
    expect(r.cursorColumn).toBe(14);
  });

  test("a wide character in the input, before the cursor", () => {
    // Before: 42 cells; the cursor at column 14 instead of 16.
    const r = render({ prompt: PROMPT, input: "中文/" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(r.cursorColumn).toBe(16);
  });

  test("the point inside the input, after a wide character", () => {
    expect(render({ prompt: PROMPT, input: "中文/", inputPoint: 1 }, 40).cursorColumn).toBe(13);
    expect(render({ prompt: PROMPT, input: "中文/", inputPoint: 2 }, 40).cursorColumn).toBe(15);
  });

  test("an emoji and a base with a combining mark before the cursor", () => {
    const r = render({ prompt: PROMPT, input: "a😀b/é/" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    // a, an emoji, b, a slash, e with its mark, a slash: 7 cells after the prompt.
    expect(r.cursorColumn).toBe(18);
    expect(r.lines[0]).not.toMatch(LONE_SURROGATE);
  });

  test("corrected (HELP2, item G): wide characters past the width — the line is scrolled to the cursor, and is whole", () => {
    // This test pinned the line cut after its first cells (the prompt and
    // 14 of the 16 中). The user's decision 7 asks that a confirm question
    // and the typed yes be readable at 40 columns; so a line wider than the
    // terminal is now scrolled just enough to keep the CURSOR on screen (as
    // in Emacs). The cursor is after the input: the start of the prompt
    // goes off the line, no character is cut.
    const r = render({ prompt: PROMPT, input: "中".repeat(16) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe(" file: " + "中".repeat(16) + " ");
    expect(r.cursorColumn).toBe(39);
    expect(r.lines[0]).not.toMatch(LONE_SURROGATE);
  });

  test("wide characters far past the width: the row is still the width; the cursor stays on the row", () => {
    // Before: 69 cells.
    const r = render({ prompt: PROMPT, input: "中".repeat(30) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(r.cursorColumn).toBe(39);
  });

  test("corrected (HELP2, item G): a wide character past the right edge is shown whole — the line is scrolled to the cursor", () => {
    // Before #379: 41 cells — the character was put one cell past the edge.
    // This test then pinned it left out with a blank cell (the line cut
    // after its first cells). The line is now scrolled to the cursor
    // (HELP2, item G): the first two cells of the prompt go off, and 中
    // is on the line, whole.
    const r = render({ prompt: PROMPT, input: "a".repeat(28) + "中" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe("nd file: " + "a".repeat(28) + "中 ");
    expect(r.lines[0]).not.toMatch(LONE_SURROGATE);
  });

  test("the message stays at the right end of the line", () => {
    const r = render({ prompt: PROMPT, input: "中文", message: "1/2" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!).endsWith("1/2")).toBe(true);
    expect(r.cursorColumn).toBe(15);
  });
});

describe("#379 member 10 — the candidate rows are the terminal width in cells", () => {
  const texts = ["中文目录/", "a😀b/", "éx/", "中".repeat(12)];

  for (const [label, selectedRow] of [["unselected", undefined], ["selected", 0]] as const) {
    test(`${label} rows: wide characters and emoji`, () => {
      // Before: 24 and 21 cells for a width of 20.
      const r = render({ prompt: PROMPT, input: "", rows: texts, selectedRow }, 20);
      const plain = r.lines.slice(1).map(row => stripAnsi(row));
      const padded = (text: string): string => text + " ".repeat(20 - cells(text));
      expect(plain).toEqual([padded("中文目录/"), padded("a😀b/"), padded("éx/"), "中".repeat(10)]);
      for (const row of r.lines) {
        expect(cells(stripAnsi(row)), JSON.stringify(stripAnsi(row))).toBe(20);
        expect(row).not.toMatch(LONE_SURROGATE);
      }
    });
  }

  test("a selected row's highlight covers the whole row, padding included", () => {
    const r = render({ prompt: PROMPT, input: "", rows: ["中文目录/"], selectedRow: 0 }, 20);
    expect(cells(stripAnsi(r.lines[1]!))).toBe(20);
    // The padding is highlighted like the text: the row ends with the one
    // reset that closes the style of its padding, and nothing follows it.
    expect(r.lines[1]!.endsWith("\x1b[48;5;21m" + " ".repeat(20 - cells("中文目录/")) + "\x1b[0m")).toBe(true);
  });

  test("a wide character that does not fit is left out whole", () => {
    // Before: 21 cells.
    const r = render({ prompt: PROMPT, input: "", rows: ["a".repeat(19) + "中"] }, 20);
    expect(stripAnsi(r.lines[1]!)).toBe("a".repeat(19) + " ");
    expect(cells(stripAnsi(r.lines[1]!))).toBe(20);
  });

  test("an emoji sequence (ZWJ) at the edge is never cut", () => {
    const narrow = render({ prompt: "", input: "", rows: ["abc👨\u200D👩\u200D👧x"] }, 4);
    expect(stripAnsi(narrow.lines[1]!)).toBe("abc ");
    const fits = render({ prompt: "", input: "", rows: ["abc👨\u200D👩\u200D👧x"] }, 5);
    expect(stripAnsi(fits.lines[1]!)).toBe("abc👨\u200D👩\u200D👧");
    for (const row of [...narrow.lines, ...fits.lines]) expect(row).not.toMatch(LONE_SURROGATE);
  });

  test("segments: each keeps its own style, and the cut falls between characters", () => {
    const r = renderMinibuffer({
      prompt: "", input: "", inputPoint: 0, message: "",
      rows: [{ selected: false, segments: [{ text: "中文", face: "completion-match" }, { text: "  文件", face: "annotation" }] }],
    }, 7);
    // 中文 (4 cells) + "  " (2) = 6 cells; 文 needs 2 and does not fit in the
    // seventh: it is left out and the cell is blank.
    expect(stripAnsi(r.lines[1]!)).toBe("中文   ");
    expect(cells(stripAnsi(r.lines[1]!))).toBe(7);
  });
});

describe("#379 member 10 — what the minibuffer kept", () => {
  test("plain ASCII: the same line as before", () => {
    const r = render({ prompt: PROMPT, input: "src/", message: "1/2" }, 40);
    expect(stripAnsi(r.lines[0]!)).toBe("Find file: src/".padEnd(37) + "1/2");
    expect(r.cursorColumn).toBe(15);
  });

  test("corrected (HELP2, item G): a long input is scrolled to its end, where the cursor is", () => {
    // This test pinned the line cut after its first cells (the prompt and
    // 29 of the 50 letters, the cursor clamped to the last cell). The line
    // is now scrolled just enough to keep the cursor on screen (as in
    // Emacs): the last 39 letters and the cursor after them.
    const r = render({ prompt: PROMPT, input: "a".repeat(50) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe("a".repeat(39) + " ");
    expect(r.cursorColumn).toBe(39);
  });

  test("the cursor's cell is on the line wherever the point is (HELP2, item G)", () => {
    for (const point of [0, 1, 10, 28, 29, 38, 39, 45, 50]) {
      const r = render({ prompt: PROMPT, input: "a".repeat(50), inputPoint: point }, 40);
      const shown = stripAnsi(r.lines[0]!);
      expect(cells(shown), `point ${point}`).toBe(40);
      // The cursor stands right after the letter at the point, in what is shown.
      expect(shown.slice(0, r.cursorColumn).endsWith("a".repeat(Math.min(point, 39))), `point ${point}`).toBe(true);
      // … and after it the letters that still fit before the right edge.
      expect(shown.slice(r.cursorColumn).trimEnd(), `point ${point}`).toBe("a".repeat(Math.min(50 - point, 40 - r.cursorColumn)));
      expect(r.cursorColumn, `point ${point}`).toBeLessThanOrEqual(39);
    }
  });

  test("corrected (HELP2, item G): a narrow width — scrolled to the cursor, not cut", () => {
    // M-x 中 is 6 cells in a width of 5. This test pinned 中 left out; the
    // line is now scrolled by the one cell that does not fit.
    const r = render({ prompt: "M-x ", input: "中", rows: ["中文"] }, 5);
    expect(r.lines.map(row => stripAnsi(row))).toEqual(["x 中 ", "中文 "]);
    for (const row of r.lines) expect(cells(stripAnsi(row))).toBe(5);
    expect(r.cursorColumn).toBe(5 - 1);
  });
});

describe("#379 member 10 — a candidate row is one stream of text (grading round 1, finding 3)", () => {
  // A row is cut at the FIRST character that does not fit, whichever segment
  // it is in. Before: a segment that lost its last character to the cut let
  // the NEXT segment's text stand in its place — `abcd中` + `X` in 5 cells
  // showed `abcdX`, and the candidate was no longer a prefix of its text.
  const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
  const segments = (texts: string[]) => texts.map(text => ({ text, face: "completion-match" }));
  const screen = (texts: string[], width: number, selected = false) =>
    renderMinibuffer({ prompt: "", input: "", inputPoint: 0, message: "", rows: [{ selected, segments: segments(texts) }] }, width).lines[1]!;

  test("a wide character that does not fit ends the row: the next segment is not drawn in its place", () => {
    expect(stripAnsi(screen(["abcd中", "X"], 5))).toBe("abcd ");
  });

  test("an exact fit is followed by the next segment", () => {
    expect(stripAnsi(screen(["ab中", "X"], 5))).toBe("ab中X");
    expect(stripAnsi(screen(["abcd", "X"], 5))).toBe("abcdX");
  });

  test("a wide character at the start of the row that does not fit", () => {
    expect(stripAnsi(screen(["中", "X"], 1))).toBe(" ");
    expect(stripAnsi(screen(["中中", "X"], 3))).toBe("中 ");
  });

  test("empty segments change nothing", () => {
    expect(stripAnsi(screen(["", "ab", ""], 5))).toBe("ab   ");
    expect(stripAnsi(screen([], 5))).toBe("     ");
  });

  test("a base and its mark split between two segments stay one unit", () => {
    // Before: the base was drawn in 1 cell and its mark, in the next segment, was left out.
    expect(stripAnsi(screen(["e", "\u0301x"], 1))).toBe("e\u0301");
    expect(stripAnsi(screen(["e", "\u0301x"], 2))).toBe("e\u0301x");
  });

  test("a surrogate pair split between two segments stays one unit", () => {
    expect(stripAnsi(screen(["\ud83d", "\ude00x"], 2))).toBe("😀");
    expect(screen(["\ud83d", "\ude00x"], 2)).not.toMatch(LONE_SURROGATE);
    expect(stripAnsi(screen(["\ud83d", "\ude00x"], 1))).toBe(" ");
  });

  test("a ZWJ sequence split between two segments stays one unit", () => {
    // The first two emoji with their joiner in one segment, the rest in the next.
    const head = FAMILY.slice(0, 5);
    const tail = FAMILY.slice(5);
    expect(stripAnsi(screen(["x", head, tail, "y"], 5))).toBe("x" + FAMILY + "y ");
    expect(stripAnsi(screen(["x", head, tail, "y"], 3))).toBe("x" + FAMILY); // 3 cells, exactly full
    expect(screen(["x", head, tail, "y"], 5)).not.toMatch(LONE_SURROGATE);
  });

  test("each segment keeps its own style up to the cut", () => {
    const r = renderMinibuffer({
      prompt: "", input: "", inputPoint: 0, message: "",
      rows: [{ selected: false, segments: [{ text: "ab", face: "completion-match" }, { text: "c中d", face: "annotation" }, { text: "ef", face: "selected" }] }],
    }, 4);
    // ab | c (1 cell): 中 needs 2 cells and does not fit in the fourth: the row ends.
    expect(stripAnsi(r.lines[1]!)).toBe("abc ");
    expect(r.lines[1]!.replace(/\x1b/g, "ESC")).toMatch(/^ESC\[1mESC\[4mabESC\[0mESC\[2mcESC\[0m/);
    expect(r.lines[1]).not.toContain("ef");
  });

  test("a selected row: the whole row has the selection background, padding included", () => {
    const r = screen(["abcd中", "X"], 5, true);
    expect(stripAnsi(r)).toBe("abcd ");
    expect(r.replace(/\x1b/g, "ESC")).toMatch(/ESC\[48;5;21mabcdESC\[0mESC\[48;5;21m ESC\[0m$/);
  });
});
