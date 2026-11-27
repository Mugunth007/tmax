import { describe, test, expect, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import { createStandaloneInterpreter } from "../../src/tlisp/profiles/standalone.ts";
import type { FailureSnapshot } from "../../src/tlisp/debug-snapshot.ts";
import type { EvalError } from "../../src/error/types.ts";
import type { TLispFunction } from "../../src/tlisp/types.ts";

/**
 * RFC-043, Phase 1, items 6 and 8: each location has its own source identity
 * and its revision, and a failure of the reader is a `read` error with a
 * position. The checks are those of RFC-043 section 6.4 (14 to 16 and 49
 * for the revision, and the four places of item 8 for the reader).
 */

type Left = { left: EvalError };

/** The error of a failed evaluation. */
const errorOf = (result: unknown): EvalError => (result as Left).left;

/** The snapshot of a failed evaluation. */
const snapshotOf = (result: unknown): FailureSnapshot | undefined => errorOf(result).snapshot;

/** A position as `line:column` (0-based). */
const at = (position: { line: number; column: number } | null | undefined): string =>
  `${position?.line}:${position?.column}`;

/** The value of a global name. */
const globalFunction = (interpreter: TLispInterpreterImpl, name: string): TLispFunction =>
  interpreter.globalEnv.lookup(name) as TLispFunction;

const temporaryDirectories: string[] = [];
/** A new directory under the temporary folder of the user. Removed after the tests. */
const temporaryDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
};

afterAll(() => {
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
});

