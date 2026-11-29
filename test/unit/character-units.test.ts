/**
 * character-units.test.ts — #381: the one module that says where a character
 * starts and ends (src/core/character-units.ts).
 *
 * The rule is the RUNTIME's (`Intl.Segmenter`, the rule of the render family
 * #379). So the tests here ask the runtime itself, directly, and hold the
 * module to its answer — on the units of the order, on a seeded random
 * corpus of joined scripts (Latin with marks, Devanagari, Hangul jamo,
 * emoji with modifiers, joiners and tags, regional indicators), at every
 * column of every line, including the columns past the end of a line.
 */

import { describe, expect, test } from "bun:test";
import {
  characterUnitsOf,
  hasJoiningCodePoint,
  standsAlone,
  columnAfterChars,
  columnBeforeChars,
  firstUnitOf,
  joinsCharacterBefore,
  unitEndAfter,
  unitEndOf,
  unitStartOf,
} from "../../src/core/character-units.ts";

const cp = (code: number): string => String.fromCodePoint(code);

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The runtime's units of TEXT, read directly. */
const runtimeUnits = (text: string): string[] => Array.from(segmenter.segment(text), (part) => part.segment);

/** The columns where a unit of TEXT starts, and the end of the text. */
const runtimeBoundaries = (text: string): number[] => {
  const columns = [0];
  let column = 0;
  for (const unit of runtimeUnits(text)) {
    column += unit.length;
    columns.push(column);
  }
  return columns;
};

/** A seeded generator, so a failure can be replayed (mulberry32). */
const seeded = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const LINES: ReadonlyArray<string> = [
  "",
  "a",
  "ab",
  "a😀b c",
  "a👍b",
  `a👨‍👩‍👧b c`,
  "a🇯🇵b c",
  "a👍🏽b c",
  "a1️⃣b c",
  `ae${cp(0x301)}b c`,
  "a中b c",
  "a《b c",
  `aa${cp(0x200d)}b c`,
  `x❤️y`,
  `x❤${cp(0x301)}y`,
  `क${cp(0x94d)}ष${cp(0x93f)} hi`,
  `${cp(0x1100)}${cp(0x1161)}${cp(0x11a8)} 한`,
  `${cp(0x1f3f3)}${cp(0xfe0f)}${cp(0x200d)}${cp(0x1f308)} flag`,
  `a${cp(0x1f469)}${cp(0x200d)}${cp(0x2640)}${cp(0xfe0f)}b`,
  `e${cp(0x301)}${cp(0x345)}`,
  `🇦${cp(0x1f1e6)}🇧`,
  "ab\r\ncd",
];

describe("character units — the units of the order are one character each", () => {
  const ONE: ReadonlyArray<[string, string]> = [
    ["😀", "😀"],
    ["👍", "👍"],
    ["family", "👨‍👩‍👧"],
    ["flag", "🇯🇵"],
    ["skin tone", "👍🏽"],
    ["keycap", "1️⃣"],
    ["e with an accent", `e${cp(0x301)}`],
    ["中", "中"],
    ["《", "《"],
    ["a letter with a ZWJ", `a${cp(0x200d)}`],
    ["%", "%"],
  ];

  test("alone", () => {
    for (const [name, unit] of ONE) {
      expect(characterUnitsOf(unit), name).toEqual([unit]);
      expect(firstUnitOf(unit), name).toBe(unit);
      expect(unitStartOf(unit, 0), name).toBe(0);
      expect(unitEndOf(unit, 0), name).toBe(0); // a boundary is itself (the render family's contract)
      expect(unitEndAfter(unit, 0), name).toBe(unit.length);
      expect(unitEndOf(unit, unit.length), name).toBe(unit.length);
    }
  });

  test("in the line a + unit + b c", () => {
    for (const [name, unit] of ONE) {
      const line = `a${unit}b c`;
      expect(characterUnitsOf(line), name).toEqual(["a", unit, "b", " ", "c"]);
      expect(firstUnitOf(line.slice(1)), name).toBe(unit);
      // every column inside the unit is the unit's start
      for (let column = 2; column < 1 + unit.length; column++) {
        expect(unitStartOf(line, column), `${name} column ${column}`).toBe(1);
        expect(unitEndOf(line, column), `${name} column ${column}`).toBe(1 + unit.length);
      }
      expect(unitStartOf(line, 1), name).toBe(1);
      expect(unitStartOf(line, 1 + unit.length), name).toBe(1 + unit.length);
    }
  });
});

