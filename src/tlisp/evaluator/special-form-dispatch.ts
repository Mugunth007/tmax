/**
 * @file special-form-dispatch.ts
 * @description CHORE-44 Change 4 AC4.2 — ONE authoritative special-form
 * classification table consulted by BOTH the synchronous (`evalList`) and
 * asynchronous (`evalListAsync`) evaluator paths.
 *
 * Before this module existed, each path maintained its own independent
 * special-form switch table; the recognized-form list and the error metadata
 * for unknown/misused forms could (and did) drift. The async path now contains
 * only the genuinely-async EXECUTORS (`if`/`let`/`let*`/`async-let`/`cond`/
 * `progn`/`while`) and delegates every other recognized form to the
 * synchronous handler — so the recognized-form list is sourced from this
 * table alone.
 *
 * The classification itself is PURE: it maps a form name to a category +
 * optional arity/error metadata. It does NOT evaluate.
 *
 * `async-let` is classified here as async-only. Sync execution deliberately
 * routes it through ordinary function lookup so the historical "Undefined
 * symbol" failure is preserved, while async execution selects its executor.
 */

/**
 * Form categories drive the dispatch policy:
 * - `async-capable`: the form has a dedicated async executor AND a sync one
 *   (e.g. `if`, `let`, `cond`, `progn`, `while`). The async switch handles
 *   these itself; the sync switch always uses the sync executor.
 * - `sync-only`: the form has identical sync/async behavior, so the async
 *   path delegates to the synchronous handler (e.g. `quote`, `defun`,
 *   `provide`, `defmacro`).
 * - `async-only`: forms that exist ONLY in the async path (currently none —
 *   `async-let` is recognized inline in `evalListAsync` because of its
 *   special rejection semantics under sync `execute`).
 */
export type SpecialFormCategory = "async-capable" | "sync-only" | "async-only";

/** Executor identifiers keep source-level form names out of evaluator switches. */
export type SpecialFormExecutor =
  | "QUOTE" | "QUASIQUOTE" | "UNQUOTE" | "UNQUOTE_SPLICING"
  | "DEFMACRO" | "IF" | "LET" | "LAMBDA" | "DEFUN" | "COND"
  | "DEFVAR" | "DEFMODULE" | "REQUIRE_MODULE" | "CURRENT_MODULE"
  | "PROVIDE" | "FEATUREP" | "REQUIRE" | "SET" | "ASSERT_TYPE"
  | "ASSERT_ERROR" | "CONDITION_CASE" | "PROGN" | "WHILE"
  | "DOLIST" | "AND" | "OR" | "ASYNC_LET"
  | "WHEN" | "UNLESS" | "RETURN_FROM" | "UNWIND_PROTECT";

/** Shared error metadata for misuse of a special form (currently informational). */
export interface SpecialFormMeta {
  category: SpecialFormCategory;
  executor: SpecialFormExecutor;
  /** Minimum element count required for the form (form-symbol + args). */
  minArity?: number;
  /**
   * The signature of the form as the evaluator accepts it. The page of the
   * help shows it (RFC-052, 6.5: `describe-form-data`); some entries end with
   * a note after an em dash.
   */
  description?: string;
}

/**
 * The authoritative classification table. Keys are form names; values carry
 * the dispatch category + optional arity metadata. Both `evalList` and
 * `evalListAsync` consult this single record via {@link classifyForm}.
 */
