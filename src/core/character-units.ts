/**
 * @file character-units.ts
 * @description The ONE answer to "where does a character start and end?" (#381).
 *
 * A CHARACTER UNIT is what the terminal draws as one character: a plain
 * letter, a wide character, an emoji, an emoji with its sequence (a joiner,
 * a modifier, a tag), a base with its combining marks, a surrogate pair.
 * The render layer (#379) and the editing layer (#381) both read a line
 * through this module, so the cursor, a delete, a copy and a paste never
 * fall inside what the screen shows as one character.
 *
 * What makes one unit is the RUNTIME's answer (`Intl.Segmenter` at grapheme
 * granularity), not a list written here.
 *
 * A COLUMN is an offset in the line's string (UTF-16 code units) — the
 * buffer's own count. A column is ON A BOUNDARY when a unit starts there.
 */

const graphemeSegmenter: Intl.Segmenter | undefined =
  typeof Intl === "object" && Intl !== null && typeof (Intl as { Segmenter?: unknown }).Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

/** The character units of TEXT, which holds no escape sequence: graphemes
 *  when the runtime can find them, code points otherwise (Bun before 1.4). */
export function characterUnitsOf(text: string): string[] {
  if (graphemeSegmenter) return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
  return Array.from(text);
}

/** A code point that never joins its neighbour into one character: the basic
 *  Latin, Latin-1 and Latin Extended blocks (below U+0300, where the
 *  combining marks begin) but for CR and LF, which the runtime joins into
 *  one character; the CJK ideographs; the precomposed Hangul syllables; the
 *  fullwidth forms. Every OTHER code point may join — a mark, a joiner, a
 *  jamo (two jamo are one Hangul character), an emoji, a modifier, a tag
 *  character, kana, a script with vowel signs — and when one is on either
 *  side of an offset, the units are walked. (The first version listed what
 *  joins and missed the jamo: grading round 2. A list of what joins is
 *  always one class short; this lists what does not. Checked against the
 *  runtime's own segmenter by a random test in render-width-answers.)
 *  A buffer line never holds a line feed — lines are split at newlines. */
export function standsAlone(code: number): boolean {
  return (code < 0x300 && code !== 0x0a && code !== 0x0d)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xff01 && code <= 0xff60);
}

/**
 * A code point of TEXT that MAY join a neighbour into one character — the
 * complement of `standsAlone`, written as one regular expression so that a
 * whole buffer can be asked in one pass (the word scans of the editing
 * layer build their view of a text only when this finds something). CR, LF
 * and every surrogate are in it: the first two join each other, a surrogate
 * pair is never one code unit. `character-units.test.ts` holds the two to
 * the same set, code point by code point.
 */
const MAY_JOIN = /[^\x00-\u02ff\u4e00-\u9fff\uac00-\ud7a3\uff01-\uff60]|\r|\n/;

/** Does TEXT hold a code point outside the list of those that never join?
 *  When it does not, every code point of TEXT is one character and nothing
 *  needs the segmenter. The question is conservative: Greek, Cyrillic, the
 *  CJK punctuation (《 is U+300A) are not in the list and answer "yes". */
export function hasJoiningCodePoint(text: string): boolean {
  return MAY_JOIN.test(text);
}

