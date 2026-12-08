/**
 * @file types.ts
 * @description T-Lisp type definitions and data structures
 */

import { Either } from "../utils/task-either.ts";
import { ParseError } from "./parser.ts";
import { TokenizeError } from "./tokenizer.ts";
import type { AppError, EvalError } from "../error/types.ts";
export type { AppError, EvalError };

/**
 * T-Lisp value types
 */
export type TLispValueType =
  | "nil"
  | "boolean"
  | "number"
  | "string"
  | "symbol"
  | "list"
  | "function"
  | "macro"
  | "hashmap"
  | "promise";

/**
 * T-Lisp value interface
 */
export interface TLispValue {
  type: TLispValueType;
  value: unknown;
}

/**
 * T-Lisp nil value
 */
export interface TLispNil extends TLispValue {
  type: "nil";
  value: null;
}

/**
 * T-Lisp boolean value
 */
export interface TLispBoolean extends TLispValue {
  type: "boolean";
  value: boolean;
}

/**
 * T-Lisp number value
 */
export interface TLispNumber extends TLispValue {
  type: "number";
  value: number;
}

/**
 * T-Lisp string value
 */
export interface TLispString extends TLispValue {
  type: "string";
  value: string;
}

/**
 * T-Lisp symbol value
 */
export interface TLispSymbol extends TLispValue {
  type: "symbol";
  value: string;
}

/**
 * T-Lisp list value
 */
export interface TLispList extends TLispValue {
  type: "list";
  value: TLispValue[];
}

/**
 * T-Lisp function type
 */
export interface EvalContext {
  asyncMode: boolean;
  sourceName?: string;
  /**
   * The debug state of the evaluation the context belongs to: its own stack,
   * its ID and its phase (RFC-043, Phase 1). It is created at the top of an
   * async evaluation and travels with the context.
   */
  debug?: import("./debug-state.ts").EvaluationRecord;
  /**
   * The revision of the source the context evaluates (RFC-043, Phase 1). A
   * function that is defined gives its definition location this revision.
   */
  source?: import("./source-identity.ts").SourceRevision;
  /**
   * Where the evaluation was started from, and the frame that owns it
   * (RFC-043, Phase 1, item 9).
   */
  scope?: import("./evaluation-scope.ts").EvaluationScope;
}

export type TLispFunctionImpl = (args: TLispValue[], context?: EvalContext) => Either<AppError, TLispValue>;
export type TLispFunctionImplAsync = (args: TLispValue[], context: EvalContext) => Promise<Either<AppError, TLispValue> | TLispValue>;

/**
 * T-Lisp function value
 */
export interface TLispFunction extends TLispValue {
  type: "function";
  value: TLispFunctionImpl;
  asyncValue?: TLispFunctionImplAsync;
  /**
   * Raw body evaluator for user-defined (lambda) functions, used ONLY by the
   * evaluator's function-call internal path to drive tail-call optimization
   * (#129/BUG fix). Returns the body's unevaluated-by-trampoline result — a
   * value OR a `TailCall` thunk — so the caller's trampoline can loop flat
   * without growing the JS stack. Higher-order builtins (mapcar / funcall /
   * apply via stdlib `call`) keep using `value` (which trampolines internally
   * to a concrete value). Absent on builtin primitives.
   */
  bodyEval?: (args: TLispValue[]) => Either<EvalError, TLispValue | TailCall>;
  name?: string;
  docstring?: string;
  parameters?: string[];
  source?: string;
  /**
   * Where the function was defined: the 0-based line and column of its
   * `lambda`, and the revision of the source it was defined in (RFC-043,
   * Phase 1). A TypeScript function (a builtin) has none.
   */
  definitionLocation?: TLispDefinitionLocation;
  /**
   * True when the defun declared `(interactive)` (Emacs parity, SPEC-115). An
   * interactive function is an M-x command candidate. Absent on built-in
   * primitives (those are surfaced as commands via key bindings instead).
   */
  interactive?: boolean;
}

/**
 * Where a definition (a function or a macro) was written: the 0-based line
 * and column of a form of it, and the revision of the source it was defined
 * in (RFC-043, Phase 1). A TypeScript function (a builtin) has none.
 */
export interface TLispDefinitionLocation {
  line: number;
  column: number;
  source?: import("./source-identity.ts").SourceRevision;
}

/**
 * T-Lisp macro implementation function
 */
export type TLispMacroImpl = (args: TLispValue[]) => Either<EvalError, TLispValue>;

/**
 * T-Lisp macro value
 */
export interface TLispMacro extends TLispValue {
  type: "macro";
  value: TLispMacroImpl;
  name?: string;
  /**
   * The three fields a function value has (RFC-052, 6.5), kept by `defmacro`:
   * the docstring of the macro, its parameters as written (`&rest`
   * included), and where its name was written.
   */
  docstring?: string;
  parameters?: string[];
  definitionLocation?: TLispDefinitionLocation;
}

/**
 * T-Lisp hash-map value
 */
export interface TLispHashmap extends TLispValue {
  type: "hashmap";
  value: Map<string, TLispValue>;
}

