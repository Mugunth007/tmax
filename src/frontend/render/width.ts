// width.ts — the render layer's ONE width model (#242, SPEC-242).
// Extracted from the private copies in buffer-lines.ts / tab-bar.ts so the
// wide-char parity test can gate PRODUCTION code (the old test re-implemented
// these helpers locally and gated nothing), backed by Bun 1.4's
// grapheme/ANSI-aware built-ins:
//   - stringWidth: CJK 2, emoji 2, ZWJ sequences ONE grapheme (2), combining
//     marks add 0, narrow non-ASCII 1, ANSI escapes 0 (the default — the
//     render paths measure display text or pre-styled lines, never escapes).
//   - sliceAnsi: slices by CELL COLUMNS but rounds INTO a wide grapheme at odd
//     boundaries (sliceAnsi("中a", 0, 1) is "中", width 2) — sliceToVisualWidth
//     guards that so it never returns more columns than asked for.
// Known limitation (unchanged by #242): tabs count 0 (the old model said 1);
// neither model expands real tab stops. See SPEC-242 "Out of scope".
//
// #379: `stringWidth` (through sliceToVisualWidth) is the ONE width function
// of everything that reaches the screen: the buffer rows, the block cursor,
// the ghost text, the tab bar, the minibuffer, the echo row (the TUI client
// and capture-frame), the rows of a terminal buffer, and the padding that
// `string-display-width` gives a markdown table cell — so that all of them
// agree on how wide a character is. The answers are pinned in
// test/unit/render-width-answers.test.ts. The terminal emulator's own grid
// (isWideChar, src/core/screen-buffer.ts) is not a render path and keeps its
// table: it gives every code point a cell.

// Bun 1.4 built-ins; feature-detected fallbacks for older runtimes
// (codex r40 ran 1.3.9 where Bun.sliceAnsi is absent — renders THREW). The
// fallback skips ANSI CSI sequences and counts East-Asian-wide code points
// as 2 cells; wide-GRAPHHEME grouping (ZWJ etc.) degrades to per-code-point
// — the wide-char parity suite gates the 1.4 path where it runs.
const bunSlice = (Bun as unknown as { sliceAnsi?: (t: string, s: number, e: number) => string }).sliceAnsi;
const bunWidth = (Bun as unknown as { stringWidth?: (s: string) => number }).stringWidth;

const WIDE_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;

function cellWidth(str: string): number {
  let w = 0;
  let inEsc = false;
  for (const ch of str) {
    if (ch === "\u001b") { inEsc = true; continue; }
    if (inEsc) { if (ch === "m") inEsc = false; continue; }
    w += WIDE_RE.test(ch) ? 2 : 1;
  }
  return w;
}

function cellsOf(str: string): string[] {
  // One CSI sequence = ONE zero-width cell (the whole ESC..m run). The
  // r41 review caught the old flag logic emitting literal '[' fragments.
  const cells: string[] = [];
  let esc: string | null = null;
  for (const ch of str) {
    if (esc !== null) {
      esc += ch;
      if (ch === "m") { cells.push(esc); esc = null; }
      continue;
    }
    if (ch === "\u001b") { esc = ch; continue; }
    cells.push(ch);
  }
  if (esc !== null) cells.push(esc);
  return cells;
}

/** Test surface for the pre-1.4 fallback (r41: the scanner corrupted ANSI
 * and the slice exceeded widths — now unit-gated directly). */
export const _fallbackCells = { cellWidth, cellsOf, sliceCells };

function sliceCells(text: string, start: number, end: number): string {
  // Slice by CELL RANGE — a wide cell that would cross `end` is DROPPED
  // (never exceed the requested width; r41: slicing 中a to 1 col must not
  // return the 2-col 中). Escape cells ride along at their position.
  const cells = cellsOf(text);
  let w = 0;
  let out = "";
  for (const c of cells) {
    const cw = cellWidth(c);
    if (cw === 0) {
      if (w >= start && w > 0) out += c;
      continue;
    }
    if (w >= start && w + cw <= end) out += c;
    w += cw;
    if (w >= end) break;
  }
  return out;
}

export function stringWidth(str: string): number {
  if (bunWidth) return bunWidth(str);
  return cellWidth(str);
}

export function charWidth(ch: string): number {
  return stringWidth(ch);
}

