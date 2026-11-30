/**
 * @file unwind-protect.test.ts
 * @description `unwind-protect` — the cleanup form of T-Lisp (RFC-016, tier 3;
 *   ADR-0333; asked for by #387).
 *
 *   Every row here is a table row: its cells are the setup (the body and the
 *   cleanups, by their source), the expected answer and the expected trace of
 *   what ran. ONE runner (`row`) evaluates the form from the setup cells and
 *   asserts the expectation cells; the title is RENDERED from those same
 *   cells, so a title cannot claim anything its row does not assert. An error
 *   is asserted as the error OBJECT the test's primitive answered (`identity`)
 *   or by its message (`messageIs`, `messageMatches`) — the title says which.
 *
 *   "The error object" means the failure as it left the body's evaluation.
 *   Since the debugger (RFC-043) the evaluator attaches a failure snapshot to
 *   an error when it first leaves the expression that failed — a new object,
 *   once; an error that has a snapshot is left alone. So the form answers the
 *   failure WITH its snapshot, and `identity` asserts every field of the error
 *   the primitive answered and that the snapshot names that same failure. An
 *   error rebuilt from its message (what a `condition-case` handler must do)
 *   has neither the fields nor that snapshot.
 *
 *   The form is registered `sync-only`: the `executeAsync` rows show that the
 *   second entry point reaches the same evaluation; no row claims that an
 *   asynchronous subform would be awaited.
 */
import { describe, test, expect } from "bun:test";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { TLispValue, EvalError } from "../../src/tlisp/types.ts";

type Interpreter = InstanceType<typeof TLispInterpreterImpl>;
type Result = Either<EvalError, TLispValue>;

/** Known error objects, told apart by message, details and diagnostic. */
const error = (message: string, which: string): EvalError =>
  ({
    type: "EvalError",
    variant: "RuntimeError",
    message,
    details: { which },
    diagnostic: { severity: "error", code: `E-${which}`, message },
  }) as unknown as EvalError;
const BODY = error("the body failed", "body");
const CLEANUP1 = error("the first cleanup failed", "cleanup1");
const CLEANUP2 = error("the second cleanup failed", "cleanup2");
/** What `editor-quit` answers: recognised by its exact message (`src/editor/editor.ts`). */
const QUIT: EvalError = { type: "EvalError", variant: "RuntimeError", message: "EDITOR_QUIT_SIGNAL" } as EvalError;

/** An interpreter with the test primitives and the list the rows record into. */
function interpreter(): Interpreter {
  const i = new TLispInterpreterImpl();
  i.defineBuiltin("zz-body-error", () => Either.left(BODY));
  i.defineBuiltin("zz-cleanup1-error", () => Either.left(CLEANUP1));
  i.defineBuiltin("zz-cleanup2-error", () => Either.left(CLEANUP2));
  i.defineBuiltin("zz-quit", () => Either.left(QUIT));
  i.defineBuiltin("zz-throw", () => {
    throw new Error("host failure");
  });
  i.execute('(defvar zz-order (list)) (defun zz-note (x) (setq zz-order (append zz-order (list x))) nil) (defun zz-count-down (n) (if (= n 0) 0 (zz-count-down (- n 1))))');
  return i;
}

/** What the row recorded, in order. */
const order = (i: Interpreter): unknown[] =>
  ((i.execute("zz-order") as unknown as { right: { value: { value: unknown }[] } }).right.value).map((v) => v.value);

function val(r: Result): unknown {
  if (Either.isLeft(r)) throw new Error(`eval failed: ${r.left.message}`);
  return (r.right as { value: unknown }).value;
}
function leftOf(r: Result): EvalError {
  if (Either.isRight(r)) throw new Error(`expected an error, got ${JSON.stringify(r.right.value)}`);
  return r.left;
}

// ── the cells ─────────────────────────────────────────────────────────────

/** One form of the setup, with the label the title is rendered from. */
type Piece = { label: string; form: string };
const piece = (label: string, form: string): Piece => ({ label, form });
const notes = (text: string): Piece => piece(`note "${text}"`, `(zz-note "${text}")`);
/** A piece that records TEXT, then is FORM. */
const notesThen = (text: string, p: Piece): Piece => piece(`note "${text}", ${p.label}`, `(progn (zz-note "${text}") ${p.form})`);
const answers = (name: "BODY" | "CLEANUP1" | "CLEANUP2" | "QUIT"): Piece =>
  ({ BODY: piece("error BODY", "(zz-body-error)"), CLEANUP1: piece("error CLEANUP1", "(zz-cleanup1-error)"), CLEANUP2: piece("error CLEANUP2", "(zz-cleanup2-error)"), QUIT: piece("error QUIT", "(zz-quit)") })[name];