export const SPECIAL_FORMS: Readonly<Record<string, SpecialFormMeta>> = {
  // Async-capable: each has a dedicated async executor.
  if: { category: "async-capable", executor: "IF", minArity: 3, description: "(if cond then [else])" },
  let: { category: "async-capable", executor: "LET", minArity: 3, description: "(let bindings body...)" },
  "let*": { category: "async-capable", executor: "LET", minArity: 3, description: "(let* bindings body...)" },
  cond: { category: "async-capable", executor: "COND", minArity: 2, description: "(cond (test expr)...)" },
  progn: { category: "async-capable", executor: "PROGN", minArity: 1, description: "(progn body...)" },
  while: { category: "async-capable", executor: "WHILE", minArity: 3, description: "(while test body...)" },
  "async-let": { category: "async-only", executor: "ASYNC_LET", minArity: 3, description: "(async-let bindings body...) — the asynchronous evaluator only" },

  // Sync-only: identical sync/async behavior — async path delegates to sync.
  quote: { category: "sync-only", executor: "QUOTE", minArity: 2, description: "(quote expr)" },
  quasiquote: { category: "sync-only", executor: "QUASIQUOTE", minArity: 2, description: "(quasiquote expr)" },
  unquote: { category: "sync-only", executor: "UNQUOTE", minArity: 2, description: "(unquote expr) — quasiquote-only" },
  "unquote-splicing": { category: "sync-only", executor: "UNQUOTE_SPLICING", minArity: 2, description: "(unquote-splicing expr) — quasiquote-only" },
  defmacro: { category: "sync-only", executor: "DEFMACRO", minArity: 3, description: "(defmacro name params [docstring] body)" },
  lambda: { category: "sync-only", executor: "LAMBDA", minArity: 3, description: "(lambda params [docstring] body...)" },
  defun: { category: "sync-only", executor: "DEFUN", minArity: 4, description: "(defun name params [docstring] [(interactive)] body...)" },
  defvar: { category: "sync-only", executor: "DEFVAR", minArity: 3, description: "(defvar name value [docstring])" },
  "set!": { category: "sync-only", executor: "SET", minArity: 3, description: "(set! name value)" },
  // setq is the standard Lisp/Emacs alias of set!: the name is an unevaluated
  // symbol, not a string. Registered here (not as a builtin) so the evaluator
  // does not pre-evaluate the name argument. See BUG-31.
  setq: { category: "sync-only", executor: "SET", minArity: 3, description: "(setq name value) — alias of set!; name is a symbol, not evaluated" },
  // when/unless are special forms (not builtins) so the body is NOT pre-evaluated
  // when the test is false — same class of bug as setq (BUG-31). BUG-32.
  when: { category: "sync-only", executor: "WHEN", minArity: 2, description: "(when test body...) — eval body if test is truthy" },
  unless: { category: "sync-only", executor: "UNLESS", minArity: 2, description: "(unless test body...) — eval body if test is nil/false" },
  // return-from exits the enclosing defun with a value (FunctionReturn exception
  // caught at the function-body boundary). BUG-32.
  "return-from": { category: "sync-only", executor: "RETURN_FROM", minArity: 2, description: "(return-from name [value]) — early exit from enclosing function" },
  "current-module": { category: "sync-only", executor: "CURRENT_MODULE", minArity: 1, description: "(current-module)" },
  provide: { category: "sync-only", executor: "PROVIDE", minArity: 2, description: "(provide \"feature\")" },
  featurep: { category: "sync-only", executor: "FEATUREP", minArity: 2, description: "(featurep \"feature\")" },
  require: { category: "sync-only", executor: "REQUIRE", minArity: 2, description: '(require "feature")' },
  defmodule: { category: "sync-only", executor: "DEFMODULE", minArity: 3, description: "(defmodule name [(export ...)] body...)" },
  "require-module": { category: "sync-only", executor: "REQUIRE_MODULE", minArity: 2, description: "(require-module name [:as alias | :import (symbols...)])" },
  "assert-type": { category: "sync-only", executor: "ASSERT_TYPE", minArity: 4, description: "(assert-type value type)" },
  "assert-error": { category: "sync-only", executor: "ASSERT_ERROR", minArity: 2, description: "(assert-error form)" },
  "condition-case": { category: "sync-only", executor: "CONDITION_CASE", minArity: 3, description: "(condition-case var body-form (condition (var) handler-body...)...)" },
  "unwind-protect": { category: "sync-only", executor: "UNWIND_PROTECT", minArity: 2, description: "(unwind-protect body cleanup...)" },
  dolist: { category: "sync-only", executor: "DOLIST", minArity: 2, description: "(dolist (var list) body...)" },
  and: { category: "sync-only", executor: "AND", minArity: 1, description: "(and expr...)" },
  or: { category: "sync-only", executor: "OR", minArity: 1, description: "(or expr...)" },
};

/**
 * Classify a form name. Returns the form's metadata, or `undefined` if the
 * name is not a recognized special form (i.e. it is a regular function call
 * or a user binding).
 */
export function classifyForm(name: string): SpecialFormMeta | undefined {
  return SPECIAL_FORMS[name];
}

/**
 * Whether the given name is a recognized special form. The recognized-form
 * list used by BOTH evaluator paths comes from this single helper (AC4.2).
 */
export function isSpecialForm(name: string): boolean {
  return name in SPECIAL_FORMS;
}

/**
 * Whether the form has a dedicated async executor (vs. delegating to the
 * sync handler). The async path uses this to decide whether to handle the
 * form itself or delegate via `evalList`.
 */
export function hasAsyncExecutor(name: string): boolean {
  const meta = SPECIAL_FORMS[name];
  return meta?.category === "async-capable";
}
