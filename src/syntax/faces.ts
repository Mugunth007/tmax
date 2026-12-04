/**
 * @file faces.ts
 * @description SPEC-423: the table of the faces a range of a buffer can have, and the ranges
 * of a buffer as the spans a frame carries. The styles are those of the theme of the tokens
 * (`defaultDarkTheme` in ./types.ts): a colour or an attribute the editor draws already.
 * T-Lisp names a face; it does not define one.
 */

import type { ANSIStyle, HighlightSpan } from "../core/contracts/editor.ts";
import { facesOf, type TextBuffer } from "../core/contracts/buffer.ts";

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

/**
 * The ranges with a face of a buffer as the spans a frame carries (SPEC-423): an array indexed
 * by the line of the buffer, as the flash is; a range gives one span a line, its column slice
 * on that line cut to the length of the line; the lines before the first one with a span have
 * an empty array, as the flash pads its own. undefined for a buffer with no range.
 */
export function faceSpansOf(buffer: TextBuffer | null | undefined, getLine: (line: number) => string): HighlightSpan[][] | undefined {
  const faces = facesOf(buffer);
  if (faces.length === 0) return undefined;
  let out: HighlightSpan[][] | undefined;
  for (const range of faces) {
    const style = faceStyle(range.face);
    if (style === undefined) continue;
    for (let line = range.start.line; line <= range.end.line; line++) {
      const length = getLine(line).length;
      const from = line === range.start.line ? range.start.column : 0;
      const to = line === range.end.line ? range.end.column : length;
      const start = from; // a start is a cell of its line (the primitive refuses any other); past the end, the span is left out below
      const end = Math.max(start, Math.min(to, length));
      if (start >= end) continue;
      out ??= [];
      (out[line] ??= []).push({ start, end, style: { ...style } });
    }
  }
  // the lines before the first one with a span: an empty array each, so the array is dense and rides the wire
  if (out) for (let line = 0; line < out.length; line++) out[line] ??= [];
  return out;
}
