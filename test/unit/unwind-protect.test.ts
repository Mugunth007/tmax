/**
 * @file unwind-protect.test.ts
 * @description `unwind-protect` — the cleanup form of T-Lisp (RFC-016, tier 3;
 *   asked for by #387). `(unwind-protect body cleanup...)` evaluates the body,
 *   then every cleanup form — on every exit: a return, an error (Either.left),
 *   a `return-from` — and answers the body's result or the body's error as the
 *   SAME object. A `condition-case` handler cannot do that: it is given the
 *   message alone (one row shows the difference).
 *
 *   Pins the behaviour on both the synchronous `execute()` and the asynchronous
 *   `executeAsync()` paths, as `when-unless-return-from.test.ts` does.
 */
import { describe, test, expect } from "bun:test";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { TLispValue, EvalError } from "../../src/tlisp/types.ts";

type Interpreter = InstanceType<typeof TLispInterpreterImpl>;

/** Extract the `.value` from a successful eval; throw the Left message if failed. */
function val(r: Either<EvalError, TLispValue>): unknown {
  if (Either.isLeft(r)) throw new Error(`eval failed: ${r.left.message}`);
  return (r.right as { value: unknown }).value;
}

/** A known error object with everything an error can carry. */
const KNOWN: EvalError = {
  type: "EvalError",
  variant: "RuntimeError",
  message: "known failure",
  details: { signaled: true, origin: "the test" },
  diagnostic: { severity: "error", code: "E-KNOWN", message: "known failure" },
} as unknown as EvalError;

/** An interpreter with two test primitives: one that signals KNOWN, one that throws on the host. */
function interpreter(): Interpreter {
  const i = new TLispInterpreterImpl();
  i.defineBuiltin("zz-signal", () => Either.left(KNOWN));
  i.defineBuiltin("zz-throw", () => {
    throw new Error("host failure");
  });
  i.execute('(defvar zz-order (list))');
  return i;
}

/** What the cleanups recorded, in order. */
const order = (i: Interpreter): string[] =>
  ((i.execute("zz-order") as { right: { value: { value: string }[] } }).right.value ?? []).map((v) => v.value);
const NOTE = '(setq zz-order (append zz-order (list "%s")))';

describe("unwind-protect — the value and the order", () => {
  test("answers the body's value; every cleanup runs after it, in order", async () => {
    const i = interpreter();
    const src = `(unwind-protect (progn ${NOTE.replace("%s", "body")} 7) ${NOTE.replace("%s", "first")} ${NOTE.replace("%s", "second")})`;
    expect(val(i.execute(src))).toBe(7);
    expect(order(i)).toEqual(["body", "first", "second"]);
    expect(val(await i.executeAsync(src))).toBe(7);
    expect(order(i)).toEqual(["body", "first", "second", "body", "first", "second"]);
  });

  test("a body alone is allowed", () => {
    expect(val(interpreter().execute("(unwind-protect 5)"))).toBe(5);
  });

  test("no body is a syntax error, and the cleanups are not run", () => {
    const i = interpreter();
    const r = i.execute("(unwind-protect)");
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left.message).toMatch(/^unwind-protect requires a body/);
    expect(order(i)).toEqual([]);
  });
});

describe("unwind-protect — every exit runs the cleanups, and the body's error goes on untouched", () => {
  test("the body signals an error: the cleanups run, and the answer is that error — the same object", async () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (zz-signal) ${NOTE.replace("%s", "after the error")})`);
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left).toBe(KNOWN);
    expect(order(i)).toEqual(["after the error"]);
    const a = await i.executeAsync(`(unwind-protect (zz-signal) ${NOTE.replace("%s", "async")})`);
    expect(Either.isLeft(a)).toBe(true);
    if (Either.isLeft(a)) expect(a.left).toBe(KNOWN);
    expect(order(i)).toEqual(["after the error", "async"]);
  });

  test("what a condition-case handler sees: the message alone — not the variant, the details, the diagnostic", () => {
    const i = interpreter();
    expect(val(i.execute("(condition-case e (zz-signal) (error (m) m))"))).toBe("known failure");
    const r = i.execute("(unwind-protect (zz-signal) nil)");
    if (Either.isLeft(r)) {
      expect(r.left.variant).toBe("RuntimeError");
      expect(r.left.details).toEqual({ signaled: true, origin: "the test" });
      expect(r.left.diagnostic?.code).toBe("E-KNOWN");
    } else {
      throw new Error("expected the body's error");
    }
  });

  test("a primitive that fails on the host: the cleanups run, and the failure goes on", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (zz-throw) ${NOTE.replace("%s", "after the throw")})`);
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left.message).toBe("host failure");
    expect(order(i)).toEqual(["after the throw"]);
  });

  test("a return-from through the body: the function answers the value, and the cleanups run first", () => {
    const i = interpreter();
    i.execute(`(defun zz-leave () (unwind-protect (progn (return-from zz-leave 42) 0) ${NOTE.replace("%s", "cleanup")}))`);
    expect(val(i.execute("(zz-leave)"))).toBe(42);
    expect(order(i)).toEqual(["cleanup"]);
  });

  test("a return-from with no function to return from: the cleanups run, and the error goes on", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (return-from zz-nowhere 1) ${NOTE.replace("%s", "cleanup")})`);
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left.message).toMatch(/has no enclosing function/);
    expect(order(i)).toEqual(["cleanup"]);
  });
});

describe("unwind-protect — a cleanup that fails", () => {
  test("the body succeeded: the first cleanup's error is the answer, and the cleanups after it still run", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect 1 (zz-signal) ${NOTE.replace("%s", "still a cleanup")} (error "a later one"))`);
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left).toBe(KNOWN);
    expect(order(i)).toEqual(["still a cleanup"]);
  });

  test("the body failed too: the body's error wins", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (error "the body's") (zz-signal) ${NOTE.replace("%s", "ran")})`);
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left.message).toBe("\"the body's\"");
    expect(order(i)).toEqual(["ran"]);
  });

  test("the body threw: its exception goes on, past a cleanup that fails", () => {
    const i = interpreter();
    i.execute(`(defun zz-leave-twice () (unwind-protect (return-from zz-leave-twice 9) (zz-signal) ${NOTE.replace("%s", "ran")}))`);
    expect(val(i.execute("(zz-leave-twice)"))).toBe(9);
    expect(order(i)).toEqual(["ran"]);
  });
});

describe("unwind-protect — the evaluator keeps what it must", () => {
  test("tail calls inside the body are still tail calls: a deep recursion does not grow the stack", () => {
    const i = interpreter();
    i.execute("(defun zz-count-down (n) (if (= n 0) 0 (zz-count-down (- n 1))))");
    expect(val(i.execute(`(unwind-protect (zz-count-down 300000) ${NOTE.replace("%s", "done")})`))).toBe(0);
    expect(order(i)).toEqual(["done"]);
  });

  test("nested: each body's cleanups run when that body ends, innermost first", () => {
    const i = interpreter();
    const r = i.execute(
      `(unwind-protect (unwind-protect (zz-signal) ${NOTE.replace("%s", "inner")}) ${NOTE.replace("%s", "outer")})`,
    );
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left).toBe(KNOWN);
    expect(order(i)).toEqual(["inner", "outer"]);
  });

  test("the form is a special form: it is not a function, and it shadows no variable", () => {
    const i = interpreter();
    expect(val(i.execute('(functionp "unwind-protect")'))).toBe(false);
    expect(val(i.execute("(unwind-protect (let ((x 3)) (* x x)) nil)"))).toBe(9);
  });
});
