/**
 * edit-units-causes.test.ts — #381: one test for each CAUSE found under the
 * acceptance matrix (test/unit/edit-units.test.ts).
 *
 * The matrix says what is wrong; this file says WHERE. Each test names the
 * primitive that computed "one character" as one UTF-16 code unit — or the
 * cursor that would stand inside a character — and what it answers now.
 *   12. A command read a slice of UTF-16 units and wrote it back over the
 *      range the buffer rounds to whole units (v ~ U u; `.` after ~ and r).
 *  13. The text changed under the cursor (%s) and the column stayed.
 *  14. f and t compared one code unit at a time; transpose-chars swapped two.
 *  15. The word scans read one UTF-16 unit at a time: a word stopped at the
 *      accent of its last letter (dw left the blank after it) or at the
 *      selector of a keycap.
 *  16. C-a took the 1 of a keycap for a number.
 *
 * Before the fixes (main 4e73b8a8, these very tests): 147 tests, 126 FAIL,
 * 21 pass. Those that passed are the guards (a range between two units is
 * not widened, `~` on a unit of no case) and the tests of typing that the
 * runtime's joiners already let through (cause 11, the first key).
 *
 * The line of every case: `a` + the unit + `b c`. The units of the line are
 * five: a, the unit, b, a blank, c. A COLUMN is where the cursor stands,
 * counted in the units before it.
 *
 * THE CAUSES
 *   1. cursor-move — a column inside a unit was kept as it was.
 *   2. the buffer — a range could start or end inside a unit.
 *   3. buffer-delete, yank-chars — a count of characters was a count of
 *      UTF-16 code units.
 *   4. paste-after — "after the cursor" was one UTF-16 unit further.
 *   5. l, h and the arrows — one step was one UTF-16 unit.
 *   6. `a` (append) — "after the character" was one UTF-16 unit further.
 *   7. r with a count — COUNT characters were COUNT UTF-16 units; R mode
 *      replaced one UTF-16 unit and stepped one.
 *   8. Backspace in insert mode — "the character before" began one UTF-16
 *      unit earlier.
 *   9. dh — COUNT characters back were COUNT UTF-16 units back.
 *  10. `~` — the case of one UTF-16 code unit was changed.
 *  11. After typing a joiner the cursor went back inside what was typed
 *      (found when typing was opened, step 4).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, expectRight, type EditorFixture } from "../helpers/editor-fixture.ts";

const cp = (code: number): string => String.fromCodePoint(code);

const ACCENT = "e" + cp(0x301); // e with a combining acute accent — TWO UTF-16 units, one character
const ZWJ_LETTER = "a" + cp(0x200d); // a letter with a zero-width joiner — TWO UTF-16 units, one character

/** The units of the causes: one of every kind. */
const UNITS: ReadonlyArray<{ name: string; text: string }> = [
  { name: "😀", text: "😀" },
  { name: "the family 👨‍👩‍👧", text: "👨‍👩‍👧" },
  { name: "e with an accent", text: ACCENT },
  { name: "the keycap 1️⃣", text: "1️⃣" },
  { name: "a with a ZWJ", text: ZWJ_LETTER },
];

let fixture: EditorFixture;
let editor: Editor;
let bufferCount = 0;

beforeAll(async () => {
  fixture = await createEditorFixture();
  editor = fixture.editor;
});

afterAll(() => {
  fixture.dispose();
});

/** Evaluate T-Lisp in the editor; a failed evaluation fails the test. */
const tl = (source: string): string => {
  const result = editor.getInterpreter().execute(source) as { right?: { value: unknown }; left?: unknown };
  if (result.right === undefined) throw new Error(`T-Lisp failed: ${source} → ${JSON.stringify(result.left)}`);
  return String(result.right.value);
};

/** A fresh buffer with the line, the cursor at COLUMN of line 0. Returns the column count of the unit. */
const open = (unit: string, column: number): string => {
  bufferCount += 1;
  const line = `a${unit}b c`;
  editor.createBuffer(`cause-${bufferCount}`, `${line}\nsecond line`);
  editor.getInterpreter().execute(`(cursor-move 0 ${column})`);
  return line;
};

/** Type each key. */
const press = async (...keys: string[]): Promise<void> => {
  for (const key of keys) await editor.handleKey(key);
};

const line0 = (): string => tl("(buffer-line 0)");
const loneHalvesOf = (text: string): number =>
  (text.match(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g) ?? []).length;
const column = (): number => Number(tl("(cursor-column)"));

describe("#381 cause 1 — cursor-move kept a column inside a unit", () => {
  for (const unit of UNITS) {
    test(`cursor-move never leaves the cursor inside ${unit.name}`, () => {
      const line = `a${unit.text}b c`;
      // Column 1 is the unit's start; every column from 2 up to its end is inside it.
      open(unit.text, 0);
      for (let col = 2; col < 1 + unit.text.length; col++) {
        editor.getInterpreter().execute(`(cursor-move 0 ${col})`);
        expect(column(), `${unit.name}: cursor-move to column ${col}`).toBe(1);
      }
      expect(line0()).toBe(line);
    });
  }
});

