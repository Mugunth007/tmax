/**
 * @file buffer-faces.ts
 * @description SPEC-423: how a range with a face follows the text of its buffer.
 *
 * Every edit of a buffer replaces a zone of the old text, from (startLine, startCol) to
 * (endLine, endCol), by `newLineCount` lines. The text before the zone and the text from
 * the end of the zone on are not changed. So a position of a range:
 *  - at or before the start of the zone does not move;
 *  - at or after the end of the zone moves with its text: a line after the last line of
 *    the zone moves by the change of the number of lines; on the last line of the zone it
    moves by the change of the length of that line. The start of a range must be strictly
 *    before the zone to stay, and the end of a range stays at the start of the zone: so text
 *    inserted exactly at the start of a range or exactly at its end is outside it;
 *  - inside the zone marked text that was replaced: the end of a range becomes the start
 *    of the zone (the text before it still exists), the start of a range becomes where
 *    the text after the zone begins now. A range left with no cell is removed.
 */

import type { Position } from "./contracts/primitives.ts";

/** The zone of an edit of a buffer. Lines and columns are those of the OLD buffer. */
export interface EditZone {
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  /** How many lines the zone is replaced by (one for a deletion). */
  readonly newLineCount: number;
  /** The length of the last line of the zone before the edit. */
  readonly oldLastLineLength: number;
  /** The length of the last new line after the edit. */
  readonly newLastLineLength: number;
}

const before = (p: Position, line: number, col: number): boolean => p.line < line || (p.line === line && p.column < col);
const atOrBefore = (p: Position, line: number, col: number): boolean => p.line < line || (p.line === line && p.column <= col);
const atOrAfter = (p: Position, line: number, col: number): boolean => p.line > line || (p.line === line && p.column >= col);

/** Where the text at or after the end of the zone begins after the edit. */
const afterZone = (zone: EditZone): Position => ({
  line: zone.endLine + zone.newLineCount - 1 - (zone.endLine - zone.startLine),
  column: zone.endCol + (zone.newLastLineLength - zone.oldLastLineLength),
});

/** A position at or after the end of the zone, moved with its text. */
function movedAfter(p: Position, zone: EditZone): Position {
  const shift = zone.newLineCount - 1 - (zone.endLine - zone.startLine);
  return p.line === zone.endLine ? { line: p.line + shift, column: p.column + (zone.newLastLineLength - zone.oldLastLineLength) } : { line: p.line + shift, column: p.column };
}

/** A range of a buffer: the two ends every kind of range has (SPEC-423: a face, a language). */
interface BufferRangeEnds {
  readonly start: Position;
  readonly end: Position;
}

/** The ranges of a buffer after an edit of its text: each range moved by the rule of the file, in its order. */
export function moveFaces<T extends BufferRangeEnds>(faces: readonly T[], zone: EditZone): T[] {
  if (faces.length === 0) return [];
  const out: T[] = [];
  for (const range of faces) {
    const { start, end } = range;
    let newStart: Position;
    let newEnd: Position;
    // the start: strictly before the zone it stays; at the start of the zone or after the end of
    // the zone it moves with the text after the zone (so text inserted exactly at the start of a
    // range is outside it); inside the zone it becomes where the text after the zone begins.
    if (before(start, zone.startLine, zone.startCol)) newStart = start;
    else if (atOrAfter(start, zone.endLine, zone.endCol)) newStart = movedAfter(start, zone);
    else if (atOrAfter(end, zone.endLine, zone.endCol)) newStart = afterZone(zone);
    else continue; // the whole text of the range was replaced
    // the end: at or before the start of the zone it stays (so text inserted exactly at the end
    // of a range is outside it); at or after the end of the zone it moves with its text.
    if (atOrBefore(end, zone.startLine, zone.startCol)) newEnd = end;
    else if (atOrAfter(end, zone.endLine, zone.endCol)) newEnd = movedAfter(end, zone);
    else if (before(start, zone.startLine, zone.startCol)) newEnd = { line: zone.startLine, column: zone.startCol };
    else continue;
    if (newStart.line > newEnd.line || (newStart.line === newEnd.line && newStart.column >= newEnd.column)) continue; // left with no cell
    out.push({ ...range, start: newStart, end: newEnd });
  }
  return out;
}
