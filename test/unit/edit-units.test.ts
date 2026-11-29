/**
 * edit-units.test.ts — #381: the acceptance matrix of the character units.
 *
 * THE RULE (the user's decision of 2026-11-29): ONE character is what the
 * terminal draws as one character — the rule of the render family (#379).
 * So `x` on a family emoji removes the whole family, and Backspace after
 * `e` + a combining accent removes both.
 *
 * THE LINE of every case is `a` + UNIT + `b c`, then a second line. The
 * cursor starts BEFORE the unit (on `a`), ON it, or AFTER it (on `b`).
 * The line is read as a list of UNITS — five atoms — and every command is
 * written as a function of that list: which atoms go, where the cursor
 * lands. The buffer must show exactly that.
 *
 * WHAT IS CHECKED after every command:
 *   1. no lone surrogate half in the buffer;
 *   2. every character the text still has is a whole unit (the text
 *      segments into exactly the units the rule says are left);
 *   3. the cursor is never inside a unit (and is where the rule says);
 *   4. for a delete, exactly what the rule says is gone — and the register
 *      holds it, whole.
 *
 * THE UNITS: 😀, 👍, the family 👨‍👩‍👧, the flag 🇯🇵, 👍 with a skin tone, the
 * keycap 1️⃣, `e` + a combining acute accent, 中, 《, a letter with a ZWJ
 * (`a` + U+200D — ONE unit of two UTF-16 units; the runtime keeps the joiner
 * with its letter), and `%` — plain ASCII, the control. The first test pins
 * that the runtime reads each of them as ONE unit in the line.
 *
 * THE ORACLE is the runtime's own segmenter (`Intl.Segmenter`), used here
 * directly — never through the editor's code.
 *
 * ── WHAT IT REPORTS ON THE CODE BEFORE #381 (main 4e73b8a8) ──
 * Recorded on 2026-11-29, before any fix. A CASE is one command at one
 * cursor position with one count, on one unit.
 *   tests .......... 471: 289 pass, 182 FAIL
 *   cases .......... 1 895 ran, 332 FAIL — on the 8 units of more than one
 *                    UTF-16 unit
 *                    (the one-unit units 中, 《 and % fail nothing)
 *   what the 332 cases show (a case can show several):
 *     a lone surrogate half left in the text ........ 100
 *     a lone surrogate half in the register .......... 55
 *     the cursor inside a unit ...................... 99
 *     the cursor on a boundary, but not where the
 *     rule says ..................................... 103
 *     the text is not what the rule says ............ 227
 *     the register is not what the rule says ........ 120
 *   where:
 *     x, X, s, dl, dh, yl — one UTF-16 unit is taken for one character, so
 *       a half of the emoji stays (x on it, X after it, s, dl) or goes
 *       (Backspace in insert and in replace mode, dh); on a joined unit the
 *       first code point is taken and the joiner, the mark or the rest of
 *       the sequence stays
 *     r — the first code unit of the unit is replaced, the rest stays
 *       attached to the letter
 *     yl p, yl P, yw p — the copy lands one UTF-16 unit after the cursor:
 *       inside the unit there
 *     ~ — the accent of `e` + accent is left alone on the next letter
 *     R mode — a typed letter replaces one UTF-16 unit of the unit
 *     l, h, Left, Right, t — the cursor stops inside the unit
 *     insert type — the unit is refused: "Unbound key", the buffer keeps
 *       the first code point only when it is one UTF-16 unit (e of
 *       e + accent), and nothing for an emoji
 *     (cursor-move LINE COL) — a column inside a unit is kept as it is
 * ── END OF THE RECORD ──
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, type EditorFixture } from "../helpers/editor-fixture.ts";

// ── the oracle ────────────────────────────────────────────────────────────

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The units of TEXT as the runtime draws them. */
const unitsOf = (text: string): string[] =>
  Array.from(segmenter.segment(text), (part) => part.segment);

