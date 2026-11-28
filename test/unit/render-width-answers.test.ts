/**
 * @file render-width-answers.test.ts
 * @description #379 member 9 — one width function: the answers, pinned.
 *
 * THE RULE: the render path has ONE width function, `stringWidth`
 * (src/frontend/render/width.ts; Bun.stringWidth). Every place that used to
 * count with a table of its own now calls it, so a character is as wide in
 * the buffer rows, in the ghost text, under the block cursor, in the
 * minibuffer, on the echo row, in a terminal row and in the padding of a
 * markdown table (`string-display-width`).
 *
 * THE ANSWERS, and where the tables disagreed before (the old tables: the
 * pre-1.4 fallback in width.ts; the terminal row cut in capture-frame.ts and
 * the terminal grid in screen-buffer.ts, which counted code points with the
 * wide ones double; the minibuffer and the echo row, which counted code
 * points or UTF-16 units; string-display-width):
 *   character              kept   what another table said
 *   a, 中, 《              1, 2   (all agreed)
 *   😀                     2      1 in the fallback and the minibuffer
 *   ⌚ (U+231A)             2      1 in every table but Bun's
 *   👨‍👩‍👧 (a ZWJ sequence)     2      8 in the terminal row cut and in string-display-width;
 *                                5 in the fallback and the minibuffer
 *   e + a combining mark   1      2 in every table but Bun's
 *   tab                    0      1 in every table but Bun's — NOT what a
 *                                terminal draws (it jumps to the next stop);
 *                                kept because it is the render layer's answer
 *                                since #242, which put tab stops out of scope.
 * The judge is what the terminal draws. For every line but the tab the
 * answer is Bun.stringWidth's, and the acceptance matrix (render-wide-ansi)
 * renders whole rows with it; the tab is a known limitation, left as it is.
 *
 * LEFT ON ITS OWN TABLE: `isWideChar` (src/core/screen-buffer.ts) — the
 * terminal emulator's grid, which gives every code point a cell. It is not
 * the render path; it is named here so that the next table is not a surprise.
 */
import { describe, expect, test } from "bun:test";
import { sliceToVisualWidth, stringWidth } from "../../src/frontend/render/width.ts";
import { createEditorFixture } from "../helpers/editor-fixture.ts";
import { Either } from "../../src/utils/task-either.ts";

const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}";
const E_WITH_MARK = "é";

const ANSWERS: [string, string, number][] = [
  ["a", "a", 1],
  ["é (one code point)", "é", 1],
  ["中", "中", 2],
  ["《", "《", 2],
  ["😀", "😀", 2],
  ["⌚ (U+231A)", "⌚", 2],
  ["👨‍👩‍👧 (a ZWJ sequence)", FAMILY, 2],
  ["e + a combining mark", E_WITH_MARK, 1],
  ["tab", "\t", 0],
];

describe("#379 member 9 — the width the render path gives a character", () => {
  for (const [label, text, width] of ANSWERS) {
    test(`${label}: ${width}`, () => {
      expect(stringWidth(text)).toBe(width);
    });
  }

  test("a character unit is never split by a cut: what does not fit is left out whole", () => {
    // 4 cells: a, b, c, then the family needs 2.
    expect(sliceToVisualWidth("abc" + FAMILY + "x", 4)).toBe("abc");
    expect(sliceToVisualWidth("abc" + FAMILY + "x", 5)).toBe("abc" + FAMILY);
    // 3 cells: three units of e+mark.
    expect(sliceToVisualWidth(E_WITH_MARK.repeat(5), 3)).toBe(E_WITH_MARK.repeat(3));
    expect(sliceToVisualWidth("ab中cd", 3)).toBe("ab");
    expect(sliceToVisualWidth("ab中cd", 4)).toBe("ab中");
    expect(sliceToVisualWidth("plain ascii", 5)).toBe("plain");
  });
});