describe("#381 cause 2 — the buffer's ranges take whole units", () => {
  for (const unit of UNITS) {
    const line = `a${unit.text}b c`;
    // The offsets inside the unit, and the one after it.
    const end = 1 + unit.text.length;

    test(`delete of a range that ends inside ${unit.name} takes the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      // [1, 2) — the first UTF-16 unit of the unit.
      const deleted = buffer.delete({ start: { line: 0, column: 1 }, end: { line: 0, column: 2 } });
      expect(expectRight(expectRight(deleted).getContent())).toBe("ab c");
    });

    test(`delete of a range that starts inside ${unit.name} takes the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      // [2, end) — the rest of the unit after its first UTF-16 unit.
      const deleted = buffer.delete({ start: { line: 0, column: 2 }, end: { line: 0, column: end } });
      expect(expectRight(expectRight(deleted).getContent())).toBe("ab c");
    });

    test(`getText of a range inside ${unit.name} reads the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      expect(expectRight(buffer.getText({ start: { line: 0, column: 1 }, end: { line: 0, column: 2 } }))).toBe(unit.text);
    });

    test(`replace of a range inside ${unit.name} replaces the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      const replaced = buffer.replace({ start: { line: 0, column: 1 }, end: { line: 0, column: 2 } }, "z");
      expect(expectRight(expectRight(replaced).getContent())).toBe("azb c");
    });

    test(`a range between two units is not widened (${unit.name})`, () => {
      const buffer = TextBufferImpl.create(line);
      // [0, 1) is `a` alone; [end, end + 1) is `b` alone.
      expect(expectRight(expectRight(buffer.delete({ start: { line: 0, column: 0 }, end: { line: 0, column: 1 } })).getContent())).toBe(`${unit.text}b c`);
      expect(expectRight(expectRight(buffer.delete({ start: { line: 0, column: end }, end: { line: 0, column: end + 1 } })).getContent())).toBe(`a${unit.text} c`);
    });

    test(`the T-Lisp range primitives never cut ${unit.name}`, () => {
      open(unit.text, 0);
      // What Backspace asks for today: the one UTF-16 unit before column `end`.
      expect(tl(`(buffer-delete-range 0 ${end - 1} 0 ${end})`)).toBe(unit.text);
      expect(line0()).toBe("ab c");
      open(unit.text, 0);
      // What a one-character overwrite asks for: the one UTF-16 unit at column 1.
      tl("(buffer-replace-range 0 1 0 2 \"z\")");
      expect(line0()).toBe("azb c");
      open(unit.text, 0);
      expect(tl("(buffer-get-range 0 1 0 2)")).toBe(unit.text);
    });
  }
});

describe("#381 cause 3 — buffer-delete and yank-chars count characters", () => {
  for (const unit of UNITS) {
    const line = `a${unit.text}b c`;
    const end = 1 + unit.text.length;

    test(`buffer-delete takes ${unit.name} as one character`, () => {
      open(unit.text, 1);
      expect(tl("(buffer-delete 1)")).toBe(unit.text);
      expect(line0()).toBe("ab c");
      open(unit.text, 0);
      expect(tl("(buffer-delete 1)")).toBe("a");
      expect(line0()).toBe(`${unit.text}b c`);
      open(unit.text, 0);
      expect(tl("(buffer-delete 2)")).toBe(`a${unit.text}`);
      expect(line0()).toBe("b c");
      open(unit.text, 0);
      expect(tl("(buffer-delete 5)")).toBe(line);
      expect(line0()).toBe("");
    });

    test(`yank-chars takes ${unit.name} as one character`, () => {
      const unnamed = String.fromCharCode(92, 34);
      open(unit.text, 0);
      tl("(yank-chars 1)");
      expect(tl(`(yank-register-get)`)).toBe("a");
      open(unit.text, 1);
      tl("(yank-chars 1)");
      expect(tl(`(get-register "${unnamed}")`)).toBe(unit.text);
      open(unit.text, 0);
      tl("(yank-chars 2)");
      expect(tl(`(get-register "${unnamed}")`)).toBe(`a${unit.text}`);
      expect(line0()).toBe(line);
    });
  }
});

describe("#381 cause 4 — paste-after pastes after the whole character", () => {
  for (const unit of UNITS) {
    test(`p lands after ${unit.name}, never inside it`, async () => {
      const end = 1 + unit.text.length;
      // On the unit: the copy follows the unit.
      open(unit.text, 1);
      await press("y", "l", "p");
      expect(line0()).toBe(`a${unit.text}${unit.text}b c`);
      expect(column()).toBe(end);
      // After the unit (on `b`): the copy follows `b`.
      open(unit.text, end);
      await press("y", "l", "p");
      expect(line0()).toBe(`a${unit.text}bb c`);
      expect(column()).toBe(end + 1);
    });
  }
});