/** The number of lone surrogate halves in TEXT (a high half not followed by a low one, or the reverse). */
const loneHalves = (text: string): number =>
  (text.match(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g) ?? []).length;

/** The columns of LINE a cursor may stand at: the start of every unit, then the end of the line. */
const boundariesOf = (line: string): number[] => {
  const columns = [0];
  let column = 0;
  for (const unit of unitsOf(line)) {
    column += unit.length;
    columns.push(column);
  }
  return columns;
};

const cp = (code: number): string => String.fromCodePoint(code);

/** The rule of typing, on a line: each key goes in at the cursor, and the
 *  cursor is then the first boundary at or after the end of that key. */
const typeKeys = (line: string, cursor: number, keys: readonly string[]): { text: string; cursor: number } => {
  let text = line;
  let at = cursor;
  for (const key of keys) {
    text = text.slice(0, at) + key + text.slice(at);
    const end = at + key.length;
    at = boundariesOf(text).find((boundary) => boundary >= end) ?? text.length;
  }
  return { text, cursor: at };
};

/** The units of the matrix. `name` is for the test titles. */
const UNITS: ReadonlyArray<{ name: string; text: string }> = [
  { name: "emoji 😀", text: "😀" },
  { name: "thumbs 👍", text: "👍" },
  { name: "family 👨‍👩‍👧", text: "👨‍👩‍👧" },
  { name: "flag 🇯🇵", text: "🇯🇵" },
  { name: "thumbs with a skin tone 👍🏽", text: "👍🏽" },
  { name: "keycap 1️⃣", text: "1️⃣" },
  { name: "e with a combining accent", text: "e" + cp(0x301) },
  { name: "中", text: "中" },
  { name: "《", text: "《" },
  { name: "a letter with a ZWJ", text: "a" + cp(0x200d) },
  { name: "ASCII %", text: "%" },
];

const SECOND_LINE = "second line";

/** The first code point of a unit is a word character (the word motions treat the unit as a word). */
const isWordUnit = (unit: string): boolean => /^[a-zA-Z0-9_]/.test(unit);

// ── the atoms model ───────────────────────────────────────────────────────
// A case's expectation: the units of the first line after the command, the
// cursor as a UNIT index (the line's length in units = the end of the line),
// the register, the mode.

interface Expectation {
  readonly units: readonly string[];
  readonly cursor: number;
  readonly register?: string;
  readonly mode?: "normal" | "insert";
  /** The first line is joined with the second one (J). */
  readonly joined?: boolean;
  /** The line is cleared and the second line keeps the cursor's line index (S). */
  readonly cleared?: boolean;
  /** Names the case at the start of every defect line (the test's own words). */
  readonly label?: string;
}

type Model = (units: readonly string[], cursor: number, count: number) => Expectation;

/** Remove COUNT units from INDEX on (never past the end of the line). */
const cut = (units: readonly string[], index: number, count: number): {
  left: readonly string[];
  gone: readonly string[];
} => {
  const end = Math.min(units.length, index + count);
  return { left: [...units.slice(0, index), ...units.slice(end)], gone: units.slice(index, end) };
};

