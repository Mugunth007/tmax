/**
 * @file unwind-protect.test.ts
 * @description `unwind-protect` — the cleanup form of T-Lisp (RFC-016, tier 3;
 *   ADR-0333; asked for by #387). `(unwind-protect body cleanup...)`: after any
 *   exit of the body the cleanup forms run in order, until all have run or one
 *   throws. ONE precedence rule when more than one thing fails: the body's
 *   throw goes on; else the body's error object is the answer; else the first
 *   failure of a cleanup; else the body's value.
 *
 *   The nine combinations of a body that returns, answers an error or throws
 *   with a cleanup that returns, answers an error or throws are the matrix
 *   below; each runs through both entry points, `execute()` and
 *   `executeAsync()`. The form is registered `sync-only`: the second entry
 *   point reaches the same evaluation; these rows do not claim that an
 *   asynchronous subform would be awaited.
 */
import { describe, test, expect } from "bun:test";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { TLispValue, EvalError } from "../../src/tlisp/types.ts";

type Interpreter = InstanceType<typeof TLispInterpreterImpl>;
type Result = Either<EvalError, TLispValue>;

/** Three known error objects, told apart by message, details and diagnostic. */
const error = (message: string, which: string): EvalError =>
  ({
    type: "EvalError",
    variant: "RuntimeError",
    message,
    details: { which },
    diagnostic: { severity: "error", code: `E-${which}`, message },
  }) as unknown as EvalError;
const BODY = error("the body failed", "body");
const CLEANUP = error("the cleanup failed", "cleanup");
/** What `editor-quit` answers: recognised by its exact message (`src/editor/editor.ts`). */
const QUIT: EvalError = { type: "EvalError", variant: "RuntimeError", message: "EDITOR_QUIT_SIGNAL" } as EvalError;

/** An interpreter with four test primitives and the list the rows record into. */
function interpreter(): Interpreter {
  const i = new TLispInterpreterImpl();
  i.defineBuiltin("zz-body-error", () => Either.left(BODY));
  i.defineBuiltin("zz-cleanup-error", () => Either.left(CLEANUP));
  i.defineBuiltin("zz-quit", () => Either.left(QUIT));
  i.defineBuiltin("zz-throw", () => {
    throw new Error("host failure");
  });
  i.execute("(defvar zz-order (list)) (defun zz-note (x) (setq zz-order (append zz-order (list x))) nil)");
  return i;
}

/** What the rows recorded, in order. */
const order = (i: Interpreter): (string | number)[] =>
  ((i.execute("zz-order") as unknown as { right: { value: { value: string | number }[] } }).right.value).map((v) => v.value);

/** Extract the `.value` from a successful eval; throw the Left message if failed. */
function val(r: Result): unknown {
  if (Either.isLeft(r)) throw new Error(`eval failed: ${r.left.message}`);
  return (r.right as { value: unknown }).value;
}

/** The error of a failed eval; throws when the eval succeeded. */
function leftOf(r: Result): EvalError {
  if (Either.isRight(r)) throw new Error(`expected an error, got ${JSON.stringify(r.right.value)}`);
  return r.left;
}

/** A T-Lisp form that records X. */
const note = (x: string | number): string => `(zz-note ${typeof x === "number" ? x : JSON.stringify(x)})`;

type Body = "returns" | "error" | "throws";
type Cleanup = "returns" | "error" | "throws";

/** The body of the matrix: each records `body`, then returns 7, answers BODY, or throws a return-from of 9. */
const bodyForm = (body: Body): string =>
  body === "returns" ? `(progn ${note("body")} 7)` : body === "error" ? `(progn ${note("body")} (zz-body-error))` : `(progn ${note("body")} (return-from zz-f 9))`;

/** The decisive cleanup of the matrix: each records `cleanup`, then returns, answers CLEANUP, or throws a return-from of 42. */
const cleanupForm = (cleanup: Cleanup): string =>
  cleanup === "returns"
    ? `(progn ${note("cleanup")} nil)`
    : cleanup === "error"
      ? `(progn ${note("cleanup")} (zz-cleanup-error))`
      : `(progn ${note("cleanup")} (return-from zz-f 42))`;