export function sliceToVisualWidth(text: string, maxCols: number): string {
  if (bunSlice) {
    let end = maxCols;
    let slice = bunSlice(text, 0, end);
    while (stringWidth(slice) > maxCols && end > 0) {
      end -= 1;
      slice = bunSlice(text, 0, end);
    }
    return slice;
  }
  return sliceCells(text, 0, maxCols);
}

export function sliceFromVisualOffset(text: string, offset: number): string {
  if (bunSlice) return bunSlice(text, offset, Infinity);
  return sliceCells(text, offset, Number.MAX_SAFE_INTEGER);
}

export function fitToWidth(text: string, width: number): string {
  if (width <= 0) return "";
  const sw = stringWidth(text);
  if (sw <= width) return text + " ".repeat(width - sw);
  if (width <= 3) return sliceToVisualWidth(text, width);
  // #379: the cut leaves a cell empty when a wide character does not fit
  // before the dots; the row is still exactly `width` cells.
  const shown = sliceToVisualWidth(text, width - 3);
  return shown + "..." + " ".repeat(width - 3 - stringWidth(shown));
}

export function padAnsiToWidth(text: string, width: number): string {
  const sw = stringWidth(text); // ANSI-blind by default — no strip needed
  if (sw >= width) return text;
  return text + " ".repeat(width - sw);
}

// ── #379: the units of a rendered row ─────────────────────────────────────
// A rendered row is text with escape sequences in it. Three rules of the
// render path work on such a row — where the block cursor goes, where the
// ghost text is spliced in, where a row is cut — and all three must never
// split an escape sequence, a surrogate pair, or a base character from its
// combining marks. They share this one reading of a row: a list of TOKENS.

/** One token of a rendered row. An escape sequence takes no cell; a unit is
 *  one character as the terminal draws it (a wide character, an emoji with
 *  its sequence, a base with its marks). `index` is the token's offset in the
 *  row string, `cell` the screen cell it starts at. */
export interface RowToken {
  kind: "escape" | "unit";
  text: string;
  index: number;
  cell: number;
  width: number;
}

const graphemeSegmenter: Intl.Segmenter | undefined =
  typeof Intl === "object" && Intl !== null && typeof (Intl as { Segmenter?: unknown }).Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

/** The units of TEXT, which holds no escape sequence: graphemes when the
 *  runtime can find them, code points otherwise (Bun before 1.4). */
function graphemesOf(text: string): string[] {
  if (graphemeSegmenter) return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
  return Array.from(text);
}

/** The end of the escape sequence that starts at row[i] (the index after its last byte). */
function escapeEnd(row: string, i: number): number {
  const next = row.charCodeAt(i + 1);
  if (next === 0x5b /* [ */) {
    // CSI: parameters and intermediates, then a final byte 0x40–0x7E.
    let j = i + 2;
    while (j < row.length && !(row.charCodeAt(j) >= 0x40 && row.charCodeAt(j) <= 0x7e)) j++;
    return Math.min(row.length, j + 1);
  }
  if (next === 0x5d /* ] */) {
    // OSC: until BEL, or ESC \.
    for (let j = i + 2; j < row.length; j++) {
      if (row.charCodeAt(j) === 0x07) return j + 1;
      if (row.charCodeAt(j) === 0x1b && row.charCodeAt(j + 1) === 0x5c) return j + 2;
    }
    return row.length;
  }
  // Any other two-byte sequence.
  return i + 2;
}

/** Read a rendered row as tokens: its escape sequences and its character units. */
export function tokenizeRow(row: string): RowToken[] {
  const tokens: RowToken[] = [];
  let index = 0;
  let cell = 0;
  while (index < row.length) {
    if (row.charCodeAt(index) === 0x1b) {
      const end = escapeEnd(row, index);
      tokens.push({ kind: "escape", text: row.slice(index, end), index, cell, width: 0 });
      index = end;
      continue;
    }
    // The run of plain text up to the next escape.
    let runEnd = row.indexOf("\x1b", index);
    if (runEnd === -1) runEnd = row.length;
    for (const unit of graphemesOf(row.slice(index, runEnd))) {
      tokens.push({ kind: "unit", text: unit, index, cell, width: stringWidth(unit) });
      index += unit.length;
      cell += tokens[tokens.length - 1]!.width;
    }
  }
  return tokens;
}