describe("RFC-043 phase 1: the source identity of each location", () => {
  const moduleSource = (call: string) => `
(defmodule dbg/items
  (export first-item)

  (defun first-item (items)
    (+ 0 (${call} items))))
`;

  /** An interpreter whose user root holds the module `dbg/items`. */
  const withModule = (call: string) => {
    const root = temporaryDirectory("tmax-dbg-source-");
    mkdirSync(join(root, "dbg"));
    writeFileSync(join(root, "dbg", "items.tlisp"), moduleSource(call));
    return { root, interpreter: createStandaloneInterpreter({ cwd: root, tlispPath: root }) };
  };

  test("a function of a module from a user root has the module, the origin and the text that was loaded", () => {
    const { root, interpreter } = withModule("car");
    expect(interpreter.execute("(require-module dbg/items)")._tag).toBe("Right");

    const snapshot = snapshotOf(interpreter.execute("(funcall 'dbg/items/first-item 5)"))!;
    const frame = snapshot.frames.find((candidate) => candidate.name.endsWith("first-item"))!;
    const definition = frame.definition!;
    expect(definition.source?.identity).toEqual({
      module: "dbg/items",
      origin: "user",
      location: join(root, "dbg", "items.tlisp"),
    });
    // The definition location is the line of the name in `defun`.
    expect(definition.source?.text).toBe(moduleSource("car"));
    expect(at(definition)).toBe("4:9");
    // The failure is the call of `car` inside the module.
    expect(snapshot.failure?.source).toBe(definition.source);
    expect(at(snapshot.failure)).toBe("5:10");
  });

  test("the file changes on disk after the load: the revision still holds the text that was loaded", () => {
    // Check 49, first half. The module is not loaded again.
    const { root, interpreter } = withModule("car");
    interpreter.execute("(require-module dbg/items)");
    writeFileSync(join(root, "dbg", "items.tlisp"), "this is not the module any more");

    const snapshot = snapshotOf(interpreter.execute("(funcall 'dbg/items/first-item 5)"))!;
    const frame = snapshot.frames.find((candidate) => candidate.name.endsWith("first-item"))!;
    expect(frame.definition?.source?.text).toBe(moduleSource("car"));
  });

  test("the file is deleted after the load: the revision still holds the text that was loaded", () => {
    // Check 16: the revision is available because it was retained at the load.
    const { root, interpreter } = withModule("car");
    interpreter.execute("(require-module dbg/items)");
    rmSync(join(root, "dbg", "items.tlisp"));

    const snapshot = snapshotOf(interpreter.execute("(funcall 'dbg/items/first-item 5)"))!;
    const frame = snapshot.frames.find((candidate) => candidate.name.endsWith("first-item"))!;
    expect(frame.definition?.source?.text).toBe(moduleSource("car"));
  });

  test("a module from the embedded text has the origin embedded and its own text", () => {
    const interpreter = createStandaloneInterpreter();
    interpreter.execute("(require-module std/strings :as s)");

    const record = interpreter.moduleRegistry.listModules().find((candidate) => candidate.name === "std/strings")!;
    expect(record.revision?.identity).toEqual({
      module: "std/strings",
      origin: "embedded",
      location: "<embedded:std/strings>",
    });
    expect(record.revision?.text).toContain("defmodule");
  });

  test("a function defined through an evaluated string keeps that string as its revision", () => {
    const interpreter = new TLispInterpreterImpl();
    const source = "(defun from-string (x) (+ 0 (car x)))";
    interpreter.execute(source, undefined, "scratch");

    const definition = globalFunction(interpreter, "from-string").definitionLocation!;
    expect(definition.source?.identity).toEqual({ module: "scratch", origin: "string", location: "scratch" });
    expect(definition.source?.text).toBe(source);
    expect(at(definition)).toBe("0:7");
  });

  test("a string without a name is its own revision", () => {
    const interpreter = new TLispInterpreterImpl();
    const source = "(defun unnamed-source (x) (+ 0 (car x)))";
    interpreter.execute(source);

    const definition = globalFunction(interpreter, "unnamed-source").definitionLocation!;
    expect(definition.source?.identity.origin).toBe("string");
    expect(definition.source?.text).toBe(source);
  });

  test("a second revision of the same source does not change the revision of a function of the first", () => {
    // Check 49, second half: a value that was made by the first revision
    // keeps that revision.
    const interpreter = new TLispInterpreterImpl();
    const first = "(defun twice-loaded (x) (+ 0 (car x)))";
    const second = "(defun twice-loaded (x) (+ 0 (cdr x))) ;; edited";
    interpreter.execute(first, undefined, "twice.tlisp");
    const oldFunction = globalFunction(interpreter, "twice-loaded");

    interpreter.execute(second, undefined, "twice.tlisp");
    const newFunction = globalFunction(interpreter, "twice-loaded");

    expect(oldFunction.definitionLocation?.source?.text).toBe(first);
    expect(newFunction.definitionLocation?.source?.text).toBe(second);
    expect(oldFunction.definitionLocation?.source).not.toBe(newFunction.definitionLocation?.source);
  });

  test("a revision cannot be changed after it was made", () => {
    // The revision is plain data that a report shares: nobody can change
    // the text it refers to.
    const interpreter = new TLispInterpreterImpl();
    interpreter.execute("(defun holder (x) (+ 0 (car x))) (holder 1)");
    const revision = globalFunction(interpreter, "holder").definitionLocation!.source!;
    expect(Object.isFrozen(revision)).toBe(true);
    expect(Object.isFrozen(revision.identity)).toBe(true);
  });
});