const MODELS: Readonly<Record<string, Model>> = {
  // x — delete COUNT units at the cursor
  x: (u, i, n) => {
    const { left, gone } = cut(u, i, n);
    return { units: left, cursor: Math.min(i, left.length), register: gone.join("") };
  },
  // X — delete the unit before the cursor. `X` does not read a count today
  // (a count typed first changes nothing — see FOUND ON THE WAY in the
  // report of #381).
  X: (u, i) =>
    i === 0
      ? { units: u, cursor: 0 }
      : { units: [...u.slice(0, i - 1), ...u.slice(i)], cursor: i - 1, register: u[i - 1]! },
  // s{z} — delete COUNT units, type a letter, Escape
  s: (u, i, n) => ({ units: [...u.slice(0, i), "z", ...u.slice(Math.min(u.length, i + n))], cursor: i + 1 }),
  // S — the line goes, insert mode
  S: (u) => ({ units: [], cursor: 0, register: u.join("") + "\n", mode: "insert" }),
  // r{z} — COUNT units become COUNT letters, the cursor on the last one
  r: (u, i, n) => {
    const count = Math.min(n, u.length - i);
    return { units: [...u.slice(0, i), ..."z".repeat(count).split(""), ...u.slice(i + count)], cursor: i + count - 1 };
  },
  // ~ — the case of the unit at the cursor, then one unit right (stays on the last unit)
  "~": (u, i) => {
    const first = u[i]![0]!;
    const flipped = /[a-z]/.test(first) ? first.toUpperCase() : /[A-Z]/.test(first) ? first.toLowerCase() : first;
    return { units: [...u.slice(0, i), flipped + u[i]!.slice(1), ...u.slice(i + 1)], cursor: Math.min(i + 1, u.length - 1) };
  },
  // D — delete to the end of the line
  D: (u, i) => ({ units: u.slice(0, i), cursor: i, register: u.slice(i).join("") }),
  // C … Escape — the same text as D
  C: (u, i) => ({ units: u.slice(0, i), cursor: i, register: u.slice(i).join("") }),
  // J — the two lines become one
  J: (u) => ({ units: [...u, " ", ...unitsOf(SECOND_LINE)], cursor: u.length, joined: true }),
  // dl — delete COUNT units at the cursor
  dl: (u, i, n) => {
    const { left, gone } = cut(u, i, n);
    return { units: left, cursor: Math.min(i, left.length), register: gone.join("") };
  },
  // dh — delete COUNT units before the cursor
  dh: (u, i, n) => {
    const start = Math.max(0, i - n);
    return { units: [...u.slice(0, start), ...u.slice(i)], cursor: start, register: u.slice(start, i).join("") };
  },
  // i Backspace Escape — the unit before the cursor goes
  "insert Backspace": (u, i) =>
    i === 0 ? { units: u, cursor: 0 } : { units: [...u.slice(0, i - 1), ...u.slice(i)], cursor: i - 1 },
  // i Backspace Backspace Escape — two units before the cursor go
  "insert Backspace twice": (u, i) => {
    const start = Math.max(0, i - 2);
    return { units: [...u.slice(0, start), ...u.slice(i)], cursor: start };
  },
  // i Delete Escape — Delete is not bound in insert mode today: nothing moves
  "insert Delete": (u, i) => ({ units: u, cursor: i }),
  // R{z} Escape — the unit at the cursor becomes the letter, the cursor after it
  "replace type": (u, i) => ({ units: [...u.slice(0, i), "z", ...u.slice(i + 1)], cursor: i + 1 }),
  // R{z} Backspace{z} Escape — Backspace in replace mode moves back, it does not delete
  "replace Backspace": (u, i) => ({ units: [...u.slice(0, i), "z", ...u.slice(i + 1)], cursor: i + 1 }),
  "replace Backspace alone": (u, i) => ({ units: u, cursor: Math.max(0, i - 1) }),
  // R Delete Escape — Delete is not bound in replace mode today: nothing moves
  "replace Delete": (u, i) => ({ units: u, cursor: i }),
  // yl p — the unit at the cursor is copied after itself, the cursor on the copy
  "yl p": (u, i) => ({ units: [...u.slice(0, i + 1), u[i]!, ...u.slice(i + 1)], cursor: i + 1, register: u[i]! }),
  // yl P — the unit at the cursor is copied before itself, the cursor on the copy
  "yl P": (u, i) => ({ units: [...u.slice(0, i), u[i]!, ...u.slice(i)], cursor: i, register: u[i]! }),
  // 2yl p — two units are copied after the cursor's unit, the cursor on the copy
  "2yl p": (u, i) => {
    const { gone } = cut(u, i, 2);
    return { units: [...u.slice(0, i + 1), ...gone, ...u.slice(i + 1)], cursor: i + 1, register: gone.join("") };
  },
  // yl 2p — the unit is copied twice after itself, the cursor on the first copy
  "yl 2p": (u, i) => ({ units: [...u.slice(0, i + 1), u[i]!, u[i]!, ...u.slice(i + 1)], cursor: i + 1, register: u[i]! }),
};

