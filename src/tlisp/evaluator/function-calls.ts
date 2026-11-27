/**
 * @file function-calls.ts
 * @description CHORE-44 Change 4 AC4.7 — shared function-call MACHINERY
 * extracted from the function-call path in `evaluator.ts`.
 *
 * What lives here: pure-ish helpers that the sync (`evalFunctionCall`) and
 * async (`evalFunctionCallAsync`) call paths share — macro-expansion
 * detection, coverage marking, and tracing enter/exit hooks.
 *
 * What does NOT live here: the tail-call trampoline. The TCO drive
 * (`TailCall`/`isTailCall`/`createTailCall`, the trampoline loop in
 * `eval`/`evalAsync`, the `inTailPosition` plumbing, and the actual
 * tail-call emission `return Either.right(createTailCall(...))`) stays in
 * `evaluator.ts`. Moving it would risk AC4.4 (100,000-step tail recursion)
 * for no semantic benefit — the trampoline is genuinely evaluator-owned.
 *
 * Each helper is a free function taking a narrow interface or value; the
 * evaluator passes its state explicitly. Behavior is preserved (the bodies
 * are MOVED out of `evalFunctionCall`, not rewritten).
 */

import type { TLispValue, TLispEnvironment, TLispFunction, TLispList } from "../types.ts";
import type { EvalError } from "../../error/types.ts";
import { Either } from "../../utils/task-either.ts";
import { isMacro } from "../values.ts";
import type { DebugState, EvaluationRecord } from "../debug-state.ts";
import type { SnapshotLocation } from "../debug-snapshot.ts";
import type { SourceSpan } from "../source.ts";
import { getSourceSpan } from "../source-metadata.ts";

/**
 * Narrow coverage surface. The evaluator's per-instance `CoverageState`
 * (AC4.8) implements this; both call paths consult it through this
 * interface so the coverage mark is owned per-evaluator, not module-globally.
 */
export interface FunctionCallCoverage {
  isEnabled(): boolean;
  markFunctionCovered(name: string): void;
}

/** Result of {@link tryMacroExpansion}. */
export type MacroExpansionResult =
  | { kind: "macro"; expanded: TLispValue }
  | { kind: "regular-call" }
  | { kind: "error"; error: EvalError };

/**
 * Look up `funcExpr` in `env`; if it is bound to a macro, expand it with the
 * (unevaluated) `argExprs`. Returns:
 * - `{ kind: "macro", expanded }` if `funcExpr` is a macro symbol — the
 *   caller re-evaluates `expanded` (sync: `evalInternal`; async:
 *   `evalInternalAsync`).
 * - `{ kind: "regular-call" }` if it is not a macro — the caller proceeds
 *   with normal function-call evaluation / tail-call emission.
 * - `{ kind: "error", error }` if the macro expansion itself failed.
 *
 * Body MOVED from the inline check at the top of `evalFunctionCall` and
 * `evalFunctionCallAsync` (which were byte-identical). Centralizing it here
 * removes the duplication and guarantees the sync and async paths perform
 * the SAME macro detection.
 *
 * RFC-043, Phase 1: `runMacro`, when given, wraps the body of the macro and
 * nothing else. The caller uses it to run that body in the phase `macro` of
 * the evaluation, so an error made there is recorded as a macro error. A
 * call of an ordinary function does not pay for it.
 * @param env - The environment of the call expression
 * @param funcExpr - The expression that names the function
 * @param argExprs - The argument expressions, not evaluated
 * @param runMacro - Runs the body of the macro (defaults to running it as it is)
 * @returns The kind of the call and, for a macro, its expansion or its error
 */
export function tryMacroExpansion(
  env: TLispEnvironment,
  funcExpr: TLispValue,
  argExprs: TLispValue[],
  runMacro: (expand: () => Either<EvalError, TLispValue>) => Either<EvalError, TLispValue> = (expand) => expand(),
): MacroExpansionResult {
  if (funcExpr.type !== "symbol") {
    return { kind: "regular-call" };
  }
  const symbolName = funcExpr.value as string;
  const value = env.lookup(symbolName);
  if (!value || !isMacro(value)) {
    return { kind: "regular-call" };
  }
  const macroImpl = value.value as (args: TLispValue[]) => Either<EvalError, TLispValue>;
  const expandedResult = runMacro(() => macroImpl(argExprs));
  if (Either.isLeft(expandedResult)) {
    return { kind: "error", error: expandedResult.left };
  }
  return { kind: "macro", expanded: expandedResult.right };
}

