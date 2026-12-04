/**
 * @file faces.ts
 * @description SPEC-423: the table of the faces a range of a buffer can have, and the ranges
 * of a buffer as the spans a frame carries. The styles are those of the theme of the tokens
 * (`defaultDarkTheme` in ./types.ts): a colour or an attribute the editor draws already.
 * T-Lisp names a face; it does not define one.
 */

import type { ANSIStyle, FaceSpans } from "../core/contracts/editor.ts";
import { isFacedBuffer, type FacedBuffer, type TextBuffer } from "../core/contracts/buffer.ts";
import { Either } from "../utils/task-either.ts";

/** The faces, by name. */
export const FACE_STYLES: Readonly<Record<string, Readonly<ANSIStyle>>> = {
  "help-heading": { bold: true },
  "help-link": { fg: "#61afef" },
  "help-path": { fg: "#61afef", underline: true },
  "help-count": { dim: true },
};

/** The names of the faces, in the order of the table. */
export const FACE_NAMES: readonly string[] = Object.keys(FACE_STYLES);

/** The style of a face by its name, or undefined for a word that is not a face. */
export const faceStyle = (name: string): Readonly<ANSIStyle> | undefined =>
  Object.prototype.hasOwnProperty.call(FACE_STYLES, name) ? FACE_STYLES[name] : undefined;

/** The spans of each buffer that has a span. A buffer is a value (an edit makes another
 * buffer), so the spans of one buffer are made once, at its first read: the state of the editor
 * is read at every poll of a client, and a frame is drawn again for each key. */
const spansOfBuffer = new WeakMap<FacedBuffer, FaceSpans>();

/**
 * The ranges with a face of a buffer as the spans a frame carries (SPEC-423): by the number of
 * the line (`FaceSpans`). A range gives one span to each of its lines, its column slice on that
 * line cut to the length of the line. A line with no span has no key, so the spans cost what the
 * ranges cost, wherever in the buffer they are. undefined for a buffer with no span. Each span
 * carries the name of its face. The result is frozen, each span and its style included: it is
 * shared by every reader of the buffer and none can change it.
 */
export function faceSpansOf(buffer: TextBuffer | null | undefined): FaceSpans | undefined {
  if (!isFacedBuffer(buffer)) return undefined;
  const cached = spansOfBuffer.get(buffer);
  if (cached) return cached;
  const out: FaceSpans = {};
  let any = false;
  for (const range of buffer.getFaces()) {
    const style = faceStyle(range.face);
    if (style === undefined) continue;
    for (let line = range.start.line; line <= range.end.line; line++) {
      const text = buffer.getLine(line);
      const length = Either.isRight(text) ? text.right.length : 0;
      const from = line === range.start.line ? range.start.column : 0;
      const to = line === range.end.line ? range.end.column : length;
      const start = from; // a start is a cell of its line (the primitive refuses any other); past the end, the span is left out below
      const end = Math.max(start, Math.min(to, length));
      if (start >= end) continue;
      (out[line] ??= []).push(Object.freeze({ start, end, style: Object.freeze({ ...style }), face: range.face }));
      any = true;
    }
  }
  if (!any) return undefined;
  for (const line of Object.keys(out)) Object.freeze(out[Number(line)]!);
  const frozen: FaceSpans = Object.freeze(out);
  spansOfBuffer.set(buffer, frozen);
  return frozen;
}