const returns = (value: number): Piece => piece(`value ${value}`, String(value));
/** A body that records NOTE, then throws a return-from of VALUE out of the function around the form. */
const throwsFrom = (value: number): Piece => piece(`return-from zz-f ${value}`, `(return-from zz-f ${value})`);

/** The expected answer: the label the title is rendered from, and the assertion. */
type Answer = { label: string; check: (r: Result) => void };
const value = (n: number): Answer => ({ label: `value ${n}`, check: (r) => expect(val(r)).toBe(n) });
const identity = (name: string, object: EvalError): Answer => ({
  label: `error identity ${name}`,
  check: (r) => {
    const e = leftOf(r) as EvalError & { snapshot?: { message?: string } };
    expect(e).toMatchObject(object);
    expect(e.snapshot?.message).toBe(object.message);
  },
});
const messageIs = (message: string): Answer => ({ label: `error message "${message}"`, check: (r) => expect(leftOf(r).message).toBe(message) });
const messageMatches = (pattern: RegExp): Answer => ({ label: `error message matches "${pattern.source}"`, check: (r) => expect(leftOf(r).message).toMatch(pattern) });

type Entry = "execute" | "executeAsync";
const ENTRIES: readonly Entry[] = ["execute", "executeAsync"];

/**
 * One row: the form `(unwind-protect BODY CLEANUPS...)` inside the function `zz-f`,
 * called through ENTRY; the answer and the trace are asserted as the cells say.
 * The title is these cells, rendered.
 */
function row(entry: Entry, body: Piece, cleanups: readonly Piece[], answer: Answer, trace: readonly unknown[]): void {
  test(`${entry}; body=${body.label}; cleanups=[${cleanups.map((c) => c.label).join(",")}]; answer=${answer.label}; trace=${JSON.stringify(trace)}`, async () => {
    const i = interpreter();
    i.execute(`(defun zz-f () (unwind-protect ${body.form} ${cleanups.map((c) => c.form).join(" ")}))`);
    const r = entry === "execute" ? i.execute("(zz-f)") : await i.executeAsync("(zz-f)");
    answer.check(r);
    expect(order(i)).toEqual([...trace]);
  });
}

describe("unwind-protect — the matrix: three exits of the body by three exits of the decisive cleanup", () => {
  const bodies = { returns: returns(7), error: answers("BODY"), throws: throwsFrom(9) };
  // Each decisive cleanup records "cleanup" first, so the trace shows that it ran.
  const cleanups = {
    returns: notes("cleanup"),
    error: notesThen("cleanup", answers("CLEANUP1")),
    throws: notesThen("cleanup", throwsFrom(42)),
  };
  const cells: readonly (readonly [keyof typeof bodies, keyof typeof cleanups, Answer, readonly unknown[]])[] = [
    ["returns", "returns", value(7), ["before", "cleanup", "after"]],
    ["returns", "error", identity("CLEANUP1", CLEANUP1), ["before", "cleanup", "after"]],
    ["returns", "throws", value(42), ["before", "cleanup"]],
    ["error", "returns", identity("BODY", BODY), ["before", "cleanup", "after"]],
    ["error", "error", identity("BODY", BODY), ["before", "cleanup", "after"]],
    ["error", "throws", identity("BODY", BODY), ["before", "cleanup"]],
    ["throws", "returns", value(9), ["before", "cleanup", "after"]],
    ["throws", "error", value(9), ["before", "cleanup", "after"]],
    ["throws", "throws", value(9), ["before", "cleanup"]],
  ];
  for (const entry of ENTRIES) {
    for (const [body, cleanup, answer, trace] of cells) {
      row(entry, bodies[body], [notes("before"), cleanups[cleanup], notes("after")], answer, trace);
    }
  }
});

