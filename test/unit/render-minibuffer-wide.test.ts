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

  test("wide characters up to the width: the row is full and whole", () => {
    // 11 + 32 = 43 cells of text: 中 at cells 39-40 does not fit.
    const r = render({ prompt: PROMPT, input: "中".repeat(16) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe(PROMPT + "中".repeat(14) + " ");
    expect(r.lines[0]).not.toMatch(LONE_SURROGATE);
  });

  test("wide characters far past the width: the row is still the width; the cursor stays on the row", () => {
    // Before: 69 cells.
    const r = render({ prompt: PROMPT, input: "中".repeat(30) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(r.cursorColumn).toBe(39);
  });

  test("a wide character at the right edge is left out whole and the cell is blank", () => {
    // 11 + 28 = 39 cells of text: 中 would take cells 39 and 40.
    // Before: 41 cells — the character was put one cell past the edge.
    const r = render({ prompt: PROMPT, input: "a".repeat(28) + "中" }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe(PROMPT + "a".repeat(28) + " ");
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
    const narrow = render({ prompt: "", input: "", rows: ["abc👨‍👩‍👧x"] }, 4);
    expect(stripAnsi(narrow.lines[1]!)).toBe("abc ");
    const fits = render({ prompt: "", input: "", rows: ["abc👨‍👩‍👧x"] }, 5);
    expect(stripAnsi(fits.lines[1]!)).toBe("abc👨‍👩‍👧");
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

  test("a cursor past the width is still clamped to the last cell of the row", () => {
    const r = render({ prompt: PROMPT, input: "a".repeat(50) }, 40);
    expect(cells(stripAnsi(r.lines[0]!))).toBe(40);
    expect(stripAnsi(r.lines[0]!)).toBe("Find file: " + "a".repeat(29));
    expect(r.cursorColumn).toBe(39);
  });

  test("a narrow width", () => {
    // M-x 中 is 6 cells in a width of 5: 中 is left out.
    const r = render({ prompt: "M-x ", input: "中", rows: ["中文"] }, 5);
    expect(r.lines.map(row => stripAnsi(row))).toEqual(["M-x  ", "中文 "]);
    for (const row of r.lines) expect(cells(stripAnsi(row))).toBe(5);
    expect(r.cursorColumn).toBe(5 - 1);
  });
});