/**
 * T-Lisp promise value
 */
export interface TLispPromise extends TLispValue {
  type: "promise";
  value: Promise<TLispValue>;
  resolved: boolean;
  result?: TLispValue;
  error?: AppError;
}

/**
 * Module import metadata within a scope
 */
export interface ModuleImport {
  moduleName: string;
  alias: string;
  importedSymbols?: Set<string>;
}

/**
 * T-Lisp environment for variable bindings
 */
export interface TLispEnvironment {
  /** Parent environment for lexical scoping */
  parent?: TLispEnvironment;

  /** Variable bindings */
  bindings: Map<string, TLispValue>;

  /** Module import table for this scope */
  moduleImports?: Map<string, ModuleImport>;

  /** The docstring of each variable a `defvar` with one defined in THIS environment (name → text),
   *  kept beside its value (RFC-052, 6.3). Absent until the first such definition. */
  variableDocstrings?: Map<string, string>;

  /** Look up a variable */
  lookup(name: string): TLispValue | undefined;

  /** Define a variable */
  define(name: string, value: TLispValue): void;

  /** Set a variable (must already exist) */
  set(name: string, value: TLispValue): void;

  /** Create a child environment with this as parent */
  createChild(): TLispEnvironment;
}

/**
 * Tail-call thunk — a deferred function application produced when a call sits in
 * tail position. The evaluator's trampoline (`runTrampoline`) drives a chain of
 * these to a concrete value without growing the JS stack (#129). Lives here so
 * `TLispFunction.bodyEval` can reference it without a cycle back to evaluator.ts.
 */
export interface TailCall {
  type: "tail-call";
  funcExpr: TLispValue;
  argExprs: TLispValue[];
  env: TLispEnvironment;
  /**
   * The evaluation whose top frame is the frame of the function that made
   * this tail call. The frame stays on the debug stack until the trampoline
   * enters the callee, then the tail call replaces it (RFC-043, Phase 1).
   */
  frameOwner?: import("./debug-state.ts").EvaluationRecord;
}

/**
 * T-Lisp interpreter interface
 */
export interface TLispInterpreter {
  /** Global environment */
  globalEnv: TLispEnvironment;

  /** Parse T-Lisp source code */
  parse(source: string): TLispValue;

  /** Evaluate T-Lisp expression */
  eval(expr: TLispValue, env?: TLispEnvironment): Either<AppError, TLispValue>;

  /** Evaluate T-Lisp expression asynchronously */
  evalAsync?(expr: TLispValue, env?: TLispEnvironment): Promise<Either<AppError, TLispValue>>;

  /** Execute T-Lisp source code */
  execute(source: string, env?: TLispEnvironment, origin?: string | import("./source-identity.ts").SourceRevision, scope?: import("./evaluation-scope.ts").EvaluationScope): Either<AppError, TLispValue>;

  /** Execute T-Lisp source code asynchronously */
  executeAsync?(source: string, env?: TLispEnvironment, origin?: string | import("./source-identity.ts").SourceRevision, scope?: import("./evaluation-scope.ts").EvaluationScope): Promise<Either<AppError, TLispValue>>;

  /** Drop all cached parses (#234). Hook for memory-pressure wiring (#243). */
  clearParseCache?(): void;

  /** Number of cached parses (observability only, #234). */
  parseCacheSize?(): number;

  /** Define a built-in function */
  defineBuiltin(name: string, fn: TLispFunctionImpl): void;

  /** Define a built-in function with an async implementation */
  defineAsyncBuiltin?(name: string, fn: TLispFunctionImpl, asyncFn: TLispFunctionImplAsync): void;

  /**
   * The debug state of the interpreter: the stacks, the trace and the last
   * error (RFC-043, Phase 1). Absent on a stand-in interpreter.
   */
  getDebugState?(): import("./debug-state.ts").DebugState;

  /** Get test definition by name */
  getTestDefinition?(name: string): { body: TLispValue[], name: string, params: TLispValue, isAsync?: boolean } | undefined;

  /** Get all registered test names */
  getAllTestNames?(): string[];

  /** Get all registered suite names */
  getAllSuiteNames?(): string[];

  /** Get suite definition by name */
  getSuiteDefinition?(name: string): { body: TLispValue[], name: string, params: TLispValue, setup?: TLispValue[], teardown?: TLispValue[], tests: string[] } | undefined;

  /**
   * The per-instance coverage state (CHORE-44 Change 4 AC4.8). Optional
   * because not every interpreter implementation owns coverage state.
   * Bridge builtins (trt `coverage-*` / `trt-coverage-*`) thread through
   * this so two interpreters don't share coverage.
   */
  readonly coverage?: import("./coverage-state.ts").CoverageState;
}

/**
 * T-Lisp parser interface
 */
export interface TLispParser {
  /** Parse source code into T-Lisp values */
  parse(source: string): Either<ParseError, TLispValue>;

  /** Tokenize source code */
  tokenize(source: string): Either<TokenizeError, string[]>;
}