describe("unwind-protect — rows beyond the matrix", () => {
  for (const entry of ENTRIES) {
    // Two cleanups answer two different errors: the first one wins, by identity.
    row(entry, returns(7), [notes("first"), answers("CLEANUP1"), notes("second"), answers("CLEANUP2"), notes("after")], identity("CLEANUP1", CLEANUP1), ["first", "second", "after"]);
    // The body answers an error and two cleanups answer two others: the body's wins, and both cleanups ran.
    row(entry, answers("BODY"), [notes("first"), answers("CLEANUP1"), notes("second"), answers("CLEANUP2"), notes("after")], identity("BODY", BODY), ["first", "second", "after"]);
    // The first cleanup answers an error and a later one throws: the error is the answer; the throw stops what follows it.
    row(entry, returns(7), [notes("first"), answers("CLEANUP1"), notes("second"), throwsFrom(42), notes("after")], identity("CLEANUP1", CLEANUP1), ["first", "second"]);
    // The editor's quit signal as the body, a cleanup that throws: the quit signal is the answer, the same object.
    row(entry, answers("QUIT"), [notes("before"), notes("cleanup"), throwsFrom(42), notes("after")], identity("QUIT", QUIT), ["before", "cleanup"]);
  }
  for (const entry of ENTRIES.slice(0, 1)) {
    // A primitive that fails on the host: its error object is built at the function-call boundary — the message is what a row can assert.
    row(entry, piece("host throw", "(zz-throw)"), [notes("before"), notes("after")], messageIs("host failure"), ["before", "after"]);
  }
  for (const entry of ENTRIES) {
    row(entry, piece("host throw", "(zz-throw)"), [notes("before"), notes("cleanup"), throwsFrom(42), notes("after")], messageIs("host failure"), ["before", "cleanup"]);
  }
  // Nested: the inner body answers an error; each level's cleanup ran, innermost first.
  row("execute", piece("unwind-protect (error BODY) (note inner)", `(unwind-protect (zz-body-error) (zz-note "inner"))`), [notes("outer")], identity("BODY", BODY), ["inner", "outer"]);
  // A body alone.
  row("execute", returns(5), [], value(5), []);
  // A recursion 300 000 calls deep inside the body.
  row("execute", piece("count-down(300000)", "(zz-count-down 300000)"), [notes("done")], value(0), ["done"]);
});

describe("unwind-protect — what a row outside the runner can assert", () => {
  test("form=(unwind-protect); error.variant=SyntaxError; error.message starts \"unwind-protect requires a body\"", () => {
    const e = leftOf(interpreter().execute("(unwind-protect)"));
    expect(e.variant).toBe("SyntaxError");
    expect(e.message.startsWith("unwind-protect requires a body")).toBe(true);
  });

  test("top level; form=(unwind-protect (return-from zz-nowhere 1) (zz-note \"cleanup\")); answer=error message matches \"has no enclosing function\"; trace=[\"cleanup\"]", () => {
    // No function around the form: a return-from has nothing to return from.
    const i = interpreter();
    expect(leftOf(i.execute('(unwind-protect (return-from zz-nowhere 1) (zz-note "cleanup"))')).message).toMatch(/has no enclosing function/);
    expect(order(i)).toEqual(["cleanup"]);
  });

  test("functionp(\"unwind-protect\")=false; variable unwind-protect=37; recorded by the body and the cleanup=[37,37]; the binding after the form=37", () => {
    const i = interpreter();
    expect(val(i.execute('(functionp "unwind-protect")'))).toBe(false);
    const after = i.execute(`(let ((unwind-protect 37)) (progn (unwind-protect (zz-note unwind-protect) (zz-note unwind-protect) nil) unwind-protect))`);
    expect(order(i)).toEqual([37, 37]);
    expect(val(after)).toBe(37);
  });

  test("body=(zz-body-error); answer identity=BODY; message=\"the body failed\"; variant=RuntimeError; details.which=body; diagnostic.code=E-body", () => {
    const e = leftOf(interpreter().execute("(unwind-protect (zz-body-error) nil)")) as EvalError & { snapshot?: { message?: string } };
    expect(e).toMatchObject(BODY);
    expect(e.snapshot?.message).toBe("the body failed");
    expect(e.message).toBe("the body failed");
    expect(e.variant).toBe("RuntimeError");
    expect(e.details).toEqual({ which: "body" });
    expect(e.diagnostic?.code).toBe("E-body");
  });

  test("condition-case over (zz-body-error): what the handler binds=\"the body failed\"; stringp of it=\"a string\"", () => {
    const i = interpreter();
    expect(val(i.execute("(condition-case e (zz-body-error) (error (m) m))"))).toBe("the body failed");
    expect(val(i.execute('(condition-case e (zz-body-error) (error (m) (if (stringp m) "a string" "something else")))'))).toBe("a string");
  });
});