/** The code point that ends at OFFSET in TEXT (its last code unit is at OFFSET - 1). */
function codePointEndingAt(text: string, offset: number): number {
  const code = text.charCodeAt(offset - 1);
  return isLowSurrogate(code) && offset > 1 && isHighSurrogate(text.charCodeAt(offset - 2))
    ? text.codePointAt(offset - 2)!
    : code;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** The unit that holds OFFSET: where it starts and where it ends. On a
 *  boundary (or past the text) the unit is the one that starts there. */
function unitAt(text: string, offset: number): { start: number; end: number } {
  if (offset <= 0 || offset >= text.length) return { start: Math.max(0, offset), end: Math.max(0, offset) };
  // Fast path — the common case: when both neighbours are code points that
  // never join, OFFSET is a boundary between two units and nothing is
  // walked. (Half of a surrogate pair is an emoji or the like: it never
  // stands alone, so it walks.)
  if (standsAlone(codePointEndingAt(text, offset)) && standsAlone(text.codePointAt(offset)!)) return { start: offset, end: offset };
  // Walk the units up to OFFSET (the walk stops there).
  let index = 0;
  for (const unit of characterUnitsOf(text)) {
    if (index + unit.length > offset) return { start: index, end: index + unit.length };
    index += unit.length;
    if (index >= offset) return { start: offset, end: offset };
  }
  return { start: offset, end: offset };
}

/** The offset where the character unit that holds OFFSET starts: OFFSET
 *  itself when it is the boundary between two units (or lies past the text). */
export function unitStartOf(text: string, offset: number): number {
  return unitAt(text, offset).start;
}

/** The offset where the character unit that holds OFFSET ENDS: OFFSET
 *  itself when it is the boundary between two units (or lies past the text).
 *  A style boundary that falls inside a unit is moved to it, so that a unit
 *  keeps the style of its first character (#379). */
export function unitEndOf(text: string, offset: number): number {
  return unitAt(text, offset).end;
}

/** Where the unit that STARTS at OFFSET ends (the end of the text when
 *  OFFSET is there or past it). The editing layer's question: "after this
 *  character" — `unitEndOf` answers "wherever OFFSET is, or the end of the
 *  unit it falls inside", which at a unit's start is that start. */
export function unitEndAfter(text: string, offset: number): number {
  if (offset < 0) return unitAt(text, 0).end;
  if (offset >= text.length) return text.length;
  return unitAt(text, offset + 1).end;
}

/** The first character unit of TEXT (empty text: ""). */
export function firstUnitOf(text: string): string {
  if (text === "") return "";
  const first = String.fromCodePoint(text.codePointAt(0)!);
  if (first.length === text.length) return text;
  const next = text.codePointAt(first.length)!;
  return standsAlone(text.codePointAt(0)!) && standsAlone(next) ? first : (characterUnitsOf(text)[0] ?? first);
}

// ── the editing layer's questions ─────────────────────────────────────────
// The render layer asks where a unit starts or ends at an offset. The
// editing layer asks the same in the words of a cursor: a column on a line
// (a string with no escape sequence), and how many characters to step.

/** The column COUNT characters after COLUMN, stopping at the end of the line:
 *  the end of the COUNTth unit that starts at or after COLUMN. A column
 *  inside a unit is that unit's start (where the cursor would stand); a
 *  column past the end of the line is its end. */
export function columnAfterChars(line: string, column: number, count: number): number {
  let at = Math.min(unitStartOf(line, column), line.length);
  for (let i = 0; i < count && at < line.length; i++) {
    at = unitEndAfter(line, at);
  }
  return at;
}

/** The column COUNT characters before COLUMN, stopping at column 0: the
 *  start of the COUNTth unit that ends at or before COLUMN. A column inside
 *  a unit is that unit's start — the step begins there; a column past the
 *  end of the line is its end. */
export function columnBeforeChars(line: string, column: number, count: number): number {
  let at = Math.min(unitStartOf(line, column), line.length);
  for (let i = 0; i < count && at > 0; i++) {
    at = unitStartOf(line, at - 1);
  }
  return at;
}

/** Does KEY, put at COLUMN of LINE, complete the character before it instead
 *  of starting a new one? A combining mark, a zero-width joiner, an emoji
 *  modifier, a variation selector, the second flag of a pair do: alone they
 *  are a character, after a base they are part of it. Asked by the replace
 *  mode (R): such a key must not overwrite the NEXT character. */
export function joinsCharacterBefore(line: string, column: number, key: string): boolean {
  const at = Math.min(column, line.length);
  if (at <= 0 || key.length === 0) return false;
  // The character before the cursor, alone with the key: enough for the
  // runtime to say whether they are one.
  const before = line.slice(unitStartOf(line, at - 1), at);
  const joined = characterUnitsOf(before + key).at(-1) ?? key;
  return joined.length > key.length;
}

// ── broken characters ─────────────────────────────────────────────────────
// A lone surrogate half is half of an emoji and nothing that can be drawn.
// No editing command makes one (the rules above); a script can
// (`(substring "😀" 0 1)`). A buffer and a file never hold one: what enters
// them has each lone half replaced by U+FFFD, the visible replacement
// character — on purpose, where before the runtime's encoder did the same
// to a file by accident and said nothing.

/** A high half not followed by a low one, or a low half not preceded by a high one. */
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Does TEXT hold a surrogate at all? (The cheap first question: a lone half cannot exist without one.) */
export function hasSurrogate(text: string): boolean {
  return /[\ud800-\udfff]/.test(text);
}

/** The number of lone surrogate halves in TEXT. */
export function loneHalfCount(text: string): number {
  if (!hasSurrogate(text)) return 0;
  return (text.match(LONE_HALF) ?? []).length;
}

/** TEXT with every lone surrogate half replaced by U+FFFD; TEXT itself when it holds none. */
export function withoutLoneHalves(text: string): string {
  return loneHalfCount(text) === 0 ? text : text.replace(LONE_HALF, "\uFFFD");
}