describe("RFC-043 phase 1: a failure of the reader", () => {
  /** The error of a source that cannot be read. */
  const readError = (source: string, name?: string): EvalError => {
    const interpreter = new TLispInterpreterImpl();
    return errorOf(interpreter.execute(source, undefined, name));
  };

  /** The start and the end of the primary position, as `line:column`. */
  const primaryRange = (error: EvalError): [string, string] => {
    const span = error.diagnostic?.primarySpan;
    return [at(span?.start), at(span?.end)];
  };

  test("an unexpected closing delimiter has the position of that token", () => {
    // Item 8 (b). The message used to say line 1 for every case.
    const error = readError("(+ 1 2)\n)");
    expect(error.message).toBe("Unexpected closing parenthesis at line 2");
    expect(primaryRange(error)).toEqual(["1:0", "1:1"]);
    expect(error.variant).toBe("SyntaxError");
    expect(error.diagnostic?.code).toBe("TL0001");
  });

  test("an unexpected closing delimiter after a complete form has its own position", () => {
    const error = readError("(+ 1 2))");
    expect(primaryRange(error)).toEqual(["0:7", "0:8"]);
  });

  test("a list that is not closed has the opening delimiter as its position and the end of the input as a second position", () => {
    // Item 8 (c).
    const error = readError("(+ 1 2");
    expect(error.message).toBe("Expected ')' to close list");
    expect(primaryRange(error)).toEqual(["0:0", "0:1"]);
    const end = error.diagnostic?.related?.[0];
    expect(end?.message).toBe("end of the input");
    expect([at(end?.span.start), at(end?.span.end)]).toEqual(["0:6", "0:6"]);
  });

  test("a list that is not closed deep inside the source has the position of its own opening delimiter", () => {
    const error = readError("(a (b (c 1)\n");
    expect(primaryRange(error)).toEqual(["0:3", "0:4"]);
  });

  test("an unexpected end of the input has a zero-width position at the end of the input", () => {
    // Item 8 (d).
    const quote = readError("(+ 1 2)\n'");
    expect(quote.message).toBe("Unexpected end of input");
    expect(primaryRange(quote)).toEqual(["1:1", "1:1"]);
  });

  test("an unterminated string has the span of its token", () => {
    // The message counts columns from 1, the position from 0.
    const error = readError('(setq s "abc)');
    expect(error.message).toBe("Unterminated string literal starting at line 1, column 9");
    expect(error.diagnostic?.code).toBe("TL0002");
    expect(primaryRange(error)).toEqual(["0:8", "0:13"]);
  });

  test("an unexpected character has the span of its token", () => {
    const error = readError("(setq s @ 1)");
    expect(error.message).toBe("Unexpected character '@' at line 1, column 9");
    expect(error.diagnostic?.code).toBe("TL0002");
    expect(primaryRange(error)).toEqual(["0:8", "0:9"]);
  });

  test("every read error has the phase read and the source of its position", () => {
    for (const source of ["(+ 1 2))", "(+ 1 2", "'", '(setq s "abc)', "(setq s @ 1)"]) {
      const error = readError(source, "broken.tlisp");
      expect(error.snapshot?.phase).toBe("read");
      expect(error.snapshot?.frames).toEqual([]);
      expect(error.snapshot?.failure?.source?.identity.module).toBe("broken.tlisp");
      expect(error.diagnostic?.source).toEqual({ kind: "string", name: "broken.tlisp" });
      expect(error.diagnostic?.primarySpan?.source).toBe(error.snapshot?.failure?.source);
    }
  });

  test("a read error inside a module names the module and its origin", () => {
    const root = temporaryDirectory("tmax-dbg-read-");
    mkdirSync(join(root, "dbg"));
    writeFileSync(join(root, "dbg", "broken.tlisp"), "(defmodule dbg/broken\n  (export entry)\n  (defun entry () 1");
    const interpreter = createStandaloneInterpreter({ cwd: root, tlispPath: root });

    const error = errorOf(interpreter.execute("(require-module dbg/broken)"));
    expect(error.snapshot?.phase).toBe("read");
    expect(error.diagnostic?.source).toEqual({ kind: "user", name: "dbg/broken", uri: join(root, "dbg", "broken.tlisp") });
    expect(error.snapshot?.failure?.source?.identity).toEqual({
      module: "dbg/broken",
      origin: "user",
      location: join(root, "dbg", "broken.tlisp"),
    });
  });

  test("the async path gives the same read error", async () => {
    const interpreter = new TLispInterpreterImpl();
    const error = errorOf(await interpreter.executeAsync!("(+ 1 2", undefined, "async.tlisp"));
    expect(error.message).toBe("Expected ')' to close list");
    expect(primaryRange(error)).toEqual(["0:0", "0:1"]);
    expect(error.snapshot?.phase).toBe("read");
    expect(error.snapshot?.failure?.source?.identity.module).toBe("async.tlisp");
  });

  test("the latest diagnostic is the read error", () => {
    const interpreter = new TLispInterpreterImpl();
    interpreter.execute("(+ 1 2");
    const diagnostic = interpreter.getDebugState().getLastDiagnostic();
    expect(diagnostic?.code).toBe("TL0001");
    expect(at(diagnostic?.primarySpan?.start)).toBe("0:0");
  });
});