describe("character units — the one-pass question and the walk agree on what may join", () => {
  test("every code point of the basic plane: may join exactly when it does not stand alone", () => {
    // hasJoiningCodePoint is one regular expression over a whole buffer; the
    // unit walk asks standsAlone code point by code point. The two sets are
    // held equal here so that the fast question can never say "nothing joins"
    // where the walk would find a unit.
    for (let code = 0; code <= 0xffff; code++) {
      const text = String.fromCharCode(code);
      expect(hasJoiningCodePoint(`a${text}a`), `U+${code.toString(16)}`).toBe(!standsAlone(code) || code === 0x0a || code === 0x0d);
    }
  });

  test("a text where nothing joins: one code point is one character, and the runtime agrees", () => {
    // Latin under U+0300 (é precomposed), the CJK ideographs, the Hangul syllables, the fullwidth forms.
    const text = `abc 019 _~! caf${cp(0xe9)} \u00fc\u00f1 \u02a0\u02ff \u4e2d\ud55c\uae00 \uff01\uff5a\uff60`;
    expect(hasJoiningCodePoint(text)).toBe(false);
    expect(characterUnitsOf(text).every((unit) => unit.length === 1)).toBe(true);
    expect(hasJoiningCodePoint("")).toBe(false);
    // The question is CONSERVATIVE: a character that stands alone in the
    // runtime but is not in the list (《 is U+300A) is asked for, and
    // answered by the walk.
    expect(hasJoiningCodePoint("\u300a")).toBe(true);
    expect(characterUnitsOf("\u300a")).toEqual(["\u300a"]);
    for (const joining of [`\u{1f600}`, `e${cp(0x301)}`, `a${cp(0x200d)}b`, "\u1100", "\u0915\u094d", "\r", "\n", `1${cp(0xfe0f)}${cp(0x20e3)}`]) {
      expect(hasJoiningCodePoint(joining), JSON.stringify(joining)).toBe(true);
      // CR alone, LF alone and a jamo alone are one code point AND one unit; they are in the
      // list because they join a NEIGHBOUR (CR LF, jamo + jamo).
      const joinsNeighbour = joining === "\r" || joining === "\n" || joining === "\u1100";
      expect(characterUnitsOf(joining).some((unit) => unit.length !== 1) || joinsNeighbour, JSON.stringify(joining)).toBe(true);
    }
  });
});

describe("character units — the runtime's answer, at every column of every line", () => {
  for (const line of LINES) {
    test(`${JSON.stringify(line)}`, () => {
      const units = runtimeUnits(line);
      const boundaries = runtimeBoundaries(line);
      expect(characterUnitsOf(line)).toEqual(units);
      expect(firstUnitOf(line)).toBe(units[0] ?? "");
      for (let column = 0; column <= line.length; column++) {
        const label = `${JSON.stringify(line)} column ${column}`;
        const inside = units.findIndex((unit, index) => boundaries[index]! < column && column < boundaries[index + 1]!);
        const expectedStart = inside < 0 ? column : boundaries[inside]!;
        const expectedEnd = inside < 0 ? column : boundaries[inside + 1]!;
        expect(unitStartOf(line, column), label).toBe(expectedStart);
        expect(unitEndOf(line, column), label).toBe(expectedEnd);
        if (inside >= 0) {
          const start = boundaries[inside]!;
          expect(unitEndAfter(line, start), label).toBe(expectedEnd);
        }
      }
    });
  }

  test("a CR LF is one character for the runtime, as the render family asked", () => {
    expect(runtimeUnits("ab\r\ncd")).toEqual(["a", "b", "\r\n", "c", "d"]);
    expect(unitStartOf("ab\r\ncd", 3)).toBe(2);
    expect(unitStartOf("a\r\nb", 2)).toBe(1);
  });
});