describe("#379 member 9 — string-display-width gives the same answer (markdown tables line up with the rows)", () => {
  test("every pinned character, through the interpreter", async () => {
    const fixture = await createEditorFixture({ initialContent: "", bufferName: "width" });
    try {
      for (const [label, text, width] of ANSWERS) {
        const literal = JSON.stringify(text);
        const result = fixture.editor.getInterpreter().execute(`(string-display-width ${literal})`);
        expect(Either.isRight(result), label).toBe(true);
        expect((result as { right: { value: unknown } }).right.value, label).toBe(width);
      }
    } finally { fixture.dispose(); }
  }, 30000);
});

describe("#379 — where a unit starts: the function's contract", () => {
  // The runtime joins CR and LF into one character (UAX #29 GB3). A buffer
  // line never holds a line feed — lines are split at newlines — but the
  // shortcut of unitStartOf must not claim otherwise (grading round 3).
  test("a carriage return and a line feed are one unit", async () => {
    const { unitStartOf } = await import("../../src/frontend/render/width.ts");
    const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment("\r\n")].map(p => p.segment);
    expect(parts).toEqual(["\r\n"]);
    expect(unitStartOf("\r\n", 1)).toBe(0);
    expect(unitStartOf("a\r\nb", 2)).toBe(1);
    expect(unitStartOf("a\r\nb", 3)).toBe(3);
  });

  test("every offset the runtime's segmenter calls inside a unit is answered with the unit's start", async () => {
    const { unitStartOf } = await import("../../src/frontend/render/width.ts");
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    // Random strings over an alphabet that mixes every kind of joiner with plain characters.
    const alphabet = ["a", "Z", " ", "中", "가", "ᄀ", "ᅡ", "ᆨ", "e", "́", "̣", "‍", "\u{1F600}", "\u{1F44D}", "\u{1F3FB}", "\u{1F1E6}", "\u{1F1E7}", "️", "⃣", "क", "्", "ष", "\r", "\n", "!", "\u{E0067}", "\u{1F3F4}", "Ａ", "か", "゙", "ー"];
    let seed = 20261128;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const startsOf = (text: string): number[] => { const out = []; let i = 0; for (const part of segmenter.segment(text)) { out.push(i); i += part.segment.length; } return out; };
    let checked = 0;
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: 1 + next(9) }, () => alphabet[next(alphabet.length)]!).join("");
      const starts = startsOf(text);
      for (let offset = 0; offset <= text.length; offset++) {
        // The start of the unit that holds OFFSET: the last unit start at or
        // before it. At the end of the text, or on a boundary, OFFSET itself.
        const expected = offset === text.length || starts.includes(offset) ? offset : starts.filter(s => s <= offset).at(-1)!;
        expect(unitStartOf(text, offset), `${JSON.stringify(text)} offset ${offset}`).toBe(expected);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20000);
  });
});

describe("#379 — a row cut with dots is exactly the width", () => {
  // Found while fixing the hardware cursor (round 5). When a wide character
  // does not fit before the three dots, the cut leaves a cell empty, and
  // nothing filled it: the row was one cell short of the width (two for an
  // emoji sequence that needs both of the last two cells) — without a
  // highlight; with one, the caller padded it, so one line gave two rows.
  test("fitToWidth fills what a dropped wide character left", async () => {
    const { fitToWidth } = await import("../../src/frontend/render/width.ts");
    const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    for (const width of [6, 7, 10, 16, 20, 41]) {
      for (const line of [FAMILY.repeat(12), "中".repeat(30), "ab中".repeat(9), "x".repeat(60)]) {
        const row = fitToWidth(line, width);
        expect(Bun.stringWidth(row), `${JSON.stringify(line.slice(0, 8))}… in ${width}`).toBe(width);
        // A line wider than the row ends in the dots (and, at most, the one
        // blank a dropped wide character left); a line that fits is padded.
        if (Bun.stringWidth(line) > width) expect(row.endsWith("...") || row.endsWith("... "), `${JSON.stringify(row.slice(-6))}`).toBe(true);
      }
    }
    // What is shown before the dots is whole characters.
    expect(fitToWidth(FAMILY.repeat(12), 20).startsWith(FAMILY.repeat(8))).toBe(true);
    expect(fitToWidth("ab中".repeat(9), 10)).toBe("ab中ab..." + " ");
  });
});