describe("#381 cause 5 — l, h and the arrows step one character", () => {
  for (const unit of UNITS) {
    const end = 1 + unit.text.length;

    const step = async (from: number, key: string, expected: number, repeated = 1): Promise<void> => {
      open(unit.text, from);
      await press(...Array.from({ length: repeated }, () => key));
      expect(column(), `${unit.name}: ${key} from column ${from}`).toBe(expected);
    };

    test(`l over ${unit.name}`, async () => {
      await step(0, "l", 1);
      await step(1, "l", end);
      await step(0, "l", end, 2);
      await step(0, "l", end + 1, 3);
    });
    test(`h over ${unit.name}`, async () => {
      await step(end, "h", 1);
      await step(end, "h", 0, 2);
      await step(end + 1, "h", 1, 2);
    });
    test(`the arrows over ${unit.name}`, async () => {
      await step(1, "Right", end);
      await step(end, "Left", 1);
    });
  }
});

describe("#381 cause 6 — `a` appends after the whole character", () => {
  for (const unit of UNITS) {
    test(`a on ${unit.name}, then a letter`, async () => {
      const end = 1 + unit.text.length;
      open(unit.text, 1);
      await press("a", "z", "Escape");
      expect(line0()).toBe(`a${unit.text}zb c`);
      expect(column()).toBe(end + 1);
    });
  }
});

describe("#381 cause 7 — r and R mode count characters", () => {
  for (const unit of UNITS) {
    test(`r with a letter on ${unit.name}`, async () => {
      open(unit.text, 1);
      await press("r", "z");
      expect(line0()).toBe("azb c");
      expect(column()).toBe(1);
    });

    test(`2r with a letter on ${unit.name}: the unit and the next character`, async () => {
      open(unit.text, 1);
      await press("2", "r", "z");
      expect(line0()).toBe("azz c");
      expect(column()).toBe(2);
    });

    test(`2r on the last two characters when ${unit.name} is one of them`, async () => {
      // `2r` with one character left: one character is replaced.
      const end = 1 + unit.text.length;
      open(unit.text, end + 2);
      await press("2", "r", "z");
      expect(line0()).toBe(`a${unit.text}b z`);
      expect(column()).toBe(end + 2);
    });

    test(`R mode overwrites ${unit.name} whole and goes on after it`, async () => {
      const end = 1 + unit.text.length;
      open(unit.text, 1);
      await press("R", "z", "y", "Escape");
      expect(line0()).toBe("azy c");
      expect(column()).toBe(3);
    });

    test(`R mode over ${unit.name}, then Backspace goes back over the letter typed`, async () => {
      // On the unit: z replaces it whole and the cursor is after z. Backspace
      // goes back over z — to the unit's start — and the next letter takes
      // z's place, never the `a` before it.
      open(unit.text, 1);
      await press("R", "z", "Backspace", "y", "Escape");
      expect(line0()).toBe("ayb c");
      expect(column()).toBe(2);
    });
  }
});

describe("#381 cause 8 — Backspace in insert mode takes the whole character before", () => {
  for (const unit of UNITS) {
    test(`Backspace after ${unit.name}`, async () => {
      const end = 1 + unit.text.length;
      open(unit.text, end);
      await press("i", "Backspace", "Escape");
      expect(line0()).toBe("ab c");
      expect(column()).toBe(1);
      open(unit.text, end + 1);
      await press("i", "Backspace", "Backspace", "Escape");
      expect(line0()).toBe("a c");
      expect(column()).toBe(1);
    });
  }
});

describe("#381 cause 9 — dh takes COUNT characters before the cursor", () => {
  for (const unit of UNITS) {
    test(`dh after ${unit.name}`, async () => {
      const end = 1 + unit.text.length;
      open(unit.text, end);
      await press("d", "h");
      expect(line0()).toBe("ab c");
      // On the blank after `b`: dh takes `b`; 2dh takes `b` and the unit.
      open(unit.text, end + 1);
      await press("d", "h");
      expect(line0()).toBe(`a${unit.text} c`);
      open(unit.text, end + 1);
      await press("2", "d", "h");
      expect(line0()).toBe("a c");
    });

    test(`dh with a count from further right counts ${unit.name} as one character`, async () => {
      // x, y, the unit, a, b: from the blank after `b`, 3dh takes b, a and the unit.
      bufferCount += 1;
      editor.createBuffer(`cause-${bufferCount}`, `xy${unit.text}ab c`);
      editor.getInterpreter().execute(`(cursor-move 0 ${4 + unit.text.length})`);
      await press("3", "d", "h");
      expect(line0(), unit.name).toBe("xy c");
    });
  }
});

describe("#381 cause 10 — `~` changes the case of the whole character", () => {
  test("~ on e with an accent keeps the accent on the letter", async () => {
    open(ACCENT, 1);
    await press("~");
    expect(line0()).toBe(`aE${cp(0x301)}b c`);
    expect(column()).toBe(3);
  });

  test("~ on a unit that has no case leaves it alone; on a letter it changes the letter", async () => {
    for (const unit of UNITS) {
      const letter = /^[a-z]/.exec(unit.text)?.[0];
      open(unit.text, 1);
      await press("~");
      const after = letter === undefined ? unit.text : letter.toUpperCase() + unit.text.slice(1);
      expect(line0(), unit.name).toBe(`a${after}b c`);
    }
  });
});