describe("character units — stepping: N characters after or before a column", () => {
  const check = (line: string, label: string): void => {
    const units = runtimeUnits(line);
    const boundaries = runtimeBoundaries(line);
    for (let column = 0; column <= line.length + 3; column++) {
      // Where the cursor would stand for this column: a column inside a
      // unit is that unit's start; a column past the end is the end.
      const at = Math.min(column, line.length);
      const start = at === line.length ? units.length : boundaries.filter((boundary) => boundary <= at).length - 1;
      for (let count = 0; count <= units.length + 2; count++) {
        const where = `${label} column ${column} count ${count}`;
        const expectedAfter = boundaries[Math.min(start + count, units.length)]!;
        const expectedBefore = boundaries[Math.max(start - count, 0)]!;
        expect(columnAfterChars(line, column, count), where).toBe(expectedAfter);
        expect(columnBeforeChars(line, column, count), where).toBe(expectedBefore);
      }
    }
  };

  test("the lines of the order", () => {
    for (const line of LINES) check(line, JSON.stringify(line));
  });

  test("a seeded random corpus of joined scripts (2 000 lines, every column, every count)", () => {
    // The checks are counted, not asserted one by one: a few hundred thousand
    // expect() calls cost more than the scans.
    const random = seeded(381);
    const pieces = [
      "a", "b", " ", ".", "中", "《", "😀", "👍", "❤", "🇯", "🇵", "🇦", "1",
      cp(0x301), cp(0x345), cp(0x200d), cp(0xfe0f), cp(0x20e3), cp(0x1f3fd), cp(0x1f3ff), cp(0xe0067), cp(0x1f469), cp(0x2640),
      "क", cp(0x94d), "ष", cp(0x93f), "न", "ி", cp(0xb95), cp(0xbc6), cp(0xbbe),
      cp(0x1100), cp(0x1161), cp(0x11a8), cp(0x1102), cp(0x1161),
      "é", "ß", "ﬅ", cp(0x2028), " ",
    ];
    const wrong: string[] = [];
    let lines = 0;
    let checks = 0;
    for (let round = 0; round < 2000; round++) {
      const length = 1 + Math.floor(random() * 7);
      let line = "";
      for (let i = 0; i < length; i++) line += pieces[Math.floor(random() * pieces.length)]!;
      if (line.includes("\r") || line.includes("\n")) continue; // a buffer line has no line break
      const units = runtimeUnits(line);
      const boundaries = runtimeBoundaries(line);
      for (let column = 0; column <= line.length + 3; column++) {
        const at = Math.min(column, line.length);
        const start = at === line.length ? units.length : boundaries.filter((boundary) => boundary <= at).length - 1;
        for (let count = 0; count <= units.length + 2; count++) {
          const where = `${JSON.stringify(line)} column ${column} count ${count}`;
          const expectedAfter = boundaries[Math.min(start + count, units.length)]!;
          const expectedBefore = boundaries[Math.max(start - count, 0)]!;
          checks += 2;
          if (columnAfterChars(line, column, count) !== expectedAfter && wrong.length < 20) wrong.push(`${where}: after is ${columnAfterChars(line, column, count)}, not ${expectedAfter}`);
          if (columnBeforeChars(line, column, count) !== expectedBefore && wrong.length < 20) wrong.push(`${where}: before is ${columnBeforeChars(line, column, count)}, not ${expectedBefore}`);
        }
      }
      lines++;
    }
    expect(lines).toBeGreaterThan(1900);
    expect(checks).toBeGreaterThan(150000);
    expect(wrong).toEqual([]);
  }, 30000);
});

describe("character units — does a key complete the character before the cursor?", () => {
  test("the runtime's answer: the key joins when the two are one character", () => {
    const random = seeded(381381);
    const bases = ["", "a", "e", "中", "😀", "👍", "❤", "1", "🇯", `a${cp(0x200d)}`, `e${cp(0x301)}`, "x", "k"];
    const keys = [cp(0x301), cp(0x345), cp(0x200d), cp(0xfe0f), cp(0x1f3fd), cp(0x20e3), "🇵", "a", "😀", "中", " ", "b"];
    for (let round = 0; round < 4000; round++) {
      const before = bases[Math.floor(random() * bases.length)]!;
      const key = keys[Math.floor(random() * keys.length)]!;
      const joins = runtimeUnits(before + key).at(-1)!.length > key.length;
      expect(joinsCharacterBefore(before, before.length, key), `${JSON.stringify(before)} + ${JSON.stringify(key)}`).toBe(joins);
    }
  });

  test("the column names where the key goes: the character before THAT column is asked", () => {
    const line = `ax😀y👍${cp(0x1f3fd)}z`;
    // At column 5 (after the 👍, before its skin tone): the mark joins.
    expect(joinsCharacterBefore(line, 5, cp(0x1f3fd))).toBe(true);
    // At column 3 (after the 😀): a plain letter does not join.
    expect(joinsCharacterBefore(line, 3, "q")).toBe(false);
    expect(joinsCharacterBefore(line, 3, cp(0x200d))).toBe(true);
  });

  test("nothing before the cursor, or no key: nothing to complete", () => {
    expect(joinsCharacterBefore("", 0, cp(0x301))).toBe(false);
    expect(joinsCharacterBefore("abc", 0, cp(0x301))).toBe(false);
    expect(joinsCharacterBefore("abc", -1, cp(0x301))).toBe(false);
    expect(joinsCharacterBefore("abc", 2, "")).toBe(false);
    // a column past the end is the end
    expect(joinsCharacterBefore("e", 9, cp(0x301))).toBe(true);
    expect(joinsCharacterBefore("q", 9, "b")).toBe(false);
  });
});