// The commands that take a count: the count is typed before the command.
const WITH_COUNT: ReadonlySet<string> = new Set(["x", "X", "s", "r", "dl", "dh"]);

/** The keys of a command, at cursor UNIT index `i`, with COUNT. */
const keySequence = (unitText: string): ((command: string, i: number, count: number) => string[]) => {
  const codePoints = Array.from(unitText);
  return (command, _i, count) => {
    const n = String(count);
    switch (command) {
      case "x": return [...n, "x"];
      case "X": return [...n, "X"];
      case "s": return [...n, "s", "z", "Escape"];
      case "S": return ["S"];
      case "r": return [...n, "r", "z"];
      case "~": return ["~"];
      case "D": return ["D"];
      case "C": return ["C", "Escape"];
      case "J": return ["J"];
      case "dl": return [...n, "d", "l"];
      case "dh": return [...n, "d", "h"];
      case "insert Backspace": return ["i", "Backspace", "Escape"];
      case "insert Backspace twice": return ["i", "Backspace", "Backspace", "Escape"];
      case "insert Delete": return ["i", "Delete", "Escape"];
      case "replace type": return ["R", "z", "Escape"];
      case "replace Backspace": return ["R", "z", "Backspace", "z", "Escape"];
      case "replace Backspace alone": return ["R", "Backspace", "Escape"];
      case "replace Delete": return ["R", "Delete", "Escape"];
      case "yl p": return ["y", "l", "p"];
      case "yl P": return ["y", "l", "P"];
      case "2yl p": return ["2", "y", "l", "p"];
      case "yl 2p": return ["y", "l", "2", "p"];
      case "yw p": return ["y", "w", "p"];
      // Typing the unit itself in insert mode: a key arrives one code point
      // at a time, so the unit is typed as one key per code point.
      case "insert type": return ["i", ...codePoints, "Escape"];
      // The motions.
      case "l": return [...n, "l"];
      case "h": return [...n, "h"];
      case "Right": return [...n, "Right"];
      case "Left": return [...n, "Left"];
      case "f unit": return ["f", ...codePoints];
      case "F unit": return ["F", ...codePoints];
      case "fb": return ["f", "b"];
      case "Fa": return ["F", "a"];
      case "tb": return ["t", "b"];
      case "Ta": return ["T", "a"];
      case "fc ;": return ["f", "c", ";"];
      case "fc ,": return ["f", "c", ","];
      case "tc ;": return ["t", "c", ";"];
      case "w": return [...n, "w"];
      case "b": return [...n, "b"];
      case "e": return [...n, "e"];
      default: throw new Error(`no keys for ${command}`);
    }
  };
};

// ── the editor ────────────────────────────────────────────────────────────

interface Seen {
  readonly lines: string[];
  readonly line: number;
  readonly column: number;
  readonly mode: string;
  readonly register: string;
  readonly status: string;
}

/** The unnamed register as T-Lisp source: a string that holds one double quote (\" — built by code: the backslash must survive every layer). */
const UNNAMED_REGISTER = String.fromCharCode(92, 34);

let fixture: EditorFixture;
let editor: Editor;
let bufferCount = 0;

beforeAll(async () => {
  fixture = await createEditorFixture();
  editor = fixture.editor;
});

afterAll(() => {
  console.log(`#381 edit-units: ${casesRun} cases ran.`);
  fixture.dispose();
});

/**
 * Evaluate T-Lisp source in the editor; a failed evaluation fails the test.
 */
const evalTlisp = (source: string): { readonly value: unknown } => {
  const result = editor.getInterpreter().execute(source) as { right?: { value: unknown }; left?: unknown };
  if (result.right === undefined) throw new Error(`T-Lisp failed: ${source} -> ${JSON.stringify(result.left)}`);
  return result.right;
};