describe("#381 cause 11 — after typing, the cursor goes on when the typed text joins the text after it", () => {
  // A joiner typed before an emoji completes BOTH its neighbours: the typed
  // emoji, the joiner and the emoji after it are one character, and the
  // column right after the joiner is inside it. The cursor rule of cause 1
  // reads an inside column as the character's START — so after the second
  // key of a family emoji typed before another family emoji the cursor went
  // back before the first key, and every key after it was inserted there:
  // the family came out reversed. After an insert the cursor goes ON
  // instead: to the end of the character the typed text joined. What is
  // typed lands in the order it was typed.
  const FAMILY = "👨‍👩‍👧";
  const JOINER = cp(0x200d);
  const boundaries = (line: string): number[] => {
    const columns = [0];
    let column = 0;
    for (const unit of Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line), (part) => part.segment)) {
      column += unit.length;
      columns.push(column);
    }
    return columns;
  };

  test("a joiner typed before an emoji: the cursor goes past the glued character", async () => {
    // a, the cursor, the family, b.
    open(FAMILY, 1);
    await press("i", "👨", "Escape");
    expect(line0()).toBe(`a👨${FAMILY}b c`);
    expect(column()).toBe(3);
    open(FAMILY, 1);
    await press("i", "👨", JOINER, "Escape");
    // The typed emoji, the joiner and the family (it begins with the same
    // emoji): ONE character of 11 UTF-16 units.
    expect(line0()).toBe(`a👨${JOINER}${FAMILY}b c`);
    expect(column()).toBe(12);
  });

  test("the whole family typed before the family lands in the order it was typed", async () => {
    open(FAMILY, 1);
    await press("i", ...Array.from(FAMILY), "Escape");
    expect(line0()).toBe(`a👨${JOINER}${FAMILY}👩${JOINER}👧b c`);
    expect(loneHalvesOf(line0())).toBe(0);
    expect(column()).toBe(line0().indexOf("b"));
  });

  test("the cursor is on the boundary of a character after every key", async () => {
    open(FAMILY, 1);
    await press("i");
    let typed = "";
    for (const key of [...Array.from(FAMILY), ...Array.from("🇯🇵")]) {
      await press(key);
      typed += key;
      expect(boundaries(line0()), `after ${JSON.stringify(typed)}`).toContain(column());
    }
    await press("Escape");
  });

  test("a flag typed before the same flag: two regional pairs, each one character", async () => {
    open("🇯🇵", 1);
    await press("i", "🇯", "🇵", "Escape");
    // The typed 🇯 pairs with the 🇯 after it; the two 🇵 pair.
    expect(line0()).toBe("a🇯🇯🇵🇵b c");
    expect(column()).toBe(9);
  });

  test("a letter with an accent typed before the same letter: two characters", async () => {
    const accent = "e" + cp(0x301);
    open(accent, 1);
    await press("i", "e", cp(0x301), "Escape");
    expect(line0()).toBe(`ae${cp(0x301)}${accent}b c`);
    expect(column()).toBe(3);
  });

  test("R mode: the emoji typed replaces the character; its joiner and the next emoji complete it", async () => {
    open(FAMILY, 1);
    await press("R", "👨", JOINER, "👩", "Escape");
    // 👨 replaces the family; the joiner and 👩 join the emoji typed.
    expect(line0()).toBe(`a👨${JOINER}👩b c`);
    expect(column()).toBe(6);
  });
});

describe("#381 cause 12 — a command that reads a slice and writes it back reads whole characters", () => {
  // v ~ on an emoji read ONE UTF-16 unit of it with (substring …) and wrote
  // that half back over the range — which the buffer rounds to the whole
  // emoji. A half was written where the whole emoji had been: U+FFFD
  // (step 5). The read now uses buffer-get-range, which rounds as the write
  // does.
  const FAMILY = "👨‍👩‍👧";
  const ACCENT = "e" + cp(0x301);

  for (const [label, keys, expected] of [
    ["v ~", ["v", "~"], "a😀b c"],
    ["v U", ["v", "U"], "a😀b c"],
    ["v u", ["v", "u"], "a😀b c"],
    ["v l ~", ["v", "l", "~"], "a😀B c"],
    ["v l U", ["v", "l", "U"], "a😀B c"],
    ["v e U", ["v", "e", "U"], "a😀B c"],
  ] as const) {
    test(`${label} on the emoji leaves it whole`, async () => {
      open("😀", 1);
      await press(...keys);
      expect(line0()).toBe(expected);
      expect(loneHalvesOf(line0())).toBe(0);
    });
  }

  test("on a family emoji, a flag, a skin tone and a keycap", async () => {
    for (const unit of [FAMILY, "🇯🇵", "👍🏽", "1️⃣"]) {
      open(unit, 1);
      await press("v", "l", "~");
      expect(line0(), unit).toBe(`a${unit}B c`);
      expect(loneHalvesOf(line0())).toBe(0);
      open(unit, 1);
      await press("v", "U");
      expect(line0(), unit).toBe(`a${unit}b c`);
      open(unit, 1);
      await press("v", "e", "u");
      expect(line0(), unit).toBe(`a${unit}b c`);
    }
  });

  test("the case transforms keep the accent on its letter", async () => {
    open(ACCENT, 1);
    await press("v", "~");
    expect(line0()).toBe(`aE${cp(0x301)}b c`);
    open(ACCENT, 1);
    await press("v", "l", "U");
    expect(line0()).toBe(`aE${cp(0x301)}B c`);
    open(ACCENT, 1);
    await press("v", "u");
    expect(line0()).toBe(`ae${cp(0x301)}b c`);
  });
});