/**
 * Mark the called function as covered for coverage tracking (US-0.6.6).
 * Body MOVED from the inline `if (isCoverageEnabled() && funcExpr.type === "symbol")`
 * blocks in both call paths. No-op when coverage is disabled or the callee
 * is anonymous.
 */
export function markFunctionCoverage(
  coverage: FunctionCallCoverage | null,
  funcExpr: TLispValue,
): void {
  if (!coverage || !coverage.isEnabled()) return;
  if (funcExpr.type !== "symbol") return;
  coverage.markFunctionCovered(funcExpr.value as string);
}

/** Trace-entry side effect descriptor (applied by {@link traceEnter}). */
export interface TraceEnterResult {
  wasTraced: boolean;
  frameName: string;
  span: SourceSpan | undefined;
}

/** Whether a function value is a TypeScript function (a builtin). */
const isNativeFunction = (func: TLispValue | undefined): boolean =>
  (func as TLispFunction | undefined)?.type === "function"
  && (func as TLispFunction).bodyEval === undefined
  && (func as TLispFunction).asyncValue === undefined;

/**
 * Begin a function-call frame: record the enter trace (if the function is
 * being traced) and push the frame onto the debug stack. The caller MUST pair
 * this with a {@link traceExit} call, in a `finally`, so that a frame never
 * stays on the stack after a nonlocal exit. Body MOVED from the inline
 * bracket in both call paths.
 *
 * RFC-043, Phase 1: the frame keeps its arguments, whether the function is a
 * builtin, and where it was defined. The scope of the call is recorded on
 * the frame of the caller, so a caller that waits for the call keeps the
 * scope it runs in. This is the hot path of every call: the values are plain
 * parameters, and nothing is allocated but the frame.
 * @param debugState - The debug state of the evaluator
 * @param funcExpr - The expression that named the function
 * @param args - The arguments as they were evaluated
 * @param func - The function value that is called, when the call site knows it
 * @param callSiteEnv - The environment of the call expression
 * @param evaluation - The evaluation whose stack receives the frame (defaults to the current evaluation)
 * @returns What {@link traceExit} needs to end the frame
 */
export function traceEnter(
  debugState: DebugState,
  funcExpr: TLispValue,
  args: TLispValue[],
  func?: TLispValue,
  callSiteEnv?: TLispEnvironment,
  evaluation?: EvaluationRecord,
): TraceEnterResult {
  const frameName = funcExpr.type === "symbol" ? funcExpr.value as string : "<anonymous>";
  const span = getSourceSpan(funcExpr);
  // The caller runs its current expression in the scope of this call: record
  // it, so a caller that waits for the call keeps that scope.
  debugState.setCallerActiveEnv(callSiteEnv, evaluation);
  const wasTraced = debugState.isTraced(frameName);
  if (wasTraced) {
    debugState.recordTrace({
      depth: debugState.getStackDepth(evaluation),
      functionName: frameName,
      args,
      span,
      direction: "enter",
    });
  }
  debugState.pushFrame(
    frameName,
    span,
    args,
    isNativeFunction(func),
    (func as TLispFunction | undefined)?.definitionLocation ?? null,
    evaluation,
  );
  return { wasTraced, frameName, span };
}

/**
 * End a function-call frame: pop the debug stack and (if traced) record the
 * exit trace with the call result (tail calls record an `undefined` result
 * since the actual value is computed by the trampoline drive). The frame is
 * popped even when there is no result, which is the case of a nonlocal exit.
 * Body MOVED from the inline bracket in both call paths.
 *
 * RFC-043, Phase 1: the frame stays only when the called function made a
 * tail call (`keepFrame`). The trampoline removes it when the tail call
 * replaces it.
 * @param debugState - The debug state of the evaluator
 * @param enter - What {@link traceEnter} returned
 * @param callResult - The result of the call, or null when the call did not return
 * @param isTailCallResult - Whether the result is a deferred tail call
 * @param evaluation - The evaluation of the frame (defaults to the current evaluation)
 * @param keepFrame - True when the frame stays on the stack for a tail call
 */
export function traceExit(
  debugState: DebugState,
  enter: TraceEnterResult,
  callResult: Either<EvalError, TLispValue> | null,
  isTailCallResult: boolean,
  evaluation?: EvaluationRecord,
  keepFrame?: boolean,
): void {
  if (!keepFrame) debugState.popFrame(evaluation);
  if (callResult && enter.wasTraced && Either.isRight(callResult)) {
    debugState.recordTrace({
      depth: debugState.getStackDepth(evaluation),
      functionName: enter.frameName,
      args: [],
      result: isTailCallResult ? undefined : callResult.right,
      direction: "exit",
    });
  }
}