/** Start a new case: a fresh buffer with the line and the cursor at UNIT index `i` of line 0. */
const openCase = (line: string, i: number): void => {
  bufferCount += 1;
  editor.createBuffer(`units-${bufferCount}`, `${line}\n${SECOND_LINE}`);
  evalTlisp(`(set-register "${UNNAMED_REGISTER}" "")`);
  evalTlisp("(vim-reset-find-pending)");
  evalTlisp("(vim-count-reset)");
  const column = boundariesOf(line)[i];
  evalTlisp(`(cursor-move 0 ${column})`);
};

/** Send the keys, then read the editor. Escape brings every mode back to normal. */
const press = async (keys: readonly string[]): Promise<void> => {
  for (const key of keys) await editor.handleKey(key);
};

const read = (): Seen => {
  const text = String(evalTlisp("(buffer-text)").value);
  return {
    lines: text.split("\n"),
    line: Number(evalTlisp("(cursor-line)").value),
    column: Number(evalTlisp("(cursor-column)").value),
    mode: editor.getState().mode,
    register: String(evalTlisp(`(get-register "${UNNAMED_REGISTER}")`).value),
    status: String(editor.getState().statusMessage ?? ""),
  };
};

/** Leave no pending state for the next case. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 3 && (editor.getState().mode !== "normal"); i++) await editor.handleKey("Escape");
  await editor.handleKey("Escape");
};

/** How many cases the matrix ran (printed at the end, for the record). */
let casesRun = 0;

/** Run one case. */
const run = async (line: string, i: number, keys: readonly string[]): Promise<Seen> => {
  casesRun += 1;
  openCase(line, i);
  await press(keys);
  const seen = read();
  await settle();
  return seen;
};

/** The column where the cursor of EXPECTATION stands on UNITS. */
const expectedColumn = (units: readonly string[], cursor: number): number =>
  units.slice(0, Math.min(cursor, units.length)).reduce((sum, unit) => sum + unit.length, 0);

/** Every way SEEN differs from EXPECTATION, as short lines. */
const defects = (line: string, expectation: Expectation, seen: Seen): string[] => {
  const where = expectation.label ?? "";
  const found: string[] = [];
  const text = seen.lines.join("\n");
  if (loneHalves(text) > 0) found.push(`${where}a lone surrogate half is in the text (${loneHalves(text)})`);
  const expectedUnits = expectation.units;
  const expectedLine = expectedUnits.join("");
  const firstLine = seen.lines[0] ?? "";
  if (firstLine !== expectedLine) found.push(`${where}the line is ${JSON.stringify(firstLine)}, not ${JSON.stringify(expectedLine)}`);
  else if (JSON.stringify(unitsOf(firstLine)) !== JSON.stringify(expectedUnits)) {
    found.push(`${where}the line reads as the units ${JSON.stringify(unitsOf(firstLine))}, not ${JSON.stringify(expectedUnits)}`);
  }
  const secondLine = expectation.joined ? undefined : SECOND_LINE;
  if (secondLine !== undefined && seen.lines[1] !== secondLine) {
    found.push(`${where}the second line is ${JSON.stringify(seen.lines[1])}`);
  }
  const expectCursorLine = expectation.cleared ? 1 : 0;
  if (seen.line !== expectCursorLine) found.push(`${where}the cursor is on line ${seen.line}, not ${expectCursorLine}`);
  else if (seen.column !== expectedColumn(expectedUnits, expectation.cursor)) {
    const onBoundary = boundariesOf(firstLine).includes(seen.column);
    found.push(`${where}the cursor is at column ${seen.column}${onBoundary ? "" : " — INSIDE a unit"}, not ${expectedColumn(expectedUnits, expectation.cursor)}`);
  }
  const expectedMode = expectation.mode ?? "normal";
  if (seen.mode !== expectedMode) found.push(`${where}the mode is ${seen.mode}, not ${expectedMode}`);
  if (expectation.register !== undefined && seen.register !== expectation.register) {
    found.push(`${where}the register holds ${JSON.stringify(seen.register)}, not ${JSON.stringify(expectation.register)}`);
  }
  if (expectation.register !== undefined && loneHalves(seen.register) > 0) {
    found.push(`${where}the register holds a lone surrogate half`);
  }
  return found;
};