describe("#381 cause 12b — `.` repeats ~ and r by characters", () => {
  test("`~` then `.`: the emoji has no case and stays whole", async () => {
    open("😀", 0);
    await press("~");
    expect(line0()).toBe("A😀b c");
    await press(".");
    expect(line0()).toBe("A😀b c");
    expect(loneHalvesOf(line0())).toBe(0);
    open("😀", 0);
    await press("2", "~");
    expect(line0()).toBe("A😀b c");
    expect(column()).toBe(3);
  });

  test("`r` then `.` replaces the same number of characters", async () => {
    // 2r z: a and the emoji become z. `.` replaces two characters again.
    open("😀", 0);
    await press("2", "r", "z");
    expect(line0()).toBe("zzb c");
    await press(".");
    // the second z and the b become zz
    expect(line0()).toBe("zzz c");
    expect(column()).toBe(2);
    // r on the emoji, one right, `.`: one character.
    open("😀", 0);
    await press("r", "z", "l", ".");
    expect(line0()).toBe("zzb c");
  });
});

describe("#381 cause 13 — the text changes under the cursor", () => {
  // :%s/😀/👍🏽/g replaces the character at the cursor's column by a longer
  // one; the cursor's column stayed where it was — inside the new character.
  // The cursor rule is read again whenever the buffer changes.
  test("after :%s the cursor is on a character's start", async () => {
    open("😀", 1);
    for (const key of Array.from(":%s/😀/👍🏽/g")) await editor.handleKey(key);
    await editor.handleKey("Enter");
    expect(line0()).toBe("a👍🏽b c");
    expect(column()).toBe(1);
    await press("l");
    expect(column()).toBe(5);
  });

  test("typing a combining mark after a letter keeps the cursor after it", async () => {
    // The buffer changes under the cursor before the cursor is set: the
    // insert places the cursor from the column the text went in at, not
    // from a cursor read after the buffer changed.
    open("x", 1);
    await press("i", "e", cp(0x301), "s", "Escape");
    expect(line0()).toBe(`ae${cp(0x301)}sxb c`);
    expect(column()).toBe(4);
  });
});

describe("#381 cause 14 — f, t and transpose-chars walk characters", () => {
  test("f with an emoji finds the emoji; t stops on the character before its target", async () => {
    open("😀", 0);
    await press("f", "😀");
    expect(column()).toBe(1);
    open("😀", 0);
    await press("t", "b");
    expect(column()).toBe(1); // the character before b is the emoji: the cursor is on its start
    open("😀", 0);
    await press("f", "c");
    expect(column()).toBe(5);
    open("😀", 0);
    await press("t", "c");
    expect(column()).toBe(4);
  });

  test("F and T back onto an emoji", async () => {
    open("😀", 5);
    await press("F", "😀");
    expect(column()).toBe(1);
    open("😀", 5);
    await press("T", "a");
    expect(column()).toBe(1);
    open("😀", 5);
    await press("T", "b");
    expect(column()).toBe(4); // after b is the blank
  });

  test("a target that begins with the same half as the emoji is not a match for a half", async () => {
    // 😁 and 😀 share their first UTF-16 half.
    open("😀", 0);
    await press("f", "😁");
    expect(column()).toBe(0); // not found
    expect(String(editor.getState().statusMessage ?? "")).toMatch(/not found/i);
  });

  test("transpose-chars swaps whole characters, and the cursor follows", async () => {
    // a 😀 | b  →  a b 😀 |
    open("😀", 3);
    tl("(transpose-chars)");
    expect(line0()).toBe("ab😀 c");
    expect(column()).toBe(4);
    tl("(transpose-chars)");
    expect(line0()).toBe("ab 😀c");
    expect(column()).toBe(5);
    expect(loneHalvesOf(line0())).toBe(0);
  });

  test("transpose-chars moves an accented letter as one character", async () => {
    editor.createBuffer("cause-transpose", `xy e${cp(0x301)}z `);
    tl("(cursor-move 0 2)");
    tl("(transpose-chars)");
    expect(line0()).toBe(`x ye${cp(0x301)}z `);
    expect(column()).toBe(3); // after the swapped pair: y and the blank
    tl("(cursor-move 0 6)");
    tl("(transpose-chars)");
    // z and the blank after it are swapped; the accented letter did not move.
    expect(line0()).toBe(`x ye${cp(0x301)} z`);
  });
});

