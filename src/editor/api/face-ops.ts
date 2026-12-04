/**
 * @file face-ops.ts
 * @description SPEC-423 — the primitives of a face on a range of a buffer:
 * `buffer-set-face`, `buffer-faces` and `buffer-face-clear`.
 *
 * A range lives on the buffer as its text does (`src/core/buffer-faces.ts`): the primitive
 * gives the editor a new buffer with the ranges, through the one closure every edit goes
 * through. The current buffer only is touched. The name of a face is one of the table
 * (`src/syntax/faces.ts`): a word that is not there is refused and named.
 */

import type { TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createList, createNil, createNumber, createString } from "../../tlisp/values.ts";
import { Either } from "../../utils/task-either.ts";
import { createValidationError, type AppError } from "../../error/types.ts";
import { isFacedBuffer, type FaceRange, type FacedBuffer, type TextBuffer } from "../../core/contracts/buffer.ts";
import { faceStyle, FACE_NAMES } from "../../syntax/faces.ts";

export interface FaceOpsContext {
  getCurrentBuffer: () => TextBuffer | null;
  setCurrentBuffer: (buffer: TextBuffer) => void;
}

const isWhole = (value: number): boolean => Number.isInteger(value);

/** The error of a wrong number of arguments. */
const arity = (name: string, args: TLispValue[], expected: string): Either<AppError, never> =>
  Either.left(createValidationError('ConstraintViolation', `${name} requires ${expected}`, 'args', args.length, expected));

/** "LINE:COL" as the errors of the primitives name a position. */
const at = (line: number, col: number): string => `${line}:${col}`;

/**
 * Check a range against a buffer: four whole numbers, a range that is not backwards, a start and
 * an end inside the buffer (the end may be the cell after the last one of its line). Each
 * refusal names the range.
 */
export function checkRange(buffer: TextBuffer, sl: number, sc: number, el: number, ec: number): Either<string, FaceRange> {
  if (![sl, sc, el, ec].every(isWhole)) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} has a number that is not a whole number`);
  if (sl > el || (sl === el && sc > ec)) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is backwards`);
  const count = buffer.getLineCount();
  if (Either.isLeft(count)) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer: ${count.left}`);
  if (sl < 0 || el < 0 || sl >= count.right || el >= count.right) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer, which has ${count.right} lines`);
  const startLine = buffer.getLine(sl);
  const endLine = buffer.getLine(el);
  if (Either.isLeft(startLine)) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer: ${startLine.left}`);
  if (Either.isLeft(endLine)) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer: ${endLine.left}`);
  if (sc < 0 || sc > startLine.right.length) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer: line ${sl} has ${startLine.right.length} cells`);
  if (ec < 0 || ec > endLine.right.length) return Either.left(`the range ${at(sl, sc)} to ${at(el, ec)} is outside the buffer: line ${el} has ${endLine.right.length} cells`);
  return Either.right({ start: { line: sl, column: sc }, end: { line: el, column: ec }, face: "" });
}

/** A range as the value T-Lisp reads: `(start-line start-col end-line end-col "face")`. */
const rangeValue = (r: FaceRange): TLispValue =>
  createList([createNumber(r.start.line), createNumber(r.start.column), createNumber(r.end.line), createNumber(r.end.column), createString(r.face)]);

/** The buffer that must receive the ranges: the current one, and one that can hold them. */
function facedCurrent(ctx: FaceOpsContext, name: string): Either<AppError, FacedBuffer> {
  const buffer = ctx.getCurrentBuffer();
  if (!buffer) return Either.left(createValidationError('ConstraintViolation', `${name} requires a current buffer`, 'buffer', 'none', 'a buffer'));
  if (!isFacedBuffer(buffer)) return Either.left(createValidationError('ConstraintViolation', `${name}: the current buffer cannot hold a face`, 'buffer', 'plain', 'a buffer that can hold ranges'));
  return Either.right(buffer);
}

export function createFaceOps(ctx: FaceOpsContext): Map<string, TLispFunctionImpl> {
  const api = new Map<string, TLispFunctionImpl>();

  // (buffer-set-face START-LINE START-COL END-LINE END-COL "FACE")
  api.set("buffer-set-face", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 5) return arity("buffer-set-face", args, "5 arguments: start-line start-col end-line end-col face");
    for (let i = 0; i < 4; i++) {
      if (args[i]!.type !== "number") return Either.left(createValidationError('TypeError', `buffer-set-face argument ${i + 1} must be a number`, 'args', args[i]!.type, 'number'));
    }
    if (args[4]!.type !== "string") return Either.left(createValidationError('TypeError', "buffer-set-face argument 5 must be a string: the name of a face", 'args', args[4]!.type, 'string'));
    const face = args[4]!.value as string;
    if (faceStyle(face) === undefined) {
      return Either.left(createValidationError('ConstraintViolation', `buffer-set-face: "${face}" is not a face. The faces are: ${FACE_NAMES.join(", ")}`, 'face', face, FACE_NAMES.join(", ")));
    }
    const buffer = facedCurrent(ctx, "buffer-set-face");
    if (Either.isLeft(buffer)) return buffer;
    const sl = args[0]!.value as number;
    const sc = args[1]!.value as number;
    const el = args[2]!.value as number;
    const ec = args[3]!.value as number;
    const checked = checkRange(buffer.right, sl, sc, el, ec);
    if (Either.isLeft(checked)) {
      return Either.left(createValidationError('ConstraintViolation', `buffer-set-face: ${checked.left}`, 'range', `${at(sl, sc)}-${at(el, ec)}`, 'a range inside the buffer'));
    }
    ctx.setCurrentBuffer(buffer.right.withFaces([...buffer.right.getFaces(), { ...checked.right, face }]));
    return Either.right(createNil());
  });

  // (buffer-faces)
  api.set("buffer-faces", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) return arity("buffer-faces", args, "no arguments");
    const buffer = ctx.getCurrentBuffer();
    return Either.right(createList(buffer && isFacedBuffer(buffer) ? buffer.getFaces().map(rangeValue) : []));
  });

  // (buffer-face-clear)
  api.set("buffer-face-clear", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) return arity("buffer-face-clear", args, "no arguments");
    const buffer = facedCurrent(ctx, "buffer-face-clear");
    if (Either.isLeft(buffer)) return buffer;
    ctx.setCurrentBuffer(buffer.right.withFaces([]));
    return Either.right(createNil());
  });

  return api;
}