const POSITION_NAMES = ["before", "on", "after"] as const;
const COUNTS = [1, 2] as const;

// ── the matrix ────────────────────────────────────────────────────────────

describe("#381 the units of the line", () => {
  for (const unit of UNITS) {
    test(`${unit.name} is ONE unit between a and b`, () => {
      const line = `a${unit.text}b c`;
      expect(unitsOf(line)).toEqual(["a", unit.text, "b", " ", "c"]);
      expect(unitsOf(unit.text)).toEqual([unit.text]);
      expect(loneHalves(line)).toBe(0);
    });
  }
});

describe("#381 the commands", () => {
  for (const unit of UNITS) {
    const line = `a${unit.text}b c`;
    const lineUnits = ["a", unit.text, "b", " ", "c"];
    const keys = keySequence(unit.text);

    for (const [command, model] of Object.entries(MODELS)) {
      test(`${command} — ${unit.name}`, async () => {
        const found: string[] = [];
        for (const i of [0, 1, 2]) {
          for (const count of WITH_COUNT.has(command) ? COUNTS : [1]) {
            // paste-after pastes one copy fewer when the text after the
            // cursor already begins with the register (how it reads a
            // repeat). The ZWJ letter begins with `a`, so from before it a
            // copy of `a` is already there — as on the line `aab c`. Not a
            // unit's matter; the case is not run for that unit (FOUND ON THE
            // WAY, #381).
            const suppressed = unit.text.startsWith("a") && i === 0 && command.startsWith("yl");
            if (suppressed) continue;
            const seen = await run(line, i, keys(command, i, count));
            const label = `${unit.name}, ${command} ${POSITION_NAMES[i]} (count ${count}): `;
            for (const defect of defects(line, { ...model(lineUnits, i, count), label }, seen)) found.push(defect);
          }
        }
        expect(found).toEqual([]);
      });
    }

    // i, the unit typed, Escape — the unit goes in whole, the cursor after it.
    test(`insert type — ${unit.name}`, async () => {
      const found: string[] = [];
      for (const i of [0, 1, 2]) {
        const seen = await run(line, i, keys("insert type", i, 1));
        const typed = unitsOf(unit.text);
        const label = `${unit.name}, insert type ${POSITION_NAMES[i]}: `;
        // The rule of typing, key by key: the key goes in at the cursor, and
        // the cursor is then the first boundary AT OR AFTER the end of what
        // was typed — it never goes back over it. Typed before a letter, a
        // blank, a different unit, the text is the plain insertion. Typed
        // right before the same unit, a joiner or a flag half completes
        // BOTH its neighbours (the runtime's rule), the cursor goes past
        // the character that results, and the keys after it follow there.
        const after = typeKeys(line, boundariesOf(line)[i]!, keys("insert type", i, 1).slice(1, -1));
        const cursor = boundariesOf(after.text).indexOf(after.cursor);
        const expectation: Expectation = { units: unitsOf(after.text), cursor, label };
        for (const defect of defects(line, expectation, seen)) found.push(defect);
      }
      expect(found).toEqual([]);
    });

    // yw, then p — whatever the yank put in the register, it is whole units
    // of the line and it is pasted after the unit at the cursor.
    test(`yw p — ${unit.name}`, async () => {
      const found: string[] = [];
      for (const i of [0, 1, 2]) {
        const seen = await run(line, i, keys("yw p", i, 1));
        const yanked = unitsOf(seen.register);
        const label = `${unit.name}, yw p ${POSITION_NAMES[i]}: `;
        for (const unit_ of yanked) {
          if (!lineUnits.includes(unit_)) found.push(`${label}the register holds ${JSON.stringify(seen.register)} — not whole units of the line`);
        }
        if (loneHalves(seen.register) > 0) found.push(`${label}the register holds a lone surrogate half`);
        const expectation: Expectation = { units: [...lineUnits.slice(0, i + 1), ...yanked, ...lineUnits.slice(i + 1)], cursor: i + 1, register: seen.register, label };
        for (const defect of defects(line, expectation, seen)) found.push(defect);
      }
      expect(found).toEqual([]);
    });

    // S and J do not depend on the cursor's column; S twice would clear the
    // wrong line — one case each.
    test(`S clears the line — ${unit.name}`, async () => {
      const seen = await run(line, 1, ["S"]);
      expect(defects(line, { ...MODELS["S"]!(lineUnits, 1, 1), label: `${unit.name}, S: ` }, seen)).toEqual([]);
    });

    test(`J joins the lines — ${unit.name}`, async () => {
      const seen = await run(line, 1, ["J"]);
      expect(defects(line, { ...MODELS["J"]!(lineUnits, 1, 1), label: `${unit.name}, J: ` }, seen)).toEqual([]);
    });

    // The cursor past the last unit: x, X, r and the deletes before the cursor
    // at the end of the line.
    test(`at the end of the line — ${unit.name}`, async () => {
      const found: string[] = [];
      const i = 4;
      for (const command of ["x", "X", "r", "dl", "dh"]) {
        for (const count of COUNTS) {
          const seen = await run(line, i, keys(command, i, count));
          const label = `${unit.name}, ${command} on the last unit (count ${count}): `;
          for (const defect of defects(line, { ...MODELS[command]!(lineUnits, i, count), label }, seen)) found.push(defect);
        }
      }
      // Replace mode at the end of the line appends: the last unit becomes z, y follows.
      const atEnd = await run(line, i, ["R", "z", "y", "Escape"]);
      const expected: Expectation = { units: [...lineUnits.slice(0, i), "z", "y"], cursor: i + 2 };
      for (const defect of defects(line, { ...expected, label: `${unit.name}, replace typing at the end: ` }, atEnd)) found.push(defect);
      // Insert mode at the end of the line: Backspace removes the last unit.
      const backspaced = await run(line, 5, ["i", "Backspace", "Escape"]);
      for (const defect of defects(line, { units: lineUnits.slice(0, i), cursor: i, label: `${unit.name}, insert Backspace at the end: ` }, backspaced)) {
        found.push(defect);
      }
      expect(found).toEqual([]);
    });
  }
});