/** What one matrix cell answers: the function's value, or the error object (by identity). */
type Answer = { value: number } | { error: EvalError };

/** Define `zz-f` around the form and call it, through one entry point. */
async function callForm(i: Interpreter, src: string, entry: "execute" | "executeAsync"): Promise<Result> {
  i.execute(`(defun zz-f () ${src})`);
  return entry === "execute" ? i.execute("(zz-f)") : i.executeAsync("(zz-f)");
}

function expectAnswer(r: Result, answer: Answer): void {
  if ("error" in answer) expect(leftOf(r)).toBe(answer.error);
  else expect(val(r)).toBe(answer.value);
}

describe("unwind-protect — the matrix: three exits of the body by three exits of the decisive cleanup", () => {
  const cells: readonly (readonly [Body, Cleanup, Answer, (string | number)[], boolean])[] = [
    // body, cleanup, the answer, what ran in order, red on 081e7d68 (the code of round 4)
    ["returns", "returns", { value: 7 }, ["body", "before", "cleanup", "after"], false],
    ["returns", "error", { error: CLEANUP }, ["body", "before", "cleanup", "after"], false],
    ["returns", "throws", { value: 42 }, ["body", "before", "cleanup"], false],
    ["error", "returns", { error: BODY }, ["body", "before", "cleanup", "after"], false],
    ["error", "error", { error: BODY }, ["body", "before", "cleanup", "after"], false],
    ["error", "throws", { error: BODY }, ["body", "before", "cleanup"], true],
    ["throws", "returns", { value: 9 }, ["body", "before", "cleanup", "after"], false],
    ["throws", "error", { value: 9 }, ["body", "before", "cleanup", "after"], false],
    ["throws", "throws", { value: 9 }, ["body", "before", "cleanup"], false],
  ];

  for (const entry of ["execute", "executeAsync"] as const) {
    for (const [body, cleanup, answer, ran] of cells) {
      test(`${entry}: the body ${body}, the cleanup ${cleanup} → ${"error" in answer ? "the body's error object" : answer.value}`, async () => {
        const i = interpreter();
        const r = await callForm(i, `(unwind-protect ${bodyForm(body)} ${note("before")} ${cleanupForm(cleanup)} ${note("after")})`, entry);
        expectAnswer(r, answer);
        // A cleanup that throws stops the cleanups after it: `after` did not run.
        expect(order(i)).toEqual(ran);
      });
    }
  }
});

