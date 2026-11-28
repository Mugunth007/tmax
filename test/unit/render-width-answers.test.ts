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