/** The first character unit of TEXT (empty text: ""). */
export function firstUnitOf(text: string): string {
  if (text === "") return "";
  const first = String.fromCodePoint(text.codePointAt(0)!);
  if (first.length === text.length) return text;
  const next = text.codePointAt(first.length)!;
  return standsAlone(text.codePointAt(0)!) && standsAlone(next) ? first : (graphemesOf(text)[0] ?? first);
}

/** Is this escape sequence the SGR reset (it ends every style this renderer writes)? */
export function isSgrReset(token: RowToken): boolean {
  return token.text === "\x1b[0m" || token.text === "\x1b[m";
}

/** The screen cell of a cursor at COLUMN of TEXT: the visible width of the
 *  text before it (#379 rule 1: a cursor position is the cell where the next
 *  character starts; the buffer's column counts characters, a cell counts
 *  terminal columns). A column INSIDE a character unit — between the two
 *  halves of a surrogate pair, between a base and its mark, inside an emoji
 *  sequence — is the cell where that unit starts, where the block then
 *  covers the whole unit (rule 2). */
export function cursorCellOf(text: string, column: number): number {
  if (column <= 0) return 0;
  if (column >= text.length) {
    // At or past the end of the text: the width of the text, then one blank
    // cell per position beyond it (a plain line gives the column itself).
    return cursorCells(text) + (column - text.length);
  }
  return cursorCells(text.slice(0, unitStartOf(text, column)));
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
function standsAlone(code: number): boolean {
  return (code < 0x300 && code !== 0x0a && code !== 0x0d)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xff01 && code <= 0xff60);
}

/** The code point that ends at OFFSET in TEXT (its last code unit is at OFFSET - 1). */
function codePointEndingAt(text: string, offset: number): number {
  const code = text.charCodeAt(offset - 1);
  return isLowSurrogate(code) && offset > 1 && isHighSurrogate(text.charCodeAt(offset - 2))
    ? text.codePointAt(offset - 2)!
    : code;
}

/** The offset where the character unit that holds OFFSET starts: OFFSET
 *  itself when it is the boundary between two units (or lies past the text). */
export function unitStartOf(text: string, offset: number): number {
  if (offset <= 0 || offset >= text.length) return Math.max(0, offset);
  // Fast path — the common case: when both neighbours are code points that
  // never join, OFFSET is a boundary between two units and nothing is
  // walked. (Half of a surrogate pair is an emoji or the like: it never
  // stands alone, so it walks.)
  if (standsAlone(codePointEndingAt(text, offset)) && standsAlone(text.codePointAt(offset)!)) return offset;
  // Walk the units up to OFFSET (the walk stops there).
  let index = 0;
  for (const unit of graphemesOf(text)) {
    if (index + unit.length > offset) return index;
    index += unit.length;
    if (index >= offset) return offset;
  }
  return offset;
}

/** The cells of TEXT as the cursor counts them: a tab is ONE cell — the
 *  cell the buffer's column names, so the block is on the character at the
 *  column. The width of a row counts a tab as none (#242: tab stops are not
 *  expanded — a known limitation); counting it as none here too put the
 *  block on the letter AFTER the tab at the tab's own column. Before #379
 *  the block was one character to the RIGHT of the column once a tab came
 *  before the cursor. What a terminal draws — a jump to the next tab stop —
 *  no version accounts for. */
function cursorCells(text: string): number {
  return text.includes("\t") ? stringWidth(text.replace(/\t/g, " ")) : stringWidth(text);
}

/** How many cells a unit takes for the cursor (see cursorCells). */
export function cursorUnitWidth(unit: RowToken): number {
  return unit.text === "\t" ? 1 : unit.width;
}

/** The offset where the character unit that holds OFFSET ENDS: OFFSET
 *  itself when it is the boundary between two units (or lies past the text).
 *  A style boundary that falls inside a unit is moved to it, so that a unit
 *  keeps the style of its first character (#379). */
export function unitEndOf(text: string, offset: number): number {
  const start = unitStartOf(text, offset);
  if (start === offset) return offset;
  const first = graphemesOf(text.slice(start))[0];
  return first === undefined ? offset : start + first.length;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