describe("#381 cause 15 — the word scans walk characters", () => {
  // A character of the word class by its first code point: a keycap (1 + its
  // selector + its cap), a letter with a combining accent. The scans read
  // one UTF-16 unit at a time, so a word stopped at the accent of its last
  // letter (dw left the blank after the word) or at the selector of a keycap.
  const ACCENT = "e" + cp(0x301);
  const KEYCAP = "1" + cp(0xfe0f) + cp(0x20e3);

  /** Type KEYS on LINE with the cursor at column AT; return the line and the cursor. */
  const on = async (line: string, at: number, ...keys: string[]): Promise<{ line: string; column: number }> => {
    editor.createBuffer(`cause-words-${++bufferCount}`, line);
    editor.getInterpreter().execute(`(cursor-move 0 ${at})`);
    await press(...keys);
    const seen = { line: line0(), column: column() };
    for (let i = 0; i < 3 && editor.getState().mode !== "normal"; i++) await editor.handleKey("Escape");
    return seen;
  };

  test("dw eats the blank after a word whose last letter carries an accent", async () => {
    expect(await on("cafe au lait", 0, "d", "w")).toEqual({ line: "au lait", column: 0 });
    expect(await on(`caf${ACCENT} au lait`, 0, "d", "w")).toEqual({ line: "au lait", column: 0 });
    expect(await on("caf" + ACCENT + " au lait", 0, "d", "w")).toEqual({ line: "au lait", column: 0 });
  });

  test("cw, dw and de on a word that holds a keycap", async () => {
    expect(await on("apb c", 0, "d", "w")).toEqual({ line: "c", column: 0 });
    expect(await on(`a${KEYCAP}b c`, 0, "d", "w")).toEqual({ line: "c", column: 0 });
    expect(await on("apb c", 0, "c", "w", "z", "Escape")).toEqual({ line: "z c", column: 1 });
    expect(await on(`a${KEYCAP}b c`, 0, "c", "w", "z", "Escape")).toEqual({ line: "z c", column: 1 });
    expect(await on("apb c", 0, "d", "e")).toEqual({ line: " c", column: 0 });
    expect(await on(`a${KEYCAP}b c`, 0, "d", "e")).toEqual({ line: " c", column: 0 });
  });

  test("the motions w, b, e over a word that holds a keycap or an accented letter", async () => {
    // e: the end of the word is its last letter
    expect((await on("apb c", 0, "e")).column).toBe(2);
    expect((await on(`a${KEYCAP}b c`, 0, "e")).column).toBe(1 + KEYCAP.length);
    expect((await on(`caf${ACCENT} au`, 0, "e")).column).toBe(3);
    // w: the start of the next word
    expect((await on("apb c", 0, "w")).column).toBe(4);
    expect((await on(`a${KEYCAP}b c`, 0, "w")).column).toBe(1 + KEYCAP.length + 2);
    // b: the start of the word
    expect((await on("apb c", 3, "b")).column).toBe(0);
    expect((await on(`a${KEYCAP}b c`, 1 + KEYCAP.length + 1, "b")).column).toBe(0);
    // W and B: a blank-delimited WORD
    expect((await on(`a${KEYCAP}b c`, 0, "W")).column).toBe(1 + KEYCAP.length + 2);
    expect((await on(`x ${KEYCAP} y`, 4 + KEYCAP.length, "B")).column).toBe(2);
  });

  test("aw and iw around an accented letter, and around a keycap", async () => {
    expect((await on("x e y", 2, "d", "a", "w")).line).toBe("x y");
    expect((await on(`x ${ACCENT} y`, 2, "d", "a", "w")).line).toBe("x y");
    expect((await on("x 1 y", 2, "d", "a", "w")).line).toBe("x y");
    expect((await on(`x ${KEYCAP} y`, 2, "d", "a", "w")).line).toBe("x y");
    expect((await on(`x ${ACCENT} y`, 2, "v", "i", "w", "d")).line).toBe("x  y");
    expect((await on(`x ${KEYCAP} y`, 2, "v", "i", "w", "d")).line).toBe("x  y");
  });

  test("yw then p, and the visual e motion, on a word with an accented last letter", async () => {
    const yanked = await on(`caf${ACCENT} au`, 0, "y", "w", "p");
    // yw takes the word without the blank after it (as on cafe); p pastes after the first character.
    expect(yanked.line).toBe(`ccaf${ACCENT}af${ACCENT} au`);
    expect((await on("cafe au", 0, "y", "w", "p")).line).toBe("ccafeafe au");
    expect((await on("cafe au", 0, "v", "e", "d")).line).toBe(" au");
    expect((await on(`caf${ACCENT} au`, 0, "v", "e", "d")).line).toBe(" au");
  });
});

describe("#381 cause 16 — C-a does not take the digit of a keycap for a number", () => {
  test("a keycap stays; a number still counts", async () => {
    const KEYCAP = "1" + cp(0xfe0f) + cp(0x20e3);
    open(KEYCAP, 0);
    await press("C-a");
    expect(line0()).toBe(`a${KEYCAP}b c`);
    expect(String(editor.getState().statusMessage ?? "")).toMatch(/No number/i);
    // the number after it is found
    open(KEYCAP, 0);
    editor.getInterpreter().execute('(buffer-replace-range 0 5 0 5 " 41")');
    await press("C-a");
    expect(line0()).toBe(`a${KEYCAP}b 42 c`);
    open("x", 0);
    await press("C-a");
    expect(line0()).toBe("axb c");
  });
});

