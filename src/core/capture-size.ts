/**
 * @file capture-size.ts
 * @description SPEC-411 piece 1 — the size of a capture (`--size WIDTHxHEIGHT`).
 *   The limits live here, and ONE function checks them at the two doors: the
 *   command line refuses a wrong size before any request is sent, and the
 *   daemon's capture call refuses a size beyond the limits, so that no call can
 *   stop the daemon.
 */

import { Either } from "../utils/task-either.ts";

/**
 * The smallest and the largest capture. Below 10 columns and 2 rows there is no
 * row of text next to the status line; above, one capture blocks the editor for
 * the whole render (710 ms at 1000x1000) and a very large size stops the daemon.
 */
export const CAPTURE_SIZE_LIMITS = {
  minWidth: 10,
  maxWidth: 1000,
  minHeight: 2,
  maxHeight: 500,
} as const;

/** A size within the limits. */
export interface CaptureSize {
  readonly width: number;
  readonly height: number;
}

/** A width or a height that is not allowed, with the limit named. */
export interface CaptureSizeProblem {
  readonly dimension: "width" | "height";
  /** What the dimension must be: "a whole number from 10 to 1000". */
  readonly expected: string;
  /** What is wrong: the dimension, what it must be, what was given. */
  readonly message: string;
}

/** The limits as one text, for the messages and the usage texts. */
export const captureSizeLimitsText = (): string =>
  `WIDTH ${CAPTURE_SIZE_LIMITS.minWidth}..${CAPTURE_SIZE_LIMITS.maxWidth}, `
  + `HEIGHT ${CAPTURE_SIZE_LIMITS.minHeight}..${CAPTURE_SIZE_LIMITS.maxHeight}`;

/** The limits of one dimension, as "[min, max]". */
const limitsOf = (dimension: "width" | "height"): readonly [number, number] =>
  dimension === "width"
    ? [CAPTURE_SIZE_LIMITS.minWidth, CAPTURE_SIZE_LIMITS.maxWidth]
    : [CAPTURE_SIZE_LIMITS.minHeight, CAPTURE_SIZE_LIMITS.maxHeight];

/** Why one dimension is not allowed, or null when it is or is not given. */
const checkDimension = (dimension: "width" | "height", value: number | undefined): CaptureSizeProblem | null => {
  if (value === undefined) return null;
  const [min, max] = limitsOf(dimension);
  if (Number.isInteger(value) && value >= min && value <= max) return null;
  const expected = `a whole number from ${min} to ${max}`;
  return {
    dimension,
    expected,
    message: `${dimension} must be ${expected} (got ${String(value)})`,
  };
};

/**
 * Why a width or a height given to the capture call is not allowed, or null when
 * both are. `undefined` means "not given": the capture then takes the size of
 * the frame, or 80 by 24. The width is checked first.
 */
export const checkCaptureSize = (width: number | undefined, height: number | undefined): CaptureSizeProblem | null =>
  checkDimension("width", width) ?? checkDimension("height", height);

/** The word of the flag: WIDTHxHEIGHT, two whole numbers in decimal, no space around. */
const SIZE_WORD = /^([0-9]+)x([0-9]+)$/;

/**
 * The size a `--size` word gives, or the reason the word is not one. The limits
 * are the same ones `checkCaptureSize` keeps.
 */
export const parseCaptureSize = (text: string): Either<string, CaptureSize> => {
  const match = SIZE_WORD.exec(text);
  // The word is shown the way JSON writes a string: a line break, a tab or another control
  // character in it becomes two characters on the same line, so the diagnostic stays one line.
  if (!match) return Either.left(`${JSON.stringify(text)} is not WIDTHxHEIGHT (${captureSizeLimitsText()})`);
  const width = Number(match[1]);
  const height = Number(match[2]);
  const problem = checkCaptureSize(width, height);
  return problem ? Either.left(problem.message) : Either.right({ width, height });
};