describe("#381 the motions land on whole units", () => {
  // The landing of a motion is written as a UNIT index, for a unit that is
  // not a word character. Every unit of the matrix is one, but three: the
  // keycap starts with a digit, the ZWJ letter starts with `a` (the WORD
  // motions w, b, e then read the line differently), and the control `%`
  // is one too. For a word unit the word motions are held to the two rules
  // that hold for every unit: the text does not change, and the cursor
  // lands on the boundary of a unit. A case the count carries off the line
  // has no landing here (`undefined`) and is not run: another line is not
  // what this matrix is about.

  /** The cursor UNIT index a motion lands on from UNIT index I with COUNT, or undefined when the case is not run. */
  const landing: Readonly<Record<string, (i: number, count: number) => number | undefined>> = {
    l: (i, n) => Math.min(5, i + n),
    h: (i, n) => Math.max(0, i - n),
    Right: (i, n) => Math.min(5, i + n),
    Left: (i, n) => Math.max(0, i - n),
    // f / F / t / T with the unit itself as the target (one code point only —
    // the target is ONE key): onto the unit, or back to it, or just short of it.
    "f unit": (i) => (i < 1 ? 1 : i),
    "F unit": (i) => (i > 1 ? 1 : i),
    // The neighbours around the unit.
    fb: (i) => (i < 2 ? 2 : i),
    Fa: (i) => (i > 0 ? 0 : i),
    tb: (i) => (i < 2 ? 1 : i),
    Ta: (i) => (i > 0 ? 1 : i),
    "fc ;": () => 4,
    "fc ,": () => 4,
    // From the last unit, `t c` then `;` stays where `t c` landed (how `;`
    // repeats a `t` today).
    "tc ;": (i) => (i < 3 ? 3 : i),
    // a, %b and c are the words of the control line. From the last word `w`
    // and `e` leave the line; a case that leaves the line is not run.
    w: (i, n) => (n === 2 ? (i === 0 || i === 1 ? 4 : undefined) : [2, 2, 4][i]),
    b: (i, n) => (n === 2 ? (i === 4 ? 0 : undefined) : [0, 0, 0, 2, 2][i]),
    // `2e` from the end of the first word stays there (the second `e` starts
    // on the end of a word and finds the same end).
    e: (i, n) => (n === 2 ? ([0, 4][i]) : [0, 2, 4][i]),
  };

  // The arrow keys do not read a count today (the count stays pending).
  const COUNTED_MOTIONS: ReadonlySet<string> = new Set(["l", "h", "w", "b", "e"]);
  const WORD_MOTIONS: ReadonlySet<string> = new Set(["w", "b", "e"]);
  const POSITIONS = [0, 1, 2, 4];
  const positionName = (i: number): string => POSITION_NAMES[i] ?? "last";

  for (const unit of UNITS) {
    const line = `a${unit.text}b c`;
    const lineUnits = ["a", unit.text, "b", " ", "c"];
    const boundaries = boundariesOf(line);
    const keys = keySequence(unit.text);
    const oneCodePoint = Array.from(unit.text).length === 1;
    const wordUnit = isWordUnit(unit.text);

    for (const [motion, land] of Object.entries(landing)) {
      if ((motion === "f unit" || motion === "F unit") && !oneCodePoint) continue;
      // The target `a` is also the first character of the ZWJ letter: `F a`
      // may stop on that unit.
      if ((motion === "Fa" || motion === "Ta") && unit.text.startsWith("a")) continue;
      test(`${motion} — ${unit.name}`, async () => {
        const found: string[] = [];
        for (const i of POSITIONS) {
          // For a unit of the word class only one step is run: where a second
          // step lands depends on the words of the line, which differ then.
          const counted = COUNTED_MOTIONS.has(motion) && !(wordUnit && WORD_MOTIONS.has(motion));
          for (const count of counted ? COUNTS : [1]) {
            const index = land(i, count);
            if (index === undefined) continue;
            const seen = await run(line, i, keys(motion, i, count));
            const label = `${unit.name}, ${motion} ${positionName(i)} (count ${count}): `;
            if (seen.lines.join("\n") !== `${line}\n${SECOND_LINE}`) {
              found.push(`${label}the text became ${JSON.stringify(seen.lines)}`);
            }
            if (seen.line !== 0 || !boundaries.includes(seen.column)) {
              found.push(`${label}the cursor is at ${seen.line}:${seen.column} — INSIDE a unit`);
            } else if (!wordUnit || !WORD_MOTIONS.has(motion)) {
              if (seen.column !== boundaries[index]!) found.push(`${label}the cursor is at column ${seen.column}, not ${boundaries[index]}`);
            }
          }
        }
        expect(found).toEqual([]);
      });
    }
  }
});

describe("#381 (cursor-move LINE COL) never puts the cursor inside a unit", () => {
  test("every column of the line, for every unit", async () => {
    const found: string[] = [];
    for (const unit of UNITS) {
      const line = `a${unit.text}b c`;
      const boundaries = boundariesOf(line);
      for (let column = 0; column <= line.length + 1; column++) {
        openCase(line, 0);
        evalTlisp(`(cursor-move 0 ${column})`);
        const seen = read();
        // A column inside a unit is that unit's start; a column past the end is the end.
        const asked = Math.min(column, line.length);
        const expected = boundaries.filter((b) => b <= asked).at(-1) ?? 0;
        if (seen.column !== expected) found.push(`${unit.name}, cursor-move column ${column}: the cursor is at ${seen.column}, not ${expected}`);
      }
    }
    expect(found).toEqual([]);
  });
});