describe("#381 cause 18 — a replacement over a range that starts inside a character lands where the character was", () => {
  // The second grading round: (buffer-replace-range 0 2 0 3 "z") on a😀b gave
  // abz. The primitive deleted the range — rounded outwards to the whole
  // emoji — and then inserted the text at the start column it was GIVEN
  // (2), not where the deleted range began (1). Before the fix the first
  // test failed at its first line (abz, not azb) and the guard after it
  // passed.
  const UNITS = ["😀", "👨‍👩‍👧", "🇯🇵", "👍🏽", "1️⃣", "e" + cp(0x301), "a" + cp(0x200d), "%"];

  /** (buffer-replace-range L1 C1 L2 C2 TEXT) on a fresh buffer holding LINES; returns what it gave. */
  const replace = (lines: string[], l1: number, c1: number, l2: number, c2: number, text: string): { given: string; text: string } => {
    editor.createBuffer(`cause-replace-${++bufferCount}`, lines.join("\n"));
    // the texts of these tests hold letters and line breaks only
    const literal = `"${text.replace(/\n/g, "\\n")}"`;
    const given = tl(`(condition-case err (progn (buffer-replace-range ${l1} ${c1} ${l2} ${c2} ${literal}) "ok") (error (e) "ERR"))`);
    return { given, text: tl("(buffer-text)") };
  };

  test("a range that starts inside the character replaces the whole character, where it was", () => {
    for (const unit of UNITS) {
      const end = 1 + unit.length;
      // start inside (for a one-code-unit unit the start is its own start), end at its end
      if (unit.length > 1) expect(replace([`a${unit}b c`], 0, 2, 0, end, "z"), unit).toEqual({ given: "ok", text: "azb c" });
      // both ends inside
      if (unit.length > 2) expect(replace([`a${unit}b c`], 0, 2, 0, 3, "z"), unit).toEqual({ given: "ok", text: "azb c" });
      // an empty range inside: the character
      if (unit.length > 1) expect(replace([`a${unit}b c`], 0, 2, 0, 2, "z"), unit).toEqual({ given: "ok", text: "azb c" });
      // the whole character by its own columns
      expect(replace([`a${unit}b c`], 0, 1, 0, end, "z"), unit).toEqual({ given: "ok", text: "azb c" });
      // an empty replacement: the character goes
      expect(replace([`a${unit}b c`], 0, 1, 0, end, ""), unit).toEqual({ given: "ok", text: "ab c" });
      // a replacement of several characters and of several lines
      expect(replace([`a${unit}b c`], 0, 1, 0, end, "xy"), unit).toEqual({ given: "ok", text: "axyb c" });
      expect(replace([`a${unit}b c`], 0, 1, 0, end, "x\ny"), unit).toEqual({ given: "ok", text: "ax\nyb c" });
    }
  });

  test("a range on a boundary, and one over two lines, are replaced as they were", () => {
    expect(replace(["ab😀cd", "xy👍z"], 0, 1, 0, 2, "Q").text).toBe("aQ😀cd\nxy👍z");
    expect(replace(["ab😀cd", "xy👍z"], 0, 2, 1, 1, "Q").text).toBe("abQy👍z");
    // the start of a two-line range inside the emoji on the first line (column 3): the emoji whole
    expect(replace(["ab😀cd", "xy👍z"], 0, 3, 1, 1, "Q").text).toBe("abQy👍z");
    // the start at the emoji's end (column 4): the emoji stays
    expect(replace(["ab😀cd", "xy👍z"], 0, 4, 1, 1, "Q").text).toBe("ab😀Qy👍z");
    // the end inside the emoji of the second line: whole
    expect(replace(["ab", "xy👍z"], 0, 1, 1, 3, "Q").text).toBe("aQz");
  });

  test("a range that cannot be replaced is refused, and the buffer is as it was", () => {
    const before = ["a😀b c", "xy👍z"];
    const bad = replace(before, 0, 5, 0, 2, "z");
    expect(bad.given).toMatch(/^ERR/);
    expect(bad.text).toBe(before.join("\n"));
    const off = replace(before, 9, 0, 9, 1, "z");
    expect(off.given).toMatch(/^ERR/);
    expect(off.text).toBe(before.join("\n"));
  });

  test(":%s replaces each match where the match was — the first half an emoji that a regex dot takes", async () => {
    // The regex dot matches half an emoji (FOUND ON THE WAY): the first match
    // [1,2) is the whole emoji by the range rule. It is replaced where the
    // emoji stood.
    open("😀", 0);
    for (const key of Array.from(":%s/./z/g")) await editor.handleKey(key);
    await editor.handleKey("Enter");
    expect(line0()).not.toContain("\ud83d");
    expect(loneHalvesOf(line0())).toBe(0);
    // what the dot matches after the first half is the regex's affair (FOUND
    // ON THE WAY): here only the emoji's own replacement is asked for
    expect(line0()).not.toMatch(/\uFFFD/);
    // a match that is the whole emoji
    open("😀", 0);
    for (const key of Array.from(":%s/😀/👍/g")) await editor.handleKey(key);
    await editor.handleKey("Enter");
    expect(line0()).toBe("a👍b c");
  });
});

