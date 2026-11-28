/**
 * @file row-defects.ts
 * @description The checks of the render family (#379) on one row of a screen.
 *
 * They live apart from the acceptance matrix (test/unit/render-wide-ansi.test.ts)
 * so that they can be tested themselves — with deliberately broken rows
 * (test/unit/render-checks.test.ts).
 *
 * The families: A = a broken escape sequence, cursor cell or text;
 * B = a row longer than the content width; C = a row shorter.
 */

export type Family = "A" | "B" | "C";
export interface Defect { family: Family; kind: string; row: number; text: string; }

export const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
export const showEsc = (row: string): string => JSON.stringify(row.replace(/\x1b/g, "ESC"));

/** The block cursor as the dark theme paints it: its face, the cell, then the reset. */
export const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/g;

function startsWithMark(text: string): boolean {
  // A Unicode mark (combining, enclosing, spacing): it never stands alone.
  return text.length > 0 && /^\p{M}/u.test(text);
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const high = c >= 0xd800 && c <= 0xdbff;
    const low = c >= 0xdc00 && c <= 0xdfff;
    if (!high && !low) continue;
    const next = text.charCodeAt(i + 1);
    const prev = text.charCodeAt(i - 1);
    if (high && !(next >= 0xdc00 && next <= 0xdfff)) return true;
    if (low && !(prev >= 0xd800 && prev <= 0xdbff)) return true;
    i++; // the pair is one character
  }
  return false;
}

/** The lead's four checks (D1 to D4) and the two added ones (D5, D6), on one row. */
export function scanRow(row: string, r: number, rowCount: number, width: number, leadChecksOnly: boolean): Defect[] {
  const out: Defect[] = [];
  const add = (family: Family, kind: string): void => {
    out.push({ family, kind: `${kind} (row ${r})`, row: r, text: showEsc(row.slice(0, 110)) });
  };
  if (/(^|[^\x1b])\[[0-9;]+m/.test(row)) add("A", "D1 a colour code is printed as text");
  if (/\x1b[^\[\]]/.test(row)) add("A", "D2 an ESC that starts no sequence");
  for (const m of row.matchAll(CURSOR_CELL)) {
    if (m[1]!.includes("\x1b") || m[1] === "") add("A", "D3 the cursor cell holds no character or an ESC");
    if (leadChecksOnly) continue;
    if (startsWithMark(m[1]!)) add("A", "D6 the cursor cell holds a combining mark apart from its base");
    if (startsWithMark(row.slice(m.index + m[0].length))) add("A", "D6 a combining mark follows the cursor cell, apart from its base");
  }
  if (!leadChecksOnly && hasLoneSurrogate(row)) add("A", "D5 a surrogate pair is cut");
  const w = Bun.stringWidth(stripAnsi(row));
  if (r < rowCount - 1 && w !== width && !row.includes("~")) {
    add(w > width ? "B" : "C", `D4 the row is ${w} cells, not ${width}`);
  }
  return out;
}

/** What a screen is supposed to show: the buffer line the cursor is on and
 *  the cursor's column in it (the matrix puts the cursor on line 0). */
export interface ScreenExpectation { line: string; column: number; }

/** Everything the checks find on one screen. The last row is the status line. */
export function scanScreen(rows: string[], width: number, _expect: ScreenExpectation, leadChecksOnly: boolean): Defect[] {
  return rows.flatMap((row, r) => scanRow(row ?? "", r, rows.length, width, leadChecksOnly));
}
