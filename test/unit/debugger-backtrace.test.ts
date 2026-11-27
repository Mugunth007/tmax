import { describe, test, expect } from "bun:test";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import type { EvalError } from "../../src/error/types.ts";

/**
 * RFC-043, Phase 1, item 10: `--backtrace` shows the stack of the latest
 * diagnostic. The client evaluates `(tlisp-backtrace)`; before Phase 1 that
 * read the live stack of its own evaluation, which is always empty, so the
 * flag printed "No backtrace available." for every error.
 */

/** The value of a successful evaluation. */
const valueOf = (result: unknown): unknown => (result as { right?: { value?: unknown } })?.right?.value;

/** The strings of a list that an evaluation returned, or nil, or another value. */
const linesOf = (result: unknown): unknown => {
  const value = valueOf(result);
  return Array.isArray(value) ? (value as { value: string }[]).map((item) => item.value) : value;
};

/** The error of a failed evaluation. */
const errorOf = (result: unknown): EvalError => (result as { left: EvalError }).left;

const source = `(defun a (x)
  (+ 0 (car x)))
(defun b (y)
  (+ 0 (a y)))
(defun c ()
  (+ 0 (b 1)))
`;

describe("RFC-043 phase 1: tlisp-backtrace", () => {
  test("it is nil when no error was made", () => {
    const interpreter = new TLispInterpreterImpl();
    interpreter.execute("(+ 1 2)");
    expect(linesOf(interpreter.execute("(tlisp-backtrace)"))).toBe(null);
  });

  test("it shows the stack of the latest error, the frame nearest the error first, with its call location", () => {
    const interpreter = new TLispInterpreterImpl();
    interpreter.execute(source, undefined, "stack.tlisp");
    errorOf(interpreter.execute("(c)"));

    expect(linesOf(interpreter.execute("(tlisp-backtrace)"))).toEqual([
      "1: car at stack.tlisp:2:9",
      "2: a at stack.tlisp:4:9",
      "3: b at stack.tlisp:6:9",
      // The call of c is the string that was evaluated to run it.
      "4: c at <string>:1:2",
    ]);
  });

  test("it shows the latest error, not an earlier one", () => {
    const interpreter = new TLispInterpreterImpl();
    interpreter.execute(source, undefined, "stack.tlisp");
    errorOf(interpreter.execute("(c)"));
    errorOf(interpreter.execute("(defun later () (+ 0 (car 9)))\n(later)", undefined, "second.tlisp"));

    expect(linesOf(interpreter.execute("(tlisp-backtrace)"))).toEqual([
      "1: car at second.tlisp:1:23",
      "2: later at second.tlisp:2:2",
    ]);
  });

  test("a frame without a call location says so", () => {
    // The function is called through a variable: the call expression is the
    // symbol `fn`, and the function itself has no position of its own.
    const interpreter = new TLispInterpreterImpl();
    errorOf(interpreter.execute(`(defvar fn (lambda (x) (+ 0 (car x))))
(funcall fn 1)`));

    expect(linesOf(interpreter.execute("(tlisp-backtrace)"))).toEqual([
      "1: car at <string>:1:30",
      "2: <anonymous> (no source)",
      "3: funcall at <string>:2:2",
    ]);
  });

  test("a call at the top level has its position", () => {
    const interpreter = new TLispInterpreterImpl();
    errorOf(interpreter.execute("(car 1)"));
    expect(linesOf(interpreter.execute("(tlisp-backtrace)"))).toEqual(["1: car at <string>:1:2"]);
  });
});