describe("#381 — the scan primitives the T-Lisp commands ask", () => {
  const L = "(buffer-line 0)";
  const family = "👨\u200d👩\u200d👧";

  test("column-after-chars: the column COUNT characters after a column", () => {
    open(family, 0);
    // The family is 8 UTF-16 units: a is column 0, the family 1 to 8, b 9,
    // the blank 10, c 11, the end of the line 12.
    expect(tl(`(column-after-chars ${L} 0 1)`)).toBe("1");
    expect(tl(`(column-after-chars ${L} 1 1)`)).toBe("9");
    expect(tl(`(column-after-chars ${L} 0 2)`)).toBe("9");
    expect(tl(`(column-after-chars ${L} 0 4)`)).toBe("11");
    expect(tl(`(column-after-chars ${L} 0 9)`)).toBe("12"); // stops at the end of the text
    expect(tl(`(column-after-chars ${L} 2 1)`)).toBe("9"); // a column inside the unit is that unit's
    expect(tl(`(column-after-chars ${L} 0 0)`)).toBe("0"); // no character
  });

  test("column-before-chars: the column COUNT characters before a column", () => {
    open(family, 0);
    expect(tl(`(column-before-chars ${L} 9 1)`)).toBe("1");
    expect(tl(`(column-before-chars ${L} 9 2)`)).toBe("0");
    expect(tl(`(column-before-chars ${L} 12 4)`)).toBe("1");
    expect(tl(`(column-before-chars ${L} 12 9)`)).toBe("0"); // stops at column 0
    expect(tl(`(column-before-chars ${L} 5 1)`)).toBe("0"); // a column inside the unit is that unit's start
  });

  test("any text, not only a line of the buffer: a minibuffer's input", () => {
    expect(tl(`(column-after-chars "a${family}b" 0 2)`)).toBe("9");
    expect(tl(`(column-before-chars "a${family}b" 9 1)`)).toBe("1");
    expect(tl(`(column-before-chars "xé" 2 1)`)).toBe("1");
  });

  test("an empty text and a column past the end", () => {
    editor.createBuffer("cause-blank", "\nsecond");
    expect(tl(`(column-after-chars ${L} 0 1)`)).toBe("0");
    expect(tl(`(column-before-chars ${L} 0 1)`)).toBe("0");
    expect(tl(`(column-after-chars (buffer-line 1) 2 1)`)).toBe("3");
    expect(tl(`(column-before-chars (buffer-line 1) 2 1)`)).toBe("1");
    expect(tl(`(column-after-chars (buffer-line 1) 11 1)`)).toBe("6"); // a column past the end is the end
    expect(tl(`(column-before-chars (buffer-line 1) 11 1)`)).toBe("5");
    expect(tl(`(column-before-chars (buffer-line 1) 11 3)`)).toBe("3");
  });

  test("a wrong argument is refused, typed", () => {
    expect(tl(`(condition-case nil (progn (column-after-chars 0 0 1) "no") (error (e) "yes"))`)).toBe("yes");
    expect(tl(`(condition-case nil (progn (column-before-chars "a" "b" 1) "no") (error (e) "yes"))`)).toBe("yes");
    expect(tl(`(condition-case nil (progn (column-after-chars "a" 0) "no") (error (e) "yes"))`)).toBe("yes");
  });

  test("char-joins-before: does a key complete the character before the cursor?", () => {
    const joins = (text: string, column: number, key: string): string => {
      // the source of a T-Lisp string: no quote, no backslash, no control character in these keys
      expect(key).not.toMatch(/["\\\x00-\x1f]/);
      expect(text).not.toMatch(/["\\\x00-\x1f]/);
      return tl(`(if (char-joins-before "${text}" ${column} "${key}") "yes" "no")`);
    };
    // A mark, a joiner, a modifier, a variation selector, the second flag: they complete.
    expect(joins("e", 1, cp(0x301))).toBe("yes");
    expect(joins("a", 1, cp(0x200d))).toBe("yes");
    expect(joins("a" + cp(0x200d), 2, "b")).toBe("no"); // after a joiner, a letter is a new character
    expect(joins("👍", 2, cp(0x1f3fd))).toBe("yes");
    // A repeated modifier stays in the cluster: the runtime's answer, and
    // the rule is the runtime's.
    expect(joins("👍" + cp(0x1f3fd), 4, cp(0x1f3fd))).toBe("yes");
    expect(joins("1", 1, cp(0xfe0f))).toBe("yes");
    expect(joins("1" + cp(0xfe0f), 2, cp(0x20e3))).toBe("yes");
    expect(joins("🇯", 2, "🇵")).toBe("yes");
    expect(joins("🇯🇵", 4, "🇵")).toBe("no"); // the third flag starts a new one
    // A letter, an emoji, a blank: they do not.
    expect(joins("e", 1, "a")).toBe("no");
    expect(joins("e", 1, "😀")).toBe("no");
    expect(joins("ab", 2, " ")).toBe("no");
    expect(joins("ab", 2, cp(0x301) + "x".slice(0, 0))).toBe("yes"); // a mark joins, even at the end of the text
    // Nothing before the cursor: nothing to complete.
    expect(joins("ab", 0, cp(0x301))).toBe("no");
    expect(joins("", 0, cp(0x301))).toBe("no");
    expect(joins("ab", 2, "")).toBe("no");
    // A column past the end is the end.
    expect(joins("e", 9, cp(0x301))).toBe("yes");
  });
});
