/**
 * edit-units-causes.test.ts — #381: one test for each CAUSE found under the
 * acceptance matrix (test/unit/edit-units.test.ts).
 *
 * The matrix says what is wrong; this file says WHERE. Each test names the
 * primitive that computed "one character" as one UTF-16 code unit — or the
 * cursor that would stand inside a character — and what it answers now.
 * Before the fixes (main 4e73b8a8): 110 tests, 104 FAIL, 6 pass. The tests
 * that passed are the guards: a range between two units is not widened
 * (cause 2), `~` on a unit of no case (cause 10).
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
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, type EditorFixture } from "../helpers/editor-fixture.ts";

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
      expect(deleted.right.getContent().right).toBe("ab c");
    });

    test(`delete of a range that starts inside ${unit.name} takes the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      // [2, end) — the rest of the unit after its first UTF-16 unit.
      const deleted = buffer.delete({ start: { line: 0, column: 2 }, end: { line: 0, column: end } });
      expect(deleted.right.getContent().right).toBe("ab c");
    });

    test(`getText of a range inside ${unit.name} reads the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      expect(buffer.getText({ start: { line: 0, column: 1 }, end: { line: 0, column: 2 } }).right).toBe(unit.text);
    });

    test(`replace of a range inside ${unit.name} replaces the whole unit`, () => {
      const buffer = TextBufferImpl.create(line);
      const replaced = buffer.replace({ start: { line: 0, column: 1 }, end: { line: 0, column: 2 } }, "z");
      expect(replaced.right.getContent().right).toBe("azb c");
    });

    test(`a range between two units is not widened (${unit.name})`, () => {
      const buffer = TextBufferImpl.create(line);
      // [0, 1) is `a` alone; [end, end + 1) is `b` alone.
      expect(buffer.delete({ start: { line: 0, column: 0 }, end: { line: 0, column: 1 } }).right.getContent().right).toBe(`${unit.text}b c`);
      expect(buffer.delete({ start: { line: 0, column: end }, end: { line: 0, column: end + 1 } }).right.getContent().right).toBe(`a${unit.text} c`);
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

describe("#381 — the two scan primitives the T-Lisp motions ask", () => {
  test("column-after-chars: the column COUNT characters after a column", () => {
    open("👨‍👩‍👧", 0);
    // The family is 8 UTF-16 units: a is column 0, the family 1 to 8, b 9,
    // the blank 10, c 11, the end of the line 12.
    expect(tl("(column-after-chars 0 0 1)")).toBe("1");
    expect(tl("(column-after-chars 0 1 1)")).toBe("9");
    expect(tl("(column-after-chars 0 0 2)")).toBe("9");
    expect(tl("(column-after-chars 0 0 4)")).toBe("11");
    expect(tl("(column-after-chars 0 0 9)")).toBe("12"); // stops at the end of the line
    expect(tl("(column-after-chars 0 2 1)")).toBe("9"); // a column inside the unit is that unit's
  });

  test("column-before-chars: the column COUNT characters before a column", () => {
    open("👨‍👩‍👧", 0);
    expect(tl("(column-before-chars 0 9 1)")).toBe("1");
    expect(tl("(column-before-chars 0 9 2)")).toBe("0");
    expect(tl("(column-before-chars 0 12 4)")).toBe("1");
    expect(tl("(column-before-chars 0 12 9)")).toBe("0"); // stops at column 0
    expect(tl("(column-before-chars 0 5 1)")).toBe("0"); // a column inside the unit is that unit's start
  });

  test("a blank line and a column past the end", () => {
    editor.createBuffer("cause-blank", "\nsecond");
    expect(tl("(column-after-chars 0 0 1)")).toBe("0");
    expect(tl("(column-before-chars 0 0 1)")).toBe("0");
    expect(tl("(column-after-chars 1 2 1)")).toBe("3");
    expect(tl("(column-before-chars 1 2 1)")).toBe("1");
    expect(tl("(column-after-chars 1 11 1)")).toBe("6"); // a column past the end is the end
    expect(tl("(column-before-chars 1 11 1)")).toBe("5");
  });
});
