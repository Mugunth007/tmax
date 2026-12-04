/**
 * @file buffer.ts
 * @description Canonical persistent text buffer contract.
 *
 * This is the ONE canonical `TextBuffer` interface for the tmax editor
 * (CHORE-44 Change 9). Operations are synchronous, immutable, and return
 * `Either<BufferError, T>` so callers handle errors explicitly without
 * exceptions. The class implementing this contract is `TextBufferImpl`
 * in `src/core/buffer.ts`.
 */

import type { Either } from "../../utils/task-either.ts";
import type {
  Position,
  Range,
  BufferError,
} from "./primitives.ts";

/**
 * Canonical persistent text buffer.
 *
 * Invariants:
 *  - all operations return a fresh `TextBuffer` (or value) wrapped in `Either`;
 *  - the receiver is never mutated;
 *  - the gap-buffer algorithm and performance invariants are owned by
 *    `TextBufferImpl` and are preserved byte-for-byte from the prior
 *    Either-returning buffer semantics.
 */
export interface TextBuffer {
  /** Get the entire buffer content. */
  getContent(): Either<BufferError, string>;

  /** Get content of a specific line. */
  getLine(lineNumber: number): Either<BufferError, string>;

  /** Get number of lines in buffer. */
  getLineCount(): Either<BufferError, number>;

  /** Insert text at position (returns new buffer). */
  insert(position: Position, text: string): Either<BufferError, TextBuffer>;

  /** Delete text in range (returns new buffer). */
  delete(range: Range): Either<BufferError, TextBuffer>;

  /** Replace text in range (returns new buffer). */
  replace(range: Range, text: string): Either<BufferError, TextBuffer>;

  /** Get text in range. */
  getText(range: Range): Either<BufferError, string>;

  /** Get buffer statistics. */
  getStats(): Either<BufferError, { lines: number; characters: number; words: number }>;
}

/**
 * SPEC-423: a range of a buffer marked with the name of a face. The end is the first cell
 * after the range. A range lives on the buffer as its text does: it is moved by the edits
 * of the buffer and it is not kept by a buffer made anew from a text.
 */
export interface FaceRange {
  readonly start: Position;
  readonly end: Position;
  readonly face: string;
}

/**
 * SPEC-423, piece 2: a range of a buffer whose lines are declared to be written in a language:
 * whole lines, from the first to the last. Its end is the cell after the last one of the last
 * line, a position of the text (never a line beyond the buffer): so the emptying of the buffer
 * removes it as it removes any range, and no declared range outlives its text. It follows the
 * text as a range with a face does.
 */
export interface LanguageRange {
  readonly start: Position;
  readonly end: Position;
  readonly language: string;
}

/**
 * SPEC-423, piece 2: the last line of a declared range. Its end is the cell after the last one of
 * its last line; when an edit leaves that line empty the end is the start of the line, and then
 * the line before is the last one of the range (an empty line has no cell to colour).
 */
export const lastLineOf = (range: LanguageRange): number => (range.end.column === 0 ? range.end.line - 1 : range.end.line);

/** SPEC-423: a range a buffer holds: with a face, or declared in a language. */
export type BufferRange = FaceRange | LanguageRange;

/**
 * SPEC-423: a buffer that can hold ranges with a face and ranges declared in a language.
 * `TextBuffer` itself does not change: a buffer that does not implement this holds no range.
 * `withFaces` returns a new buffer with the same text, these ranges with a face (in the order
 * given) and the ranges in a language it has; `withLanguages` the other way round.
 */
export interface FacedBuffer extends TextBuffer {
  getFaces(): readonly FaceRange[];
  withFaces(faces: readonly FaceRange[]): TextBuffer;
  getLanguages(): readonly LanguageRange[];
  withLanguages(languages: readonly LanguageRange[]): TextBuffer;
}

/** Whether a buffer can hold ranges with a face (SPEC-423). */
export const isFacedBuffer = (buffer: TextBuffer | null | undefined): buffer is FacedBuffer =>
  !!buffer && typeof (buffer as Partial<FacedBuffer>).getFaces === "function" && typeof (buffer as Partial<FacedBuffer>).withFaces === "function";

/** The ranges with a face of a buffer: its own when it can hold them, none otherwise. */
export const facesOf = (buffer: TextBuffer | null | undefined): readonly FaceRange[] =>
  isFacedBuffer(buffer) ? buffer.getFaces() : [];

/** The ranges declared in a language of a buffer (SPEC-423, piece 2): its own, none otherwise. */
export const languagesOf = (buffer: TextBuffer | null | undefined): readonly LanguageRange[] =>
  isFacedBuffer(buffer) ? buffer.getLanguages() : [];