describe("unwind-protect — which failure wins when several compete", () => {
  test("the body succeeded: an earlier cleanup's error wins over a later cleanup's throw", async () => {
    for (const entry of ["execute", "executeAsync"] as const) {
      const i = interpreter();
      const r = await callForm(
        i,
        `(unwind-protect 7 (progn ${note("first")} (zz-cleanup-error)) (progn ${note("second")} (return-from zz-f 42)) ${note("after")})`,
        entry,
      );
      expect(leftOf(r)).toBe(CLEANUP);
      expect(order(i)).toEqual(["first", "second"]);
    }
  });

  test("two exceptions, told apart by their value: the body's is the one that goes on", () => {
    // `return-from` makes a new exception each time. The body's carries 9, the cleanup's 42:
    // which one leaves the function says which object went on. (The name a return-from carries
    // is not what decides here: a return-from exits the function whose body holds the form.)
    const i = interpreter();
    i.execute("(defun zz-f () (unwind-protect (return-from zz-f 9) (return-from zz-f 42)))");
    expect(val(i.execute("(zz-f)"))).toBe(9);
  });

  test("a primitive that fails on the host in the body: the cleanups run and the failure goes on", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (zz-throw) ${note("before")} ${note("after")})`);
    expect(leftOf(r).message).toBe("host failure");
    expect(order(i)).toEqual(["before", "after"]);
  });

  test("a primitive that fails on the host in the body, then a cleanup that throws: that same failure is the answer, and the cleanups after the throw did not run", async () => {
    for (const entry of ["execute", "executeAsync"] as const) {
      const i = interpreter();
      const r = await callForm(i, `(unwind-protect (zz-throw) ${note("before")} (progn ${note("cleanup")} (return-from zz-f 42)) ${note("after")})`, entry);
      expect(leftOf(r).message).toBe("host failure");
      expect(order(i)).toEqual(["before", "cleanup"]);
    }
  });

  test("the editor's quit signal as the body, then a cleanup that throws: the quit signal is the answer — the same object", async () => {
    for (const entry of ["execute", "executeAsync"] as const) {
      const i = interpreter();
      const r = await callForm(i, `(unwind-protect (zz-quit) ${note("before")} (progn ${note("cleanup")} (return-from zz-f 42)))`, entry);
      expect(leftOf(r)).toBe(QUIT);
      expect(leftOf(r).message).toBe("EDITOR_QUIT_SIGNAL");
      expect(order(i)).toEqual(["before", "cleanup"]);
    }
  });
});

describe("unwind-protect — the error object is not rebuilt", () => {
  test("the body's error is the answer as the same object: message, variant, details, diagnostic", () => {
    const r = interpreter().execute("(unwind-protect (zz-body-error) nil)");
    const e = leftOf(r);
    expect(e).toBe(BODY);
    expect(e.message).toBe("the body failed");
    expect(e.variant).toBe("RuntimeError");
    expect(e.details).toEqual({ which: "body" });
    expect(e.diagnostic?.code).toBe("E-body");
  });

  test("what a condition-case handler is given: the message alone", () => {
    expect(val(interpreter().execute("(condition-case e (zz-body-error) (error (m) m))"))).toBe("the body failed");
    expect(val(interpreter().execute("(condition-case e (zz-body-error) (error (m) (if (stringp m) \"a string\" \"something else\")))"))).toBe("a string");
  });
});

describe("unwind-protect — the shape of the form", () => {
  test("a body alone is allowed", () => {
    expect(val(interpreter().execute("(unwind-protect 5)"))).toBe(5);
  });

  test("no body is a syntax error, and the cleanups are not run", () => {
    const i = interpreter();
    const r = i.execute("(unwind-protect)");
    expect(leftOf(r).message).toMatch(/^unwind-protect requires a body/);
    expect(order(i)).toEqual([]);
  });

  test("nested, the inner body answering an error: each level's cleanup ran, innermost first, and the answer is that error object", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (unwind-protect (zz-body-error) ${note("inner")}) ${note("outer")})`);
    expect(leftOf(r)).toBe(BODY);
    expect(order(i)).toEqual(["inner", "outer"]);
  });

  test("a recursion 300 000 calls deep inside the body completes, and the cleanup runs after it", () => {
    const i = interpreter();
    i.execute("(defun zz-count-down (n) (if (= n 0) 0 (zz-count-down (- n 1))))");
    expect(val(i.execute(`(unwind-protect (zz-count-down 300000) ${note("done")})`))).toBe(0);
    expect(order(i)).toEqual(["done"]);
  });

  test("a return-from with no function to return from, in the body: the cleanup runs and the error goes on", () => {
    const i = interpreter();
    const r = i.execute(`(unwind-protect (return-from zz-nowhere 1) ${note("cleanup")})`);
    expect(leftOf(r).message).toMatch(/has no enclosing function/);
    expect(order(i)).toEqual(["cleanup"]);
  });

  test("it is not a function; a variable may carry its name, and the body and the cleanup read that variable", () => {
    const i = interpreter();
    expect(val(i.execute('(functionp "unwind-protect")'))).toBe(false);
    const after = i.execute(`(let ((unwind-protect 37)) (progn (unwind-protect (zz-note unwind-protect) (zz-note unwind-protect) nil) unwind-protect))`);
    // Inside the form the name still names the variable; after the form the binding is the same.
    expect(order(i)).toEqual([37, 37]);
    expect(val(after)).toBe(37);
    // The form itself is still the form where no variable shadows it.
    expect(val(interpreter().execute("(unwind-protect 1 2)"))).toBe(1);
  });
});
