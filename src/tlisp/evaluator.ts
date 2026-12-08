/**
 * @file evaluator.ts
 * @description T-Lisp evaluator implementation with functional error handling
 */

import type { EvalContext, TLispValue, TLispEnvironment, TLispFunction, TLispList, TLispMacro, ModuleImport, TailCall } from "./types.ts";
import { TLispEnvironmentImpl } from "./environment.ts";
import type { ModuleRegistry, ModuleRecord } from "./module-registry.ts";
import {
  createNil,
  createBoolean,
  createNumber,
  createString,
  createSymbol,
  createList,
  createFunction,
  createMacro,
  isNil,
  isTruthy,
  isPromise,
  valuesEqual,
  valueToString
} from "./values.ts";
import { Either } from "../utils/task-either";
import {
  validateIf,
  validateLet,
  validateQuote,
  validateQuasiquote,
  validateCond,
  validateProgn,
  validateAnd,
  validateOr,
  validateWhile,
  validateDolist,
  validateDefun,
  validateLambda,
  validateProvide,
  validateFeaturep,
  validateRequire,
  validateDeftest,
} from "./evaluator/form-shapes.ts";
import { classifyForm } from "./evaluator/special-form-dispatch.ts";
import {
  evalProvideForm,
  evalFeaturepForm,
  evalRequireForm,
  evalCurrentModuleForm,
  evalDefmoduleForm,
  evalRequireModuleForm,
  type ModuleFormsContext,
} from "./evaluator/module-forms.ts";
import {
  evalDeftestForm,
  evalDeftestAsyncForm,
  evalDeftestSuiteForm,
  evalSuiteSetupForm,
  evalSuiteTeardownForm,
  evalSetupForm,
  evalTeardownForm,
  evalDeffixtureForm,
  evalUseFixturesForm,
  type TestFormsContext,
  type TestSuite,
  type TestDefinition,
} from "./evaluator/test-forms.ts";
import {
  tryMacroExpansion,
  markFunctionCoverage,
  traceEnter,
  traceExit,
  type FunctionCallCoverage,
  type TraceEnterResult,
} from "./evaluator/function-calls.ts";
import { CoverageState } from "./coverage-state.ts";
import { createValidationError, type EvalError } from "../error/types";
import { TLispParser } from "./parser.ts";
import { registerStdlibFunctions } from "./stdlib.ts";
// trt framework is loaded by the daemon/server bootstrap (src/tlisp/trt/bootstrap.ts), not here.
import { DebugState, type EvaluationRecord } from "./debug-state.ts";
import { createDiagnostic, type TLispDiagnostic } from "./diagnostics.ts";
import { getSourceSpan } from "./source-metadata.ts";
import type { SourceSpan } from "./source.ts";
import { awaitIfPromise, createEvalContext, withAsyncMode } from "./async.ts";


/**
 * Tail call result type — TailCall interface lives in ./types.ts (shared with
 * TLispFunction.bodyEval). Represents a function call that should be optimized.
 */

/**
 * Evaluation result - either a value or a tail call
 */
type EvalResult = TLispValue | TailCall;

/**
 * Nonlocal-exit signal for `return-from` (BUG-32). Thrown by `evalReturnFrom`
 * and caught at the function-body evaluation boundary (the sync lambda body
 * eval and the async lambda body eval), so `(return-from name value)` exits
 * the enclosing defun with `value`. The function-call error catches re-throw
 * it so it is never mis-converted to a RuntimeError; a top-level (no enclosing
 * function) `return-from` surfaces as a clean eval error via the interpreter's
 * execute() boundary.
 */
export class FunctionReturn extends Error {
  readonly blockName: string;
  readonly value: TLispValue;
  constructor(blockName: string, value: TLispValue) {
    super(`return-from ${blockName}`);
    this.name = "FunctionReturn";
    this.blockName = blockName;
    this.value = value;
  }
}

/**
 * Check if result is a tail call
 */
function isTailCall(result: EvalResult): result is TailCall {
  return typeof result === "object" && result !== null && "type" in result && result.type === "tail-call";
}

/**
 * Create a tail call result
 */
function createTailCall(funcExpr: TLispValue, argExprs: TLispValue[], env: TLispEnvironment): TailCall {
  return { type: "tail-call", funcExpr, argExprs, env };
}

interface LambdaParameter {
  name: string;
  optional: boolean;
  defaultExpr?: TLispValue;
  suppliedName?: string;
}

// Suite + test-definition shapes now live in `./evaluator/test-forms.ts`
// (CHORE-44 Change 4 AC4.7) and are re-exported via the import above.

/**
 * T-Lisp evaluator for executing T-Lisp expressions
 *
 * CHORE-44 Change 4 AC4.2: the recognized special-form list lives in
 * `./evaluator/special-form-dispatch.ts` (`classifyForm`/`isSpecialForm`).
 * Both `evalList` and `evalListAsync` consult that single table — neither
 * path maintains an independent full switch table for form recognition.
 *
 * CHORE-44 Change 4 AC4.7: the module-form and test-form IMPLEMENTATION
 * bodies live in `./evaluator/module-forms.ts` and `./evaluator/test-forms.ts`.
 * This class remains the public facade + trampoline owner; the dispatch
 * switch routes to one-line delegations.
 */
export class TLispEvaluator implements ModuleFormsContext, TestFormsContext {
  private _moduleRegistry: ModuleRegistry | null = null;
  private _builtinsEnv: TLispEnvironment | null = null;
  // CHORE-44 Change 4 AC4.3: per-instance test/suite registries (were module globals).
  private _testRegistry: Map<string, TestDefinition> = new Map();
  private _suiteRegistry: Map<string, TestSuite> = new Map();
  private _currentSuite: string | null = null;
  readonly debugState: DebugState = new DebugState();

  // TestFormsContext surface: expose the per-instance registries as getters
  // so the extracted test-form handlers reach them via the narrow interface
  // (AC4.3 — these are NOT module globals; each evaluator owns its own).
  get testRegistry(): Map<string, TestDefinition> { return this._testRegistry; }
  get suiteRegistry(): Map<string, TestSuite> { return this._suiteRegistry; }
  get currentSuite(): string | null { return this._currentSuite; }
  set currentSuite(value: string | null) { this._currentSuite = value; }

  // CHORE-44 Change 4 AC4.8: per-instance coverage state. Each evaluator owns
  // its own CoverageState (was module-global in test-coverage.ts — leaked
  // between evaluators). The function-call helpers consult this via the
  // FunctionCallCoverage interface.
  readonly coverage: CoverageState = new CoverageState();

  // CHORE-44 Change 4 AC4.7: ModuleFormsContext surface (the module-form
  // handlers in `./evaluator/module-forms.ts` reach the evaluator through
  // these getters). The backing fields stay private; the getters expose only
  // what the narrow interface requires.
  get moduleRegistry(): ModuleRegistry | null { return this._moduleRegistry; }
  get builtinsEnv(): TLispEnvironment | null { return this._builtinsEnv; }
  get moduleLoader(): ((name: string) => Either<EvalError, TLispValue> | null) | null {
    return this._moduleLoader;
  }
  /** ModuleFormsContext.evalForm — delegates to the public sync evaluator. */
  evalForm(expr: TLispValue, env: TLispEnvironment): Either<EvalError, TLispValue> {
    return this.eval(expr, env);
  }

  setModuleRegistry(registry: ModuleRegistry): void {
    this._moduleRegistry = registry;
  }

  setBuiltinsEnv(env: TLispEnvironment): void {
    this._builtinsEnv = env;
  }

  getDebugState(): DebugState {
    return this.debugState;
  }

  /**
   * Create a diagnostic-backed EvalError.
   * Captures current stack, sets last diagnostic, and attaches to the error.
   *
   * CHORE-44 Change 4 AC4.7: public so the extracted handler modules
   * (module-forms.ts, etc.) can construct equivalent errors via the
   * `ModuleFormsContext` (and sibling) interfaces. The rich signature
   * (primarySpan, source) covers every caller; the interface types only
   * require the subset each handler actually uses.
   */
  makeError(
    variant: EvalError['variant'],
    code: string,
    message: string,
    options?: {
      details?: Record<string, any>;
      expected?: string;
      actual?: string;
      help?: string;
      primarySpan?: import("./source.ts").SourceSpan;
      source?: { kind: string; name: string; uri?: string };
    }
  ): EvalError {
    const diagnostic = createDiagnostic({
      code,
      message,
      ...options?.expected ? { expected: options.expected } : {},
      ...options?.actual ? { actual: options.actual } : {},
      ...options?.help ? { help: options.help } : {},
      ...options?.primarySpan ? { primarySpan: options.primarySpan } : {},
      ...options?.source ? { source: options.source } : {},
      stack: this.debugState.getStack(),
    });
    this.debugState.setLastDiagnostic(diagnostic);
    return {
      type: 'EvalError',
      variant,
      message,
      details: options?.details,
      diagnostic,
    };
  }

  private suggestSimilarSymbols(name: string, env: TLispEnvironment): string | undefined {
    if (name.length < 2) return undefined;
    const candidates: string[] = [];
    let current: TLispEnvironment | undefined = env;
    const seen = new Set<string>();
    while (current) {
      for (const key of current.bindings.keys()) {
        if (!seen.has(key) && key.length >= 2 && !key.startsWith("*")) {
          seen.add(key);
          candidates.push(key);
        }
      }
      current = current.parent;
    }
    // Simple Levenshtein-like: find names with shared prefix or substring
    const lower = name.toLowerCase();
    const suggestions = candidates.filter(c => {
      const cl = c.toLowerCase();
      return cl.includes(lower) || lower.includes(cl) || this.editDistance(lower, cl) <= 2;
    }).slice(0, 3);
    if (suggestions.length === 0) return `check spelling or use (require-module ...) to import`;
    return `did you mean ${suggestions.map(s => `'${s}'`).join(', ')}?`;
  }

  private editDistance(a: string, b: string): number {
    if (Math.abs(a.length - b.length) > 3) return 999;
    const m = a.length, n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i]![0] = i;
    for (let j = 0; j <= n; j++) dp[0]![j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i]![j] = a[i - 1] === b[j - 1]
          ? dp[i - 1]![j - 1]!
          : 1 + Math.min(dp[i - 1]![j]!, dp[i]![j - 1]!, dp[i - 1]![j - 1]!);
      }
    }
    return dp[m]![n]!;
  }

  /**
   * The debug record of the evaluation an async context belongs to
   * (RFC-043, Phase 1). It is made when the context first needs it, and it
   * then travels with the context.
   * @param context - The evaluation context
   * @returns The record of the evaluation: its own stack, ID and phase
   */
  private evaluationOf(context: EvalContext): EvaluationRecord {
    if (!context.debug) {
      context.debug = this.debugState.beginEvaluation(context.source, context.scope);
    }
    return context.debug;
  }

  /**
   * Run a call inside its frame (RFC-043, Phase 1). A failure gets its
   * snapshot while the frame of the callee is still on the stack, so a
   * builtin that fails is the innermost frame. The frame leaves the stack in
   * a `finally`, so a nonlocal exit leaves no stale frame.
   * @param enter - What the matching `traceEnter` returned
   * @param func - The function that is called
   * @param args - The evaluated arguments
   * @param env - The environment of the call
   * @returns The result of the call, with its snapshot when it failed
   */
  private callInFrame(
    enter: TraceEnterResult,
    func: TLispValue,
    args: TLispValue[],
    env: TLispEnvironment,
  ): Either<EvalError, EvalResult> {
    let callResult: Either<EvalError, EvalResult> | undefined;
    try {
      callResult = this.evalFunctionCallInternal(func, args, env);
      return Either.isLeft(callResult) ? this.captureAtCall(callResult, undefined, enter.span) : callResult;
    } finally {
      this.exitCall(enter, callResult);
    }
  }

  /**
   * End a call frame on any exit, also when the call did not return
   * (RFC-043, Phase 1). When the called function made a tail call, its frame
   * stays on the stack: the tail call replaces it only when the callee is
   * entered, so an error in the function's own last expression, or in the
   * arguments of its tail call, still shows that function. The tail call
   * then carries the evaluation whose top frame it is, and the trampoline
   * ({@link runTrampoline}) removes the frame.
   * @param enter - What the matching `traceEnter` returned
   * @param callResult - The result of the call, or undefined when it threw
   * @param evaluation - The evaluation of the frame (defaults to the current evaluation)
   */
  private exitCall(enter: TraceEnterResult, callResult: Either<EvalError, EvalResult> | undefined, evaluation?: EvaluationRecord): void {
    const ended = callResult as Either<EvalError, TLispValue> | undefined;
    const makesTailCall = ended !== undefined && Either.isRight(ended) && isTailCall(ended.right);
    if (makesTailCall) {
      (ended.right as TailCall).frameOwner = evaluation ?? this.debugState.getCurrentEvaluation();
    }
    // The common case first: the call returned a value and nobody traces
    // the function. Then only the frame leaves the stack.
    if (!makesTailCall && !enter.wasTraced) {
      this.debugState.popFrame(evaluation);
      return;
    }
    traceExit(this.debugState, enter, ended ?? null, makesTailCall, evaluation, makesTailCall);
  }

  /**
   * The asynchronous form of {@link callInFrame}: the frame stays on the
   * stack of its evaluation while the call waits, also when other
   * evaluations run in between.
   * @param enter - What the matching `traceEnter` returned
   * @param run - The call
   * @param evaluation - The evaluation of the frame
   * @returns The result of the call, with its snapshot when it failed
   */
  private async callInFrameAsync(
    enter: TraceEnterResult,
    run: () => Promise<Either<EvalError, EvalResult>>,
    evaluation: EvaluationRecord | undefined,
  ): Promise<Either<EvalError, EvalResult>> {
    let callResult: Either<EvalError, EvalResult> | undefined;
    try {
      callResult = await run();
      return Either.isLeft(callResult) ? this.captureAtCall(callResult, evaluation, enter.span) : callResult;
    } finally {
      this.exitCall(enter, callResult, evaluation);
    }
  }

  /**
   * The sync form of {@link captureAtVisit}, for the places that call
   * {@link evalInternal} directly.
   * @param result - The result of the visit
   * @param expr - The expression that was visited
   * @param env - The environment it was evaluated in
   * @returns The same result, with its snapshot when it failed
   */
  private captureAtSyncVisit<R>(result: Either<EvalError, R>, expr: TLispValue, env: TLispEnvironment): Either<EvalError, R> {
    return Either.isLeft(result) ? this.captureAtExpression(result, expr, env) : result;
  }

  /**
   * Take the snapshot of a failure at the visit of an expression on the async
   * path (RFC-043, Phase 1), for the places that call
   * {@link evalInternalAsync} directly. An error that has a snapshot already
   * is left alone.
   * @param result - The result of the visit
   * @param expr - The expression that was visited
   * @param env - The environment it was evaluated in
   * @param context - The evaluation context
   * @returns The same result, with its snapshot when it failed
   */
  private captureAtVisit<R>(
    result: Either<EvalError, R>,
    expr: TLispValue,
    env: TLispEnvironment,
    context: EvalContext,
  ): Either<EvalError, R> {
    return Either.isLeft(result) ? this.captureAtExpression(result, expr, env, context.debug) : result;
  }

  /**
   * Attach the failure snapshot when an error first leaves an expression
   * (RFC-043, Phase 1). The scope of the failing expression is known here.
   * An error that has a snapshot already is left alone.
   * @param result - The failed evaluation
   * @param expr - The expression that was evaluated
   * @param env - The environment the expression was evaluated in
   * @param evaluation - The evaluation (defaults to the current evaluation)
   * @returns The same failure, with its snapshot
   */
  private captureAtExpression<R>(
    result: Either<EvalError, R>,
    expr: TLispValue,
    env: TLispEnvironment,
    evaluation?: EvaluationRecord,
  ): Either<EvalError, R> {
    const error = (result as { left: EvalError }).left;
    if (error.snapshot) return result;
    return Either.left(this.debugState.captureFailure(error, { evaluation, env, expr }));
  }

  /**
   * Attach the failure snapshot when an error leaves a call bracket
   * (RFC-043, Phase 1). The frame of the callee is still on the stack, so
   * a builtin that fails is the innermost frame. The position of the call
   * expression is the failure location: a builtin error has none of its own.
   * An error that has a snapshot already is left alone.
   * @param result - The failed call
   * @param evaluation - The evaluation (defaults to the current evaluation)
   * @param failureSpan - The position of the call expression
   * @returns The same failure, with its snapshot
   */
  private captureAtCall<R>(
    result: Either<EvalError, R>,
    evaluation?: EvaluationRecord,
    failureSpan?: SourceSpan,
  ): Either<EvalError, R> {
    const error = (result as { left: EvalError }).left;
    if (error.snapshot) return result;
    return Either.left(this.debugState.captureFailure(error, { evaluation, failureSpan }));
  }

  /**
   * Evaluate a T-Lisp expression with tail-call optimization
   * @param expr - Expression to evaluate
   * @param env - Environment for evaluation
   * @returns Either with error or evaluated result
   */
  eval(expr: TLispValue, env: TLispEnvironment): Either<EvalError, TLispValue> {
    const result = this.evalInternal(expr, env);

    if (Either.isLeft(result)) {
      return this.captureAtExpression(result, expr, env);
    }

    return this.runTrampoline(result.right);
  }

  /**
   * Tail-call trampoline (#129 fix). Drives a chain of deferred `TailCall`
   * thunks to a concrete value WITHOUT growing the JS stack. Shared by `eval`,
   * the non-tail call site in `evalFunctionCall`, and `lambdaFunction` (the
   * `value` path used by higher-order builtins). The flat loop is safe because
   * each iteration evaluates the next tail call via `evalFunctionCallInternal`,
   * which for a lambda returns its body's RAW `EvalResult` (`bodyEval`) — a
   * value or another `TailCall` — instead of recursing.
   */
  private runTrampoline(initial: EvalResult): Either<EvalError, TLispValue> {
    let currentResult: EvalResult = initial;

    while (isTailCall(currentResult)) {
      const tailCall = currentResult as TailCall;
      // RFC-043, Phase 1: the frame of the function that made this tail call
      // is still on the stack. It stays while the function and the arguments
      // are evaluated, and the tail call replaces it when the callee is
      // entered. On any other exit of this iteration the frame is removed,
      // so the stack stays clean.
      const owner = tailCall.frameOwner;
      let replaced = false;
      try {
        const funcResult = this.eval(tailCall.funcExpr, tailCall.env);
        if (Either.isLeft(funcResult)) {
          return funcResult;
        }

        const func = funcResult.right;

        const argsResults: Either<EvalError, TLispValue>[] = [];
        for (const expr of tailCall.argExprs) {
          const argResult = this.eval(expr, tailCall.env);
          if (Either.isLeft(argResult)) {
            return argResult;
          }
          argsResults.push(argResult);
        }

        const args = argsResults.map(r => (r as { right: TLispValue }).right);

        if (owner) this.debugState.popFrame(owner);
        replaced = true;
        // CHORE-44 Change 4 AC4.7: tracing bracket uses the shared helper.
        const traceEnterResult = traceEnter(this.debugState, tailCall.funcExpr, args, func, tailCall.env);
        const callResult = this.callInFrame(traceEnterResult, func, args, tailCall.env);
        if (Either.isLeft(callResult)) {
          return callResult;
        }

        currentResult = callResult.right;
      } finally {
        if (owner && !replaced) this.debugState.popFrame(owner);
      }
    }

    return Either.right(currentResult);
  }

  async evalAsync(expr: TLispValue, env: TLispEnvironment, context: EvalContext = createEvalContext()): Promise<Either<EvalError, TLispValue>> {
    // RFC-043, Phase 1: every async evaluation has its own stack. The record
    // travels with the context, so an evaluation that waits and goes on again
    // always finds its own stack, also when other evaluations ran in between.
    const evaluation = this.evaluationOf(context);
    const result = await this.evalInternalAsync(expr, env, context);
    if (Either.isLeft(result)) {
      return this.captureAtExpression(result, expr, env, evaluation);
    }

    let currentResult: EvalResult = result.right;
    while (isTailCall(currentResult)) {
      const tailCall = currentResult as TailCall;
      const callResult = await this.evalFunctionCallAsync(
        [tailCall.funcExpr, ...tailCall.argExprs],
        tailCall.env,
        context,
        false
      );
      if (Either.isLeft(callResult)) {
        return callResult;
      }
      currentResult = callResult.right;
    }

    const resolved = await awaitIfPromise(currentResult);
    if (Either.isLeft(resolved)) {
      return Either.left(resolved.left as EvalError);
    }
    return Either.right(resolved.right);
  }
  
  /**
   * Internal evaluation method that can return tail calls
   * @param expr - Expression to evaluate
   * @param env - Environment for evaluation
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or evaluated result or tail call
   */
  /**
   * Evaluate one expression on the sync path. The places that call it
   * directly, and not through {@link eval}, take the snapshot of a failure at
   * their own visit ({@link captureAtSyncVisit}): a wrapper around this
   * function cost one call for each expression visited.
   * @param expr - The expression
   * @param env - The environment of the expression
   * @param inTailPosition - Whether the expression is in tail position
   * @returns The result
   */
  private evalInternal(expr: TLispValue, env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    switch (expr.type) {
      case "nil":
      case "boolean":
      case "number":
      case "string":
      case "promise":
        // Self-evaluating literals
        return Either.right(expr);

      case "symbol":
        return this.evalSymbol(expr, env);

      case "list":
        return this.evalList(expr, env, inTailPosition);

      case "function":
        return Either.right(expr);

      default:
        return Either.left(this.makeError('SyntaxError', 'TL0001', `Unknown expression type: ${(expr as any).type}`, {
          details: { exprType: (expr as any).type },
        }));
    }
  }

  /**
   * Evaluate one expression on the async path. The places that call it
   * directly, and not through {@link evalAsync}, take the snapshot of a
   * failure at their own visit ({@link captureAtVisit}): a wrapper around
   * this function would cost one promise for each visit.
   * @param expr - The expression
   * @param env - The environment of the expression
   * @param context - The evaluation context
   * @param inTailPosition - Whether the expression is in tail position
   * @returns The result
   */
  private async evalInternalAsync(
    expr: TLispValue,
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    switch (expr.type) {
      case "nil":
      case "boolean":
      case "number":
      case "string":
      case "function":
      case "promise":
        return Either.right(expr);
      case "symbol":
        return this.evalSymbol(expr, env);
      case "list":
        return this.evalListAsync(expr, env, context, inTailPosition);
      default:
        return Either.left(this.makeError('SyntaxError', 'TL0001', `Unknown expression type: ${(expr as any).type}`, {
          details: { exprType: (expr as any).type },
        }));
    }
  }

  /**
   * Evaluate a symbol by looking it up in the environment.
   * Supports qualified names (module/name) via import table resolution.
   */
  private evalSymbol(symbol: TLispValue, env: TLispEnvironment): Either<EvalError, TLispValue> {
    const name = symbol.value as string;

    // #208: keyword symbols self-evaluate (CL semantics). make-process /
    // http-request take :key value kwargs — without this, every unquoted
    // :command-style caller (e.g. fikra's backend-claude) died with
    // UndefinedSymbol before reaching the primitive.
    if (name.startsWith(":")) {
      return Either.right(symbol);
    }

    if (this.moduleRegistry && name.includes("/")) {
      const publicExport = this.moduleRegistry.resolvePublicName(name);
      if (publicExport) {
        return Either.right(publicExport.value);
      }
    }

    // Qualified name resolution: module/func or alias/func
    const slashIdx = name.indexOf("/");
    if (slashIdx > 0 && this.moduleRegistry) {
      const alias = name.substring(0, slashIdx);
      const symName = name.substring(slashIdx + 1);

      // Walk env chain looking for import table with this alias
      let current: TLispEnvironment | undefined = env;
      let moduleName: string | undefined;
      let importedSymbols: Set<string> | undefined;

      while (current) {
        if (current.moduleImports) {
          const imp = current.moduleImports.get(alias);
          if (imp) {
            moduleName = imp.moduleName;
            importedSymbols = imp.importedSymbols;
            break;
          }
        }
        current = current.parent;
      }

      if (moduleName) {
        const record = this.moduleRegistry.resolve(moduleName);
        if (!record || record.state !== "loaded") {
          return Either.left(this.makeError('UndefinedSymbol', 'TL2001', `Module '${moduleName}' not loaded (referenced as '${alias}')`, {
            details: { symbol: name, module: moduleName },
          }));
        }

        if (!record.exports.has(symName)) {
          return Either.left(this.makeError('UndefinedSymbol', 'TL2002', `Symbol '${symName}' not exported from module '${moduleName}'`, {
            details: { symbol: name, module: moduleName, unexported: symName, exports: [...record.exports] },
          }));
        }

        const value = record.env.lookup(symName);
        if (value === undefined) {
          return Either.left(this.makeError('UndefinedSymbol', 'TL2002', `Exported symbol '${symName}' not found in module '${moduleName}' environment`, {
            details: { symbol: name, module: moduleName },
          }));
        }
        return Either.right(value);
      }

      // Check selective imports — symbol imported unqualified
      current = env;
      while (current) {
        if (current.moduleImports) {
          for (const imp of current.moduleImports.values()) {
            if (imp.importedSymbols && imp.importedSymbols.has(name)) {
              const record = this.moduleRegistry.resolve(imp.moduleName);
              if (record && record.state === "loaded") {
                const value = record.env.lookup(name);
                if (value !== undefined) return Either.right(value);
              }
            }
          }
        }
        current = current.parent;
      }
    }

    // Selective import resolution for unqualified names
    if (slashIdx < 0 && this.moduleRegistry) {
      let current: TLispEnvironment | undefined = env;
      while (current) {
        if (current.moduleImports) {
          for (const imp of current.moduleImports.values()) {
            if (imp.importedSymbols && imp.importedSymbols.has(name)) {
              const record = this.moduleRegistry.resolve(imp.moduleName);
              if (record && record.state === "loaded") {
                const value = record.env.lookup(name);
                if (value !== undefined) return Either.right(value);
              }
            }
          }
        }
        current = current.parent;
      }
    }

    const value = env.lookup(name);

    if (value === undefined && slashIdx < 0 && this.moduleRegistry) {
      const exported = this.moduleRegistry.resolveUniqueExport(name);
      if (exported === "ambiguous") {
        return Either.left(this.makeError('UndefinedSymbol', 'TL1001', `Ambiguous module export: ${name}. Require a module alias or use a full module-qualified name.`, {
          details: { symbol: name },
        }));
      }
      if (exported) {
        return Either.right(exported.value);
      }
    }

    if (value === undefined) {
      const helpText = this.suggestSimilarSymbols(name, env);
      return Either.left(this.makeError('UndefinedSymbol', 'TL1001', `Undefined symbol: ${name}`, {
        details: { symbol: name },
        primarySpan: getSourceSpan(symbol),
        help: helpText,
      }));
    }

    return Either.right(value);
  }

  private isModuleEnvironment(env: TLispEnvironment): boolean {
    return this.currentModuleNameForEnv(env) !== undefined;
  }

  private currentModuleNameForEnv(env: TLispEnvironment): string | undefined {
    if (!this.moduleRegistry) return undefined;

    let current: TLispEnvironment | undefined = env;
    while (current) {
      for (const record of this.moduleRegistry.listModules()) {
        if (record.env === current) return record.name;
      }
      current = current.parent;
    }

    return undefined;
  }

  // CHORE-44 Change 4 AC4.7: the module-form handler IMPLEMENTATION bodies
  // (provide/featurep/require/current-module/defmodule/require-module +
  // loadModuleFromDisk) now live in `./evaluator/module-forms.ts`. The
  // methods below are one-line delegation facades; `TLispEvaluator` remains
  // the public facade + trampoline owner. The dispatch switch in `evalList`
  // routes to these delegators unchanged.

  private evalCurrentModule(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalCurrentModuleForm(this, elements, env);
  }

  /**
   * Evaluate (provide "feature-name"). Delegated to module-forms.ts (AC4.7).
   */
  private evalProvide(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalProvideForm(this, elements);
  }

  /**
   * Evaluate (featurep "feature-name"). Delegated to module-forms.ts (AC4.7).
   */
  private evalFeaturep(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalFeaturepForm(this, elements);
  }

  /**
   * Evaluate (require "feature-name"). Delegated to module-forms.ts (AC4.7).
   */
  private evalRequire(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalRequireForm(this, elements);
  }

  /**
   * Evaluate a list expression
   * @param list - List to evaluate
   * @param env - Environment for evaluation
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or evaluated result or tail call
   */
  private evalList(list: TLispValue, env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    const elements = list.value as TLispValue[];

    if (elements.length === 0) {
      return Either.right(createList([]));
    }

    const first = elements[0];
    if (!first) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "Empty list cannot be evaluated",
        details: { elements }
      });
    }

    // Handle special forms.
    // CHORE-44 Change 4 AC4.2: the recognized-form list is owned by the
    // single classification table in `./evaluator/special-form-dispatch.ts`.
    // This switch is the SYNC EXECUTOR selector (allowed by AC4.2); form
    // recognition (which names are special forms) is not duplicated here —
    // `classifyForm(symbol)` returns undefined for any name not in the table,
    // and the `default` branch below routes such names to `evalFunctionCall`.
    // The table is the single source of truth that both this switch and the
    // async path's `isSpecialForm(symbol)` check consult.
    if (first.type === "symbol") {
      const symbol = first.value as string;
      const form = classifyForm(symbol);
      if (!form || form.category === "async-only") {
        return this.evalFunctionCall(elements, env, inTailPosition);
      }

      switch (form.executor) {
        case "QUOTE":
          return this.evalQuote(elements, env);
        case "QUASIQUOTE":
          return this.evalQuasiquote(elements, env);
        case "UNQUOTE":
          return Either.left({
            type: 'EvalError',
            variant: 'SyntaxError',
            message: "unquote can only be used inside quasiquote",
            details: { symbol }
          });
        case "UNQUOTE_SPLICING":
          return Either.left({
            type: 'EvalError',
            variant: 'SyntaxError',
            message: "unquote-splicing can only be used inside quasiquote",
            details: { symbol }
          });
        case "DEFMACRO":
          return this.evalDefmacro(elements, env);
        case "IF":
          return this.evalIf(elements, env, inTailPosition);
        case "LET":
          return this.evalLet(elements, env, inTailPosition);
        case "LAMBDA":
          return this.evalLambda(elements, env);
        case "DEFUN":
          return this.evalDefun(elements, env);
        case "COND":
          return this.evalCond(elements, env, inTailPosition);
        case "DEFVAR":
          return this.evalDefvar(elements, env);
        case "DEFMODULE":
          return this.evalDefmodule(elements, env);
        case "REQUIRE_MODULE":
          return this.evalRequireModule(elements, env);
        case "CURRENT_MODULE":
          return this.evalCurrentModule(elements, env);
        case "PROVIDE":
          return this.evalProvide(elements, env);
        case "FEATUREP":
          return this.evalFeaturep(elements, env);
        case "REQUIRE":
          return this.evalRequire(elements, env);
        case "SET":
          return this.evalSetBang(elements, env);
        case "ASSERT_TYPE":
          return this.evalAssertType(elements, env);
        case "ASSERT_ERROR":
          return this.evalAssertError(elements, env);
        case "CONDITION_CASE":
          return this.evalConditionCase(elements, env, inTailPosition);
        case "PROGN":
          return this.evalProgn(elements, env, inTailPosition);
        case "WHILE":
          return this.evalWhile(elements, env);
        case "DOLIST":
          return this.evalDolist(elements, env);
        case "AND":
          return this.evalAnd(elements, env);
        case "OR":
          return this.evalOr(elements, env);
        case "WHEN":
          return this.evalWhen(elements, env);
        case "UNLESS":
          return this.evalUnless(elements, env);
        case "RETURN_FROM":
          return this.evalReturnFrom(elements, env);
        case "UNWIND_PROTECT":
          return this.evalUnwindProtect(elements, env);
        case "ASYNC_LET":
          return this.evalFunctionCall(elements, env, inTailPosition);
      }
    }

    // Function call - evaluate first element as function
    return this.evalFunctionCall(elements, env, inTailPosition);
  }

  private async evalListAsync(
    list: TLispValue,
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    const elements = list.value as TLispValue[];

    if (elements.length === 0) {
      return Either.right(createList([]));
    }

    const first = elements[0];
    if (!first) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "Empty list cannot be evaluated",
        details: { elements }
      });
    }

    if (first.type === "symbol") {
      const symbol = first.value as string;

      // CHORE-44 Change 4 AC4.2: only the forms with genuine async execution
      // semantics need dedicated async handlers. Every other special form has
      // identical sync/async behavior, so it delegates to the synchronous
      // `evalList` (the authoritative special-form switch) via the shared
      // `isSpecialForm` classification — no duplicated full switch table here.
      const form = classifyForm(symbol);
      if (!form) {
        return this.evalFunctionCallAsync(elements, env, context, inTailPosition);
      }

      switch (form.executor) {
        case "IF":
          return this.evalIfAsync(elements, env, context, inTailPosition);
        case "LET":
          return this.evalLetAsync(elements, env, context, inTailPosition, false);
        case "ASYNC_LET":
          return this.evalLetAsync(elements, env, withAsyncMode(context), inTailPosition, true);
        case "COND":
          return this.evalCondAsync(elements, env, context, inTailPosition);
        case "PROGN":
          return this.evalPrognAsync(elements, env, context, inTailPosition);
        case "WHILE":
          return this.evalWhileAsync(elements, env, context);
        default:
          // The sync evaluator uses the evaluation that is current. For the
          // duration of this synchronous call, that is the evaluation of the
          // async context (RFC-043, Phase 1).
          return this.debugState.withEvaluation(context.debug, () => this.evalList(list, env, inTailPosition));
      }
    }

    return this.evalFunctionCallAsync(elements, env, context, inTailPosition);
  }

  /**
   * Evaluate (defmodule name (export ...) (require-module ...) ...body).
   * Delegated to module-forms.ts (AC4.7).
   */
  private evalDefmodule(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalDefmoduleForm(this, elements, env);
  }

  /**
   * Evaluate (require-module module-name [:as alias | :import [sym1 sym2 ...]]).
   * Delegated to module-forms.ts (AC4.7).
   */
  private evalRequireModule(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalRequireModuleForm(this, elements, env);
  }

  /** External module loader hook — set by the editor to resolve file paths. */
  private _moduleLoader: ((name: string) => Either<EvalError, TLispValue> | null) | null = null;

  setModuleLoader(loader: (name: string) => Either<EvalError, TLispValue> | null): void {
    this._moduleLoader = loader;
  }

  /**
   * Evaluate quote special form
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or quoted expression
   */
  private evalQuote(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator.
    const shape = validateQuote(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    return Either.right(shape.right.expr);
  }

  /**
   * Evaluate if special form
   * @param elements - List elements
   * @param env - Environment
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or conditional result
   */
  private evalIf(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateIf(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const { condition: conditionExpr, then: thenExpr, else: elseExpr } = shape.right;

    const conditionResult = this.eval(conditionExpr, env);
    if (Either.isLeft(conditionResult)) {
      return conditionResult;
    }

    const condition = conditionResult.right;

    if (isTruthy(condition)) {
      return this.captureAtSyncVisit(this.evalInternal(thenExpr, env, inTailPosition), thenExpr, env);
    } else {
      return this.captureAtSyncVisit(this.evalInternal(elseExpr, env, inTailPosition), elseExpr, env);
    }
  }

  private async evalIfAsync(
    elements: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateIf(elements);
    if (Either.isLeft(shape)) return Promise.resolve(Either.left(shape.left));
    const { condition: conditionExpr, then: thenExpr, else: elseExpr } = shape.right;

    const conditionResult = await this.evalAsync(conditionExpr, env, context);
    if (Either.isLeft(conditionResult)) {
      return conditionResult;
    }

    const branch = isTruthy(conditionResult.right) ? thenExpr : elseExpr;
    const result = await this.evalInternalAsync(branch, env, context, inTailPosition);
    return this.captureAtVisit(result, branch, env, context);
  }

  /**
   * Evaluate let special form
   * @param elements - List elements
   * @param env - Environment
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or let body result
   */
  private evalLet(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared upfront structure validator (sync + async).
    const letShape = validateLet(elements);
    if (Either.isLeft(letShape)) return Either.left(letShape.left);
    const { isSequential, bindings } = letShape.right;

    const letEnv = new TLispEnvironmentImpl(env);

    const bindingList = bindings.value as TLispValue[];
    for (const binding of bindingList) {
      if (binding.type !== "list") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "let binding must be a list",
          details: { bindingType: binding.type }
        });
      }

      const bindingElements = binding.value as TLispValue[];
      if (bindingElements.length !== 2) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "let binding must have exactly 2 elements: name and value",
          details: { expected: 2, actual: bindingElements.length }
        });
      }

      const name = bindingElements[0];
      const value = bindingElements[1];

      if (!name || !value) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "let binding missing name or value",
          details: { hasName: !!name, hasValue: !!value }
        });
      }

      if (name.type !== "symbol") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "let binding name must be a symbol",
          details: { nameType: name.type }
        });
      }

      // let* evaluates in the new env (sequential), let evaluates in the outer env (parallel)
      const evalEnv = isSequential ? letEnv : env;
      const evaluatedValueResult = this.eval(value, evalEnv);
      if (Either.isLeft(evaluatedValueResult)) {
        return evaluatedValueResult;
      }

      letEnv.define(name.value as string, evaluatedValueResult.right);
    }

    // Evaluate body forms, return last
    let lastResult: Either<EvalError, EvalResult> = Either.right(createNil());
    const bodyForms = elements.slice(2);
    for (let i = 0; i < bodyForms.length; i++) {
      const form = bodyForms[i]!;
      const isLast = i === bodyForms.length - 1;
      lastResult = isLast
        ? this.captureAtSyncVisit(this.evalInternal(form, letEnv, inTailPosition), form, letEnv)
        : this.eval(form, letEnv);
      if (Either.isLeft(lastResult)) return lastResult;
    }
    return lastResult;
  }

  private async evalLetAsync(
    elements: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false,
    allowMultipleBody: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    // CHORE-44 Change 4 AC4.1: shared upfront structure validator (sync + async).
    const letShape = validateLet(elements);
    if (Either.isLeft(letShape)) return Promise.resolve(Either.left(letShape.left));
    const { isSequential, bindings, body: bodyExprs } = letShape.right;
    void allowMultipleBody;

    const letEnv = new TLispEnvironmentImpl(env);
    const bindingList = bindings.value as TLispValue[];

    for (const binding of bindingList) {
      if (binding.type !== "list") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "let binding must be a list",
          details: { bindingType: binding.type }
        });
      }

      const bindingElements = binding.value as TLispValue[];
      if (bindingElements.length !== 2) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "let binding must have exactly 2 elements: name and value",
          details: { expected: 2, actual: bindingElements.length }
        });
      }

      const name = bindingElements[0];
      const value = bindingElements[1];
      if (!name || !value || name.type !== "symbol") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "let binding name must be a symbol",
          details: { nameType: name?.type }
        });
      }

      const evaluatedValueResult = await this.evalAsync(value, isSequential ? letEnv : env, context);
      if (Either.isLeft(evaluatedValueResult)) {
        return evaluatedValueResult;
      }

      const resolved = await awaitIfPromise(evaluatedValueResult.right);
      if (Either.isLeft(resolved)) {
        return Either.left(resolved.left as EvalError);
      }

      letEnv.define(name.value as string, resolved.right);
    }

    return this.evalPrognAsync([createSymbol("progn"), ...bodyExprs], letEnv, context, inTailPosition);
  }

  /**
   * Evaluate lambda special form
   * Supports both 2-arg form (params body) and 3-arg form (params docstring body)
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or lambda function
   */
  private evalLambda(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator.
    const shape = validateLambda(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const { parameters, docstring: docstringVal, body } = shape.right;
    const docstring: string | undefined = docstringVal?.type === "string" ? docstringVal.value as string : undefined;

    const paramList = parameters.value as TLispValue[];
    const parametersResult = this.parseLambdaParameters(paramList);
    if (Either.isLeft(parametersResult)) return parametersResult;

    const lambdaParams = parametersResult.right;
    const requiredParams = lambdaParams.filter((param) => !param.optional);

    // Extract parameter names for signature
    const paramNames = lambdaParams.map((param) => param.name);

    // Create closure with tail-call optimization support
    // Raw body evaluator (#129 fix). Binds args, evaluates the body IN TAIL
    // POSITION (inTailPosition=true), and returns the raw EvalResult — a value
    // OR a TailCall thunk — WITHOUT trampolining. The evaluator's
    // evalFunctionCallInternal calls this directly so the caller's trampoline
    // drives tail calls flat (no JS stack growth). Catches FunctionReturn here
    // so (return-from ...) exits THIS function with its value (BUG-32).
    const bodyEval = (args: TLispValue[]): Either<EvalError, EvalResult> => {
      if (args.length < requiredParams.length || args.length > lambdaParams.length) {
        return Either.left({
          type: 'EvalError',
          variant: 'RuntimeError',
          message: `lambda expects ${requiredParams.length}-${lambdaParams.length} arguments, got ${args.length}`,
          details: { expectedMin: requiredParams.length, expectedMax: lambdaParams.length, actual: args.length, args }
        });
      }

      // Create new environment for function call
      const callEnv = new TLispEnvironmentImpl(env);
      // RFC-043, Phase 1: nothing runs between the push of the frame and
      // this line, so the frame that was just pushed gets the environment.
      this.debugState.setTopFrameEnv(callEnv);

      // Bind parameters to arguments
      for (let i = 0; i < lambdaParams.length; i++) {
        const param = lambdaParams[i];
        if (!param) {
          return Either.left({
            type: 'EvalError',
            variant: 'RuntimeError',
            message: "lambda parameter or argument missing",
            details: { paramIndex: i, hasParam: !!param }
          });
        }

        const supplied = i < args.length;
        let arg = args[i];
        if (!supplied) {
          if (param.defaultExpr) {
            const defaultResult = this.eval(param.defaultExpr, callEnv);
            if (Either.isLeft(defaultResult)) return defaultResult;
            arg = defaultResult.right;
          } else {
            arg = createNil();
          }
        }

        callEnv.define(param.name, arg ?? createNil());
        if (param.suppliedName) {
          callEnv.define(param.suppliedName, createBoolean(supplied));
        }
      }

      try {
        return this.captureAtSyncVisit(this.evalInternal(body, callEnv, true), body, callEnv);
      } catch (e) {
        if (e instanceof FunctionReturn) return Either.right(e.value);
        throw e;
      }
    };

    // The `value` impl used by higher-order builtins (mapcar / funcall / apply
    // via stdlib `call`): trampolines bodyEval's raw result to a concrete value.
    const lambdaFunction = (args: TLispValue[]): Either<EvalError, TLispValue> => {
      const raw = bodyEval(args);
      if (Either.isLeft(raw)) return raw;
      return this.runTrampoline(raw.right);
    };

    const asyncLambdaFunction = async (args: TLispValue[], context: EvalContext): Promise<Either<EvalError, TLispValue>> => {
      if (args.length < requiredParams.length || args.length > lambdaParams.length) {
        return Either.left({
          type: 'EvalError',
          variant: 'RuntimeError',
          message: `lambda expects ${requiredParams.length}-${lambdaParams.length} arguments, got ${args.length}`,
          details: { expectedMin: requiredParams.length, expectedMax: lambdaParams.length, actual: args.length, args }
        });
      }

      const callEnv = new TLispEnvironmentImpl(env);
      // RFC-043, Phase 1: the frame that was just pushed gets the environment.
      this.debugState.setTopFrameEnv(callEnv, context.debug);

      for (let i = 0; i < lambdaParams.length; i++) {
        const param = lambdaParams[i];
        if (!param) {
          return Either.left({
            type: 'EvalError',
            variant: 'RuntimeError',
            message: "lambda parameter or argument missing",
            details: { paramIndex: i, hasParam: !!param }
          });
        }

        const supplied = i < args.length;
        let arg = args[i];
        if (!supplied) {
          if (param.defaultExpr) {
            const defaultResult = await this.evalAsync(param.defaultExpr, callEnv, context);
            if (Either.isLeft(defaultResult)) return defaultResult;
            arg = defaultResult.right;
          } else {
            arg = createNil();
          }
        }

        callEnv.define(param.name, arg ?? createNil());
        if (param.suppliedName) {
          callEnv.define(param.suppliedName, createBoolean(supplied));
        }
      }

      // Catch FunctionReturn here (async path) so (return-from ...) exits THIS
      // function with its value (BUG-32). The throw surfaces as a rejected
      // promise through the async eval chain.
      try {
        return await this.evalAsync(body, callEnv, context);
      } catch (e) {
        if (e instanceof FunctionReturn) return Either.right(e.value);
        throw e;
      }
    };

    const funcValue = createFunction(lambdaFunction, undefined, asyncLambdaFunction, bodyEval);
    funcValue.definitionLocation = this.definitionLocationOf(elements[0]);

    // Add metadata to the function
    if (docstring) {
      funcValue.docstring = docstring;
    }
    funcValue.parameters = paramNames;

    return Either.right(funcValue);
  }

  private parseLambdaParameters(paramList: TLispValue[]): Either<EvalError, LambdaParameter[]> {
    const params: LambdaParameter[] = [];
    let optional = false;

    for (const param of paramList) {
      if (param.type === "symbol" && (param.value === "&optional" || param.value === "optional")) {
        optional = true;
        continue;
      }

      if (param.type === "symbol") {
        params.push({
          name: param.value as string,
          optional,
        });
        continue;
      }

      if (param.type === "list" && optional) {
        const parts = param.value as TLispValue[];
        const name = parts[0];
        if (!name || name.type !== "symbol" || parts.length > 3) {
          return Either.left({
            type: 'EvalError',
            variant: 'TypeError',
            message: "lambda optional parameter spec must be (name default supplied-p)",
            details: { param }
          });
        }

        const suppliedName = parts[2];
        if (suppliedName && suppliedName.type !== "symbol") {
          return Either.left({
            type: 'EvalError',
            variant: 'TypeError',
            message: "lambda optional supplied-p name must be a symbol",
            details: { param }
          });
        }

        params.push({
          name: name.value as string,
          optional: true,
          defaultExpr: parts[1],
          suppliedName: suppliedName?.value as string | undefined,
        });
        continue;
      }

      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: optional
          ? "lambda optional parameter must be a symbol or (name default supplied-p)"
          : "lambda parameter must be a symbol",
        details: { paramType: param.type }
      });
    }

    return Either.right(params);
  }

  /**
   * Where a form was written, for the definition location of a function
   * (RFC-043, Phase 1).
   * @param expr - The form
   * @returns The 0-based line and column, or undefined when the form has no position
   */
  private definitionLocationOf(expr: TLispValue | undefined): TLispFunction["definitionLocation"] {
    const span = expr ? getSourceSpan(expr) : undefined;
    if (!span) return undefined;
    // The span names the revision of the source the function was defined in.
    return { line: span.start.line, column: span.start.column, ...(span.source ? { source: span.source } : {}) };
  }

  /**
   * Evaluate defun special form
   * Supports both 3-arg form (name params body) and 4-arg form (name params docstring body)
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or function symbol
   */
  private evalDefun(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator.
    const shape = validateDefun(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const { name, parameters, docstring, body, interactive } = shape.right;

    // Extract parameter names for signature
    let paramNames: string[] = [];
    if (parameters.type === "list") {
      const paramList = parameters.value as TLispValue[];
      paramNames = paramList.map(p => p.type === "symbol" ? p.value as string : "?");
    }

    // Create lambda with docstring if provided
    const lambdaExpr = docstring
      ? createList([createSymbol("lambda"), parameters, docstring, body])
      : createList([createSymbol("lambda"), parameters, body]);

    const lambdaFunctionResult = this.eval(lambdaExpr, env);
    if (Either.isLeft(lambdaFunctionResult)) {
      return lambdaFunctionResult;
    }

    const lambdaFunction = lambdaFunctionResult.right;

    // Add metadata to the function
    if (lambdaFunction.type === "function") {
      const fn = lambdaFunction as TLispFunction;
      fn.name = name!.value as string;
      fn.definitionLocation = this.definitionLocationOf(name) ?? fn.definitionLocation;
      if (docstring && docstring.type === "string") {
        fn.docstring = docstring.value as string;
      }
      fn.parameters = paramNames;
      // SPEC-115: record the `(interactive)` declaration so M-x completion
      // can filter to user-callable commands.
      if (interactive) fn.interactive = true;
    }

    // Register function for coverage tracking (US-0.6.6).
    // CHORE-44 Change 4 AC4.8: per-instance CoverageState (was module-global).
    this.coverage.registerFunction(name!.value as string, parameters);

    env.define(name!.value as string, lambdaFunction);

    return Either.right(name!);
  }

  /**
   * Evaluate cond special form
   * @param elements - List elements
   * @param env - Environment
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or result of first matching condition
   */
  private evalCond(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateCond(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);

    for (const { condition, expression } of shape.right.clauses) {
      // Special case for 't' (always true) condition - commonly used as else clause
      if (condition.type === "symbol" && condition.value === "t") {
        return this.captureAtSyncVisit(this.evalInternal(expression, env, inTailPosition), expression, env);
      }

      // Evaluate condition
      const conditionResult = this.eval(condition, env);
      if (Either.isLeft(conditionResult)) {
        return conditionResult;
      }

      // If condition is truthy, evaluate and return the expression
      if (isTruthy(conditionResult.right)) {
        return this.captureAtSyncVisit(this.evalInternal(expression, env, inTailPosition), expression, env);
      }
    }

    // No condition matched, return nil
    return Either.right(createNil());
  }

  private async evalCondAsync(
    elements: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateCond(elements);
    if (Either.isLeft(shape)) return Promise.resolve(Either.left(shape.left));

    for (const { condition, expression } of shape.right.clauses) {
      if (condition.type === "symbol" && condition.value === "t") {
        const result = await this.evalInternalAsync(expression, env, context, inTailPosition);
        return this.captureAtVisit(result, expression, env, context);
      }

      const conditionResult = await this.evalAsync(condition, env, context);
      if (Either.isLeft(conditionResult)) {
        return conditionResult;
      }

      if (isTruthy(conditionResult.right)) {
        const result = await this.evalInternalAsync(expression, env, context, inTailPosition);
        return this.captureAtVisit(result, expression, env, context);
      }
    }

    return Either.right(createNil());
  }

  /**
   * Evaluate quasiquote special form
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or quasiquoted expression
   */
  private evalQuasiquote(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator.
    const shape = validateQuasiquote(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const expr = shape.right.expr;

    const result = this.expandQuasiquote(expr, env, 1);
    return result; // Return the Either result directly
  }

  /**
   * Expand quasiquote expression
   * @param expr - Expression to expand
   * @param env - Environment
   * @param depth - Nesting depth of quasiquotes
   * @returns Either with error or expanded expression
   */
  private expandQuasiquote(expr: TLispValue, env: TLispEnvironment, depth: number = 1): Either<EvalError, TLispValue> {
    if (expr.type !== "list") {
      return Either.right(expr);
    }

    const elements = expr.value as TLispValue[];
    if (elements.length === 0) {
      return Either.right(createList([]));
    }

    const first = elements[0];
    if (!first) {
      return Either.right(createList([]));
    }

    // Handle quasiquote - increase depth
    if (first.type === "symbol" && first.value === "quasiquote") {
      if (elements.length !== 2) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "quasiquote requires exactly 1 argument",
          details: { expected: 2, actual: elements.length }
        });
      }
      const quasiExpr = elements[1];
      if (!quasiExpr) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "quasiquote missing argument",
          details: { elements }
        });
      }

      const expandedResult = this.expandQuasiquote(quasiExpr, env, depth + 1);
      if (Either.isLeft(expandedResult)) {
        return expandedResult;
      }

      return Either.right(createList([first, expandedResult.right]));
    }

    // Handle unquote
    if (first.type === "symbol" && first.value === "unquote") {
      if (elements.length !== 2) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "unquote requires exactly 1 argument",
          details: { expected: 2, actual: elements.length }
        });
      }
      const unquoteExpr = elements[1];
      if (!unquoteExpr) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "unquote missing argument",
          details: { elements }
        });
      }

      if (depth === 1) {
        // We're at the top level - evaluate the expression
        return this.eval(unquoteExpr, env);
      } else {
        // We're nested - decrease depth and continue
        const expandedResult = this.expandQuasiquote(unquoteExpr, env, depth - 1);
        if (Either.isLeft(expandedResult)) {
          return expandedResult;
        }

        return Either.right(createList([first, expandedResult.right]));
      }
    }

    // Handle unquote-splicing
    if (first.type === "symbol" && first.value === "unquote-splicing") {
      if (depth === 1) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "unquote-splicing can only be used inside a list",
          details: { depth }
        });
      } else {
        // We're nested - decrease depth and continue
        if (elements.length !== 2) {
          return Either.left({
            type: 'EvalError',
            variant: 'SyntaxError',
            message: "unquote-splicing requires exactly 1 argument",
            details: { expected: 2, actual: elements.length }
          });
        }
        const spliceExpr = elements[1];
        if (!spliceExpr) {
          return Either.left({
            type: 'EvalError',
            variant: 'SyntaxError',
            message: "unquote-splicing missing argument",
            details: { elements }
          });
        }

        const expandedResult = this.expandQuasiquote(spliceExpr, env, depth - 1);
        if (Either.isLeft(expandedResult)) {
          return expandedResult;
        }

        return Either.right(createList([first, expandedResult.right]));
      }
    }

    // Process list elements
    const result: TLispValue[] = [];
    for (const element of elements) {
      if (element.type === "list") {
        const elementList = element.value as TLispValue[];
        if (elementList.length >= 2 && elementList[0]?.type === "symbol" && elementList[0].value === "unquote-splicing") {
          if (depth === 1) {
            // Splice the elements
            const spliceExpr = elementList[1];
            if (!spliceExpr) {
              return Either.left({
                type: 'EvalError',
                variant: 'SyntaxError',
                message: "unquote-splicing missing argument",
                details: { elementList }
              });
            }

            const spliceValueResult = this.eval(spliceExpr, env);
            if (Either.isLeft(spliceValueResult)) {
              return spliceValueResult;
            }

            const spliceValue = spliceValueResult.right;
            if (spliceValue.type === "list") {
              const spliceList = spliceValue.value as TLispValue[];
              result.push(...spliceList);
            } else {
              return Either.left({
                type: 'EvalError',
                variant: 'TypeError',
                message: "unquote-splicing requires a list",
                details: { spliceValueType: spliceValue.type }
              });
            }
          } else {
            // Nested - process recursively
            const expandedResult = this.expandQuasiquote(element, env, depth);
            if (Either.isLeft(expandedResult)) {
              return expandedResult;
            }
            result.push(expandedResult.right);
          }
        } else {
          const expandedResult = this.expandQuasiquote(element, env, depth);
          if (Either.isLeft(expandedResult)) {
            return expandedResult;
          }
          result.push(expandedResult.right);
        }
      } else {
        const expandedResult = this.expandQuasiquote(element, env, depth);
        if (Either.isLeft(expandedResult)) {
          return expandedResult;
        }
        result.push(expandedResult.right);
      }
    }

    return Either.right(createList(result));
  }

  /**
   * Evaluate defmacro special form
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or macro symbol
   */
  private evalDefmacro(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    // Accept optional docstring (parity with defun). #67 / BUG-53.
    if (elements.length !== 4 && elements.length !== 5) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "defmacro requires 3 or 4 arguments: name, parameters, [docstring], and body",
        details: { expected: "4 or 5", actual: elements.length }
      });
    }

    const name = elements[1];
    const parameters = elements[2];
    const hasDocstring = elements.length === 5 && elements[3]?.type === "string";
    const docstring = hasDocstring ? elements[3] : undefined;
    const body = hasDocstring ? elements[4] : elements[3];

    if (!name || !parameters || !body) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "defmacro missing required arguments",
        details: { hasName: !!name, hasParameters: !!parameters, hasBody: !!body }
      });
    }

    if (name.type !== "symbol") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "defmacro name must be a symbol",
        details: { nameType: name.type }
      });
    }

    if (parameters.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "defmacro parameters must be a list",
        details: { parametersType: parameters.type }
      });
    }

    const paramList = parameters.value as TLispValue[];

    // Detect optional `&rest` for variadic macros: (a b &rest rest).
    // Params before &rest are required; the rest collect into a list bound to the trailing param.
    const restIdx = paramList.findIndex(p => p.type === "symbol" && p.value === "&rest");
    const fixedParams = restIdx >= 0 ? paramList.slice(0, restIdx) : paramList;
    const restParam = restIdx >= 0 ? paramList[restIdx + 1] : undefined;

    for (const param of fixedParams) {
      if (param.type !== "symbol") {
        return Either.left({
          type: 'EvalError', variant: 'TypeError',
          message: "defmacro parameter must be a symbol",
          details: { paramType: param.type }
        });
      }
    }
    if (restParam && restParam.type !== "symbol") {
      return Either.left({
        type: 'EvalError', variant: 'TypeError',
        message: "defmacro &rest parameter must be a symbol",
        details: { paramType: restParam.type }
      });
    }

    // Create macro function
    const macroFunction = (args: TLispValue[]): Either<EvalError, TLispValue> => {
      // Fixed-arity macros (no &rest) require an exact argument count.
      if (restIdx < 0 && args.length !== fixedParams.length) {
        return Either.left({
          type: 'EvalError',
          variant: 'RuntimeError',
          message: `macro ${name.value} expects ${fixedParams.length} arguments, got ${args.length}`,
          details: { expected: fixedParams.length, actual: args.length, args }
        });
      }
      // Variadic macros (with &rest) require at least the fixed param count.
      if (restIdx >= 0 && args.length < fixedParams.length) {
        return Either.left({
          type: 'EvalError',
          variant: 'RuntimeError',
          message: `macro ${name.value} expects at least ${fixedParams.length} arguments, got ${args.length}`,
          details: { expectedMin: fixedParams.length, actual: args.length, args }
        });
      }

      // Create new environment for macro expansion
      const macroEnv = new TLispEnvironmentImpl(env);

      // Bind fixed parameters to arguments (unevaluated)
      for (let i = 0; i < fixedParams.length; i++) {
        const param = fixedParams[i];
        const arg = args[i];
        if (!param || !arg) {
          return Either.left({
            type: 'EvalError',
            variant: 'RuntimeError',
            message: "macro parameter or argument missing",
            details: { paramIndex: i, hasParam: !!param, hasArg: !!arg }
          });
        }
        const paramName = param.value as string;
        macroEnv.define(paramName, arg);
      }

      // Bind the &rest parameter to the remaining args as a list (unevaluated).
      if (restParam) {
        const restArgs = args.slice(fixedParams.length);
        macroEnv.define(restParam.value as string, createList(restArgs));
      }

      // Evaluate body to generate code
      const result = this.eval(body, macroEnv);
      return result;
    };

    const macro = createMacro(macroFunction, name.value as string);
    // The three fields a function value has (RFC-052, 6.5): the help reads the docstring and the
    // parameters; the location is that of the name, as for a defun.
    if (docstring) macro.docstring = docstring.value as string;
    macro.parameters = paramList.map((param) => param.type === "symbol" ? param.value as string : "?");
    macro.definitionLocation = this.definitionLocationOf(name);
    env.define(name.value as string, macro);

    return Either.right(name);
  }

  /**
   * Evaluate function call
   * @param elements - List elements
   * @param env - Environment
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or function result or tail call
   */
  private evalFunctionCall(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    const funcExpr = elements[0];
    if (!funcExpr) {
      return Either.left(this.makeError('RuntimeError', 'TL4001', "Function call missing function expression", {
        details: { elements },
      }));
    }

    const argExprs = elements.slice(1);

    // CHORE-44 Change 4 AC4.7: macro detection + coverage mark + tracing
    // hooks are extracted to `./evaluator/function-calls.ts`. The TCO
    // tail-call emission below stays in evaluator.ts (AC4.4 preservation).
    // RFC-043, Phase 1: the body of a macro runs in the phase `macro`.
    const macroResult = tryMacroExpansion(env, funcExpr, argExprs, (expand) =>
      this.debugState.withPhase(this.debugState.getCurrentEvaluation(), "macro", expand));
    if (macroResult.kind === "error") {
      return Either.left(macroResult.error);
    }
    if (macroResult.kind === "macro") {
      // Evaluate the expanded form. The macro call is the location of a
      // failure of the expansion that has none of its own.
      return this.captureAtSyncVisit(this.evalInternal(macroResult.expanded, env, inTailPosition), funcExpr, env);
    }

    if (inTailPosition) {
      // Return tail call for optimization - defer evaluation
      return Either.right(createTailCall(funcExpr, argExprs, env));
    } else {
      // Direct function call - evaluate immediately
      const funcResult = this.eval(funcExpr, env);
      if (Either.isLeft(funcResult)) {
        return funcResult;
      }

      const func = funcResult.right;

      const argsResults: Either<EvalError, TLispValue>[] = [];
      for (const expr of argExprs) {
        const argResult = this.eval(expr, env);
        if (Either.isLeft(argResult)) {
          return argResult;
        }
        argsResults.push(argResult);
      }

      const args = argsResults.map(r => (r as { right: TLispValue }).right);

      // Track function call for coverage (US-0.6.6) — shared helper.
      markFunctionCoverage(this.coverage, funcExpr);

      // Tracing bracket — shared helpers from function-calls.ts.
      const traceEnterResult = traceEnter(this.debugState, funcExpr, args, func, env);
      const callResult = this.callInFrame(traceEnterResult, func, args, env);
      if (Either.isLeft(callResult)) return callResult;
      // Non-tail call site: a lambda body may have returned a TailCall thunk
      // (#129). Drive it to a concrete value via the shared trampoline so this
      // call produces a value (its caller is not in tail position).
      if (isTailCall(callResult.right)) return this.runTrampoline(callResult.right);
      return callResult;
    }
  }
  
  /**
   * Internal function call evaluation
   * @param func - Function to call
   * @param args - Arguments to pass
   * @param env - Environment
   * @returns Either with error or function result or tail call
   */
  private evalFunctionCallInternal(func: TLispValue, args: TLispValue[], env: TLispEnvironment): Either<EvalError, EvalResult> {
    if (!func) {
      return Either.left(this.makeError('RuntimeError', 'TL4001', "Function call missing function", {
        details: { args },
      }));
    }

    if (func.type === "function") {
      // User-defined lambda (#129): return the body's RAW EvalResult — a value
      // OR a TailCall thunk — so the caller's trampoline drives tail calls flat
      // without growing the JS stack. (bodyEval catches FunctionReturn internally,
      // BUG-32.) Builtin primitives have no bodyEval and fall through to `value`.
      const bodyEval = (func as TLispFunction).bodyEval;
      if (bodyEval) {
        return bodyEval(args);
      }
      const functionImpl = func.value as (args: TLispValue[]) => Either<EvalError, TLispValue> | TLispValue;
      let result: Either<any, TLispValue> | TLispValue;
      try {
        result = functionImpl(args);
      } catch (err) {
        // return-from must propagate, not be converted to a RuntimeError (BUG-32).
        if (err instanceof FunctionReturn) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return Either.left(this.makeError('RuntimeError', 'TL4001', msg, {
          details: { error: msg },
        }));
      }

      // Handle both cases: functions returning Either or TLispValue directly
      // (for backward compatibility with stdlib functions that haven't been migrated)
      if (result && typeof result === 'object' && '_tag' in result) {
        return result as Either<EvalError, TLispValue>;
      }

      // Wrap direct TLispValue returns in Either.right
      return Either.right(result);
    }

    if (func.type === "macro") {
      return Either.left(this.makeError('RuntimeError', 'TL3001', "Macro cannot be called as function - this should be handled in evalFunctionCall", {
        details: { args },
      }));
    }

    return Either.left(this.makeError('TypeError', 'TL1002', `Cannot call non-function: ${func.type}`, {
      details: { funcType: func.type, args },
      expected: "function",
      actual: func.type,
    }));
  }

  private async evalFunctionCallAsync(
    elements: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    const funcExpr = elements[0];
    if (!funcExpr) {
      return Either.left(this.makeError('RuntimeError', 'TL4001', "Function call missing function expression", {
        details: { elements },
      }));
    }

    const argExprs = elements.slice(1);

    // CHORE-44 Change 4 AC4.7: shared macro detection (same helper as sync path).
    // RFC-043, Phase 1: the body of a macro runs in the phase `macro`, and in
    // the evaluation of the async context.
    const macroResult = tryMacroExpansion(env, funcExpr, argExprs, (expand) =>
      this.debugState.withEvaluation(context.debug, () =>
        this.debugState.withPhase(context.debug, "macro", expand)));
    if (macroResult.kind === "error") {
      return Either.left(macroResult.error);
    }
    if (macroResult.kind === "macro") {
      // The macro call is the location of a failure of the expansion that has none of its own.
      const expanded = await this.evalInternalAsync(macroResult.expanded, env, context, inTailPosition);
      return this.captureAtVisit(expanded, funcExpr, env, context);
    }

    const funcResult = await this.evalAsync(funcExpr, env, context);
    if (Either.isLeft(funcResult)) {
      return funcResult;
    }

    const argValues: TLispValue[] = [];
    for (const expr of argExprs) {
      const argResult = await this.evalAsync(expr, env, context);
      if (Either.isLeft(argResult)) {
        return argResult;
      }

      const resolved = await awaitIfPromise(argResult.right);
      if (Either.isLeft(resolved)) {
        return Either.left(resolved.left as EvalError);
      }
      argValues.push(resolved.right);
    }

    // Coverage mark + tracing bracket — shared helpers from function-calls.ts.
    markFunctionCoverage(this.coverage, funcExpr);
    const traceEnterResult = traceEnter(this.debugState, funcExpr, argValues, funcResult.right, env, context.debug);
    return this.callInFrameAsync(
      traceEnterResult,
      () => this.evalFunctionCallInternalAsync(funcResult.right, argValues, env, context),
      context.debug,
    );
  }

  private async evalFunctionCallInternalAsync(
    func: TLispValue,
    args: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext
  ): Promise<Either<EvalError, EvalResult>> {
    if (!func) {
      return Either.left(this.makeError('RuntimeError', 'TL4001', "Function call missing function", {
        details: { args },
      }));
    }

    if (func.type === "function") {
      const functionValue = func as TLispFunction;
      let result: Either<any, TLispValue> | TLispValue;
      try {
        if (functionValue.asyncValue) {
          result = await functionValue.asyncValue(args, context);
        } else {
          result = this.debugState.withEvaluation(context.debug, () => functionValue.value(args, context));
        }
      } catch (err) {
        // return-from must propagate, not be converted to a RuntimeError (BUG-32).
        if (err instanceof FunctionReturn) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return Either.left(this.makeError('RuntimeError', 'TL4001', msg, {
          details: { error: msg },
        }));
      }

      if (result && typeof result === 'object' && '_tag' in result) {
        if (Either.isLeft(result as Either<EvalError, TLispValue>)) {
          return Either.left((result as any).left as EvalError);
        }
        const resolved = await awaitIfPromise((result as { right: TLispValue }).right);
        if (Either.isLeft(resolved)) {
          return Either.left(resolved.left as EvalError);
        }
        return Either.right(resolved.right);
      }

      const resolved = await awaitIfPromise(result as TLispValue);
      if (Either.isLeft(resolved)) {
        return Either.left(resolved.left as EvalError);
      }
      return Either.right(resolved.right);
    }

    if (func.type === "macro") {
      return Either.left(this.makeError('RuntimeError', 'TL3001', "Macro cannot be called as function - this should be handled in evalFunctionCall", {
        details: { args },
      }));
    }

    return Either.left(this.makeError('TypeError', 'TL1002', `Cannot call non-function: ${func.type}`, {
      details: { funcType: func.type, args },
      expected: "function",
      actual: func.type,
    }));
  }

  // CHORE-44 Change 4 AC4.7: the test-form handler IMPLEMENTATION bodies
  // (deftest, deftest-async, deftest-suite, suite-setup, suite-teardown,
  // setup, teardown, deffixture, use-fixtures) now live in
  // `./evaluator/test-forms.ts`. The methods below are one-line delegation
  // facades. NOTE: these handlers are DORMANT — the live test framework is
  // the T-Lisp `trt` package; `deftest` is a macro in `trt.tlisp` and the
  // trt bridge builtins live in `trt/bootstrap.ts`. The dormant handlers
  // are extracted anyway so `evaluator.ts` no longer contains their bodies
  // and the per-instance testRegistry/suiteRegistry/currentSuite they
  // operate on are clearly owned by the evaluator (AC4.3).

  /** Evaluate (deftest name params body...). Delegated to test-forms.ts. */
  private evalDeftest(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalDeftestForm(this, elements);
  }

  /** Evaluate (deftest-async name params body...). Delegated to test-forms.ts. */
  private evalDeftestAsync(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalDeftestAsyncForm(this, elements);
  }

  /** Evaluate (deftest-suite name ...). Delegated to test-forms.ts. */
  private evalDeftestSuite(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalDeftestSuiteForm(this, elements, env);
  }

  /** Evaluate (suite-setup ...). Delegated to test-forms.ts. */
  private evalSuiteSetup(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalSuiteSetupForm(this);
  }

  /** Evaluate (suite-teardown ...). Delegated to test-forms.ts. */
  private evalSuiteTeardown(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalSuiteTeardownForm(this);
  }

  /** Evaluate deprecated (setup () body...). Delegated to test-forms.ts. */
  private evalSetup(elements: TLispValue[]): Either<EvalError, TLispValue> {
    return evalSetupForm(elements);
  }

  /** Evaluate deprecated (teardown () body...). Delegated to test-forms.ts. */
  private evalTeardown(elements: TLispValue[]): Either<EvalError, TLispValue> {
    return evalTeardownForm(elements);
  }

  /** Evaluate (deffixture name params body...). Delegated to test-forms.ts. */
  private evalDeffixture(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalDeffixtureForm(elements, env);
  }

  /** Evaluate (use-fixtures name...). Delegated to test-forms.ts. */
  private evalUseFixtures(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    return evalUseFixturesForm(this, elements, env);
  }

  /**
   * Evaluate defvar special form
   * @param elements - List elements (excluding 'defvar')
   * @param env - Environment
   * @returns Either with error or the defined value
   */
  private evalDefvar(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 3) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "defvar requires exactly 2 arguments: name and value",
        details: { expected: 2, actual: elements.length - 1 }
      });
    }

    const nameArg = elements[1]; // Not evaluated
    const valueArg = elements[2]!; // Will be evaluated
    // (defvar NAME VALUE DOCSTRING): a third argument is the docstring of the
    // variable, kept beside its value (RFC-052, 6.3). It is read as written: a string.
    const docArg = elements[3];
    if (docArg !== undefined && docArg.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "defvar third argument must be a string (the docstring of the variable)",
        details: { argType: docArg.type }
      });
    }

    if (!nameArg || nameArg.type !== "symbol") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "defvar first argument must be a symbol (variable name)",
        details: { argType: nameArg?.type }
      });
    }

    const varName = nameArg.value as string;

    // Evaluate the value expression
    const valueResult = this.eval(valueArg, env);
    if (Either.isLeft(valueResult)) {
      return valueResult;
    }

    // Define the variable in the global environment
    // We need to find the root environment (the top-level global env)
    // For now, define in the current environment
    // TODO: Find the actual global environment
    env.define(varName, valueResult.right);

    // The docstring lives in the environment that defines the name — the global one, or the
    // environment of a module when the defvar is one of its forms. A defvar written again WITH
    // a docstring replaces it; one written without keeps what was there.
    if (docArg !== undefined) {
      (env.variableDocstrings ??= new Map()).set(varName, docArg.value as string);
    }

    return Either.right(valueResult.right);
  }

  /**
   * Evaluate (when test body...) — evaluate the body forms and return the last
   * if `test` is truthy, else nil. Special form (not a builtin) so the body is
   * NOT pre-evaluated when the test is false. BUG-32.
   */
  private evalWhen(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 2) {
      return Either.left({ type: 'EvalError', variant: 'SyntaxError', message: "when requires at least 1 argument: (when test body...)" });
    }
    const testResult = this.eval(elements[1]!, env);
    if (Either.isLeft(testResult)) return Either.left(testResult.left);
    if (!isTruthy(testResult.right)) return Either.right(createNil());
    let result: TLispValue = createNil();
    for (let i = 2; i < elements.length; i++) {
      const r = this.eval(elements[i]!, env);
      if (Either.isLeft(r)) return Either.left(r.left);
      result = r.right;
    }
    return Either.right(result);
  }

  /**
   * Evaluate (unless test body...) — evaluate the body forms and return the last
   * if `test` is nil/false, else nil. Special form. BUG-32.
   */
  private evalUnless(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 2) {
      return Either.left({ type: 'EvalError', variant: 'SyntaxError', message: "unless requires at least 1 argument: (unless test body...)" });
    }
    const testResult = this.eval(elements[1]!, env);
    if (Either.isLeft(testResult)) return Either.left(testResult.left);
    if (isTruthy(testResult.right)) return Either.right(createNil());
    let result: TLispValue = createNil();
    for (let i = 2; i < elements.length; i++) {
      const r = this.eval(elements[i]!, env);
      if (Either.isLeft(r)) return Either.left(r.left);
      result = r.right;
    }
    return Either.right(result);
  }

  /**
   * Evaluate (return-from name [value]) — throw a FunctionReturn carrying the
   * (evaluated) value, caught at the enclosing function's body boundary.
   * Never returns normally. BUG-32.
   */
  private evalReturnFrom(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 2) {
      return Either.left({ type: 'EvalError', variant: 'SyntaxError', message: "return-from requires a block name: (return-from name [value])" });
    }
    const nameArg = elements[1];
    if (!nameArg || nameArg.type !== "symbol") {
      return Either.left({ type: 'EvalError', variant: 'TypeError', message: "return-from: first argument must be a symbol (block name)", details: { argType: nameArg?.type } });
    }
    const blockName = nameArg.value as string;
    let value: TLispValue = createNil();
    if (elements.length >= 3) {
      const valueResult = this.eval(elements[2]!, env);
      if (Either.isLeft(valueResult)) return Either.left(valueResult.left);
      value = valueResult.right;
    }
    throw new FunctionReturn(blockName, value);
  }

  /**
   * Evaluate unwind-protect (RFC-016 tier 3, asked for by #387; ADR-0333).
   *
   * Syntax: (unwind-protect body-form cleanup-form...)
   *
   * After any exit of body-form — a return, an error (Either.left), a throw
   * (a `return-from`) — the cleanup forms run in order until all have run or
   * one throws: a cleanup that answers an error does not stop the ones after
   * it; a cleanup that throws does.
   *
   * ONE precedence rule when more than one thing fails (errors are values
   * here, a `return-from` is not: both are failures):
   *   1. the body threw: that exception is thrown on, the same object;
   *   2. the body answered an error: that error object is the answer;
   *   3. else the FIRST failure of a cleanup: its error is the answer, or its
   *      exception is thrown on, as it is;
   *   4. else the body's value.
   * So a body error is returned as the same error object, and a body throw is
   * rethrown as the same exception, even if a cleanup fails. A failure that
   * loses this precedence is suppressed silently: a cleanup's error when the
   * body failed, a cleanup's `return-from` when the body failed or an earlier
   * cleanup answered an error. That is the price of the rule — losing the
   * body's failure (the editor's quit signal among them) would be worse.
   * (A condition-case handler cannot do any of this: it is given the message
   * of the error alone.)
   *
   * The body is not in tail position here — a cleanup must run after it — so
   * its tail calls are run before the cleanups; tail-call optimization still
   * holds inside the body.
   *
   * The try/catch is what makes the cleanups run on a throw. Both entry
   * points (`execute`, `executeAsync`) reach this form; its subforms are
   * evaluated synchronously.
   *
   * @param elements - List elements: ['unwind-protect', body-form, cleanup...]
   * @param env - Environment
   * @returns Either with the answer's error or its value
   */
  private evalUnwindProtect(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "unwind-protect requires a body: (unwind-protect body cleanup...)",
        details: { actual: elements.length - 1 }
      });
    }

    // A failure of a cleanup: an error it answered, or the exception it threw.
    type CleanupFailure = { kind: "left"; error: EvalError } | { kind: "throw"; error: unknown };

    let result: Either<EvalError, TLispValue> = Either.right(createNil());
    let bodyThrew = false;
    let bodyException: unknown = undefined;
    try {
      result = this.eval(elements[1]!, env);
    } catch (error) {
      bodyThrew = true;
      bodyException = error;
    }

    let firstFailure: CleanupFailure | undefined = undefined;
    for (const form of elements.slice(2)) {
      try {
        const cleaned = this.eval(form, env);
        if (Either.isLeft(cleaned) && firstFailure === undefined) {
          firstFailure = { kind: "left", error: cleaned.left };
        }
      } catch (error) {
        // A throw ends the cleanups. It is their first failure only when none
        // answered an error before it.
        if (firstFailure === undefined) firstFailure = { kind: "throw", error };
        break;
      }
    }

    if (bodyThrew) throw bodyException;
    if (Either.isLeft(result)) return result;
    if (firstFailure !== undefined) {
      if (firstFailure.kind === "throw") throw firstFailure.error;
      return Either.left(firstFailure.error);
    }
    return result;
  }

  private evalSetBang(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 3) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "set! requires exactly 2 arguments: name and new value",
        details: { expected: 2, actual: elements.length - 1 }
      });
    }

    const nameArg = elements[1]; // Not evaluated
    const valueArg = elements[2]!; // Will be evaluated

    if (!nameArg || nameArg.type !== "symbol") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "set! first argument must be a symbol (variable name)",
        details: { argType: nameArg?.type }
      });
    }

    const varName = nameArg.value as string;

    // Evaluate the new value expression
    const valueResult = this.eval(valueArg, env);
    if (Either.isLeft(valueResult)) {
      return valueResult;
    }

    // Set the variable in the environment
    try {
      env.set(varName, valueResult.right);
      return Either.right(valueResult.right);
    } catch (error) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: `set!: variable '${varName}' is not defined`,
        details: { varName, error: error instanceof Error ? error.message : String(error) }
      });
    }
  }

  /**
   * Evaluate assert-type special form
   * @param elements - List elements (excluding 'assert-type')
   * @param env - Environment
   * @returns Either with error or success
   */
  private evalAssertType(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length < 3) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "assert-type requires exactly 2 arguments: value and type",
        details: { expected: 2, actual: elements.length - 1 }
      });
    }

    const valueArg = elements[1]!;
    const typeExpr = elements[2]!;

    let typeArg: TLispValue;
    if (typeExpr.type === "symbol") {
      typeArg = typeExpr;
    } else {
      const typeResult = this.eval(typeExpr, env);
      if (Either.isLeft(typeResult)) {
        return typeResult;
      }
      typeArg = typeResult.right;
    }

    if (typeArg.type !== "symbol") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "assert-type second argument must be a symbol (type name)",
        details: { argType: typeArg.type }
      });
    }

    // Evaluate the value
    const valueResult = this.eval(valueArg, env);
    if (Either.isLeft(valueResult)) {
      return valueResult;
    }

    const expectedType = typeArg.value as string;
    const actualType = valueResult.right.type;

    if (actualType !== expectedType) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: `Assertion failed: expected type ${expectedType}, but got ${actualType}`,
        details: {
          expected: expectedType,
          actual: actualType,
          value: valueToString(valueResult.right)
        }
      });
    }

    return Either.right(createBoolean(true));
  }

  /**
   * Get test definition by name
   * @param name - Name of the test
   * @returns Test definition or undefined if not found
   */
  getTestDefinition(name: string): { body: TLispValue[], name: string, params: TLispValue, isAsync?: boolean } | undefined {
    return this.testRegistry.get(name);
  }

  /**
   * Clear all test and suite registries
   */
  clearTestRegistries(): void {
    this.testRegistry.clear();
    this.suiteRegistry.clear();
  }

  /**
   * Get all test names
   * @returns Array of test names
   */
  getAllTestNames(): string[] {
    return Array.from(this.testRegistry.keys());
  }

  /**
   * Get suite definition by name
   * @param name - Name of the suite
   * @returns Suite definition or undefined if not found
   */
  getSuiteDefinition(name: string): TestSuite | undefined {
    return this.suiteRegistry.get(name);
  }

  /**
   * Get all suite names
   * @returns Array of suite names
   */
  getAllSuiteNames(): string[] {
    return Array.from(this.suiteRegistry.keys());
  }

  /**
   * Evaluate assert-error special form
   * @param elements - List elements
   * @param env - Environment
   * @returns Either with error or boolean result
   */
  private evalAssertError(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, TLispValue> {
    if (elements.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "assert-error requires exactly 1 argument: form",
        details: { expected: 2, actual: elements.length } // 2 because first element is 'assert-error'
      });
    }

    const form = elements[1]!;

    // Try to evaluate the form
    const result = this.eval(form, env);

    if (Either.isLeft(result)) {
      // Form raised an error as expected - return true
      return Either.right(createBoolean(true));
    } else {
      // Form succeeded when it should have failed - return an error
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: `Expected error but form evaluated successfully to ${valueToString(result.right)}`,
        details: { result: valueToString(result.right) }
      });
    }
  }

  /**
   * Evaluate condition-case special form (Emacs-style error recovery).
   *
   * Syntax: (condition-case var body-form (condition-name (handler-var) handler-body...) ...)
   *
   * Evaluates body-form. If it signals an error (Either.left), finds the first handler clause
   * whose condition-name matches — `error` matches every error, `t` is a synonym for `error` —
   * binds the error message string to handler-var, and evaluates that handler's body. If no
   * handler matches, the error propagates. If body-form succeeds, its value is returned and no
   * handler runs.
   *
   * This is the primitive the self-hosted trt runner uses to catch a failing test and continue
   * to the next one (SPEC-049). It is general-purpose, additive infrastructure modeled on Emacs
   * `condition-case`, not specific to the test framework.
   *
   * @param elements - List elements: ['condition-case', var, body-form, handler-clause...]
   * @param env - Environment
   * @param inTailPosition - Whether the body is in tail position
   * @returns Either with error or the body/handler result
   */
  private evalConditionCase(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    // ['condition-case', var, body-form, handler0, handler1, ...]
    if (elements.length < 4) {
      return Either.left({
        type: 'EvalError',
        variant: 'SyntaxError',
        message: "condition-case requires: var, body-form, and at least one handler clause",
        details: { expected: '>=4', actual: elements.length }
      });
    }

    const bodyForm = elements[2];
    if (!bodyForm) {
      return Either.left({ type: 'EvalError', variant: 'SyntaxError', message: "condition-case missing body form", details: {} });
    }

    const handlerClauses = elements.slice(3);

    // Try the body.
    const bodyResult = this.eval(bodyForm, env);

    if (Either.isRight(bodyResult)) {
      return bodyResult;
    }

    // body failed — find a matching handler.
    const err = bodyResult.left;
    const errorMessage = (err && typeof err === 'object' && 'message' in err)
      ? String((err as { message: unknown }).message)
      : String(err);

    for (const clause of handlerClauses) {
      if (!clause || clause.type !== "list") {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "condition-case handler clause must be a list: (condition-name (var) body...)",
          details: { clauseType: clause?.type }
        });
      }
      const clauseParts = clause.value as TLispValue[];
      // (condition-name (handler-var) handler-body...)
      if (clauseParts.length < 2) {
        return Either.left({
          type: 'EvalError',
          variant: 'SyntaxError',
          message: "condition-case handler clause requires a condition name and a parameter list",
          details: { clauseLength: clauseParts.length }
        });
      }

      const condName = clauseParts[0];
      const params = clauseParts[1];
      const handlerBody = clauseParts.slice(2);

      const isCatchAllT = condName?.type === "boolean" && condName?.value === true;
      if (!condName || (!isCatchAllT && condName.type !== "symbol" && condName.type !== "string")) {
        return Either.left({
          type: 'EvalError', variant: 'SyntaxError',
          message: "condition-case condition name must be a symbol or string",
          details: { condType: condName?.type }
        });
      }
      const condValue = isCatchAllT ? "t" : String(condName.value);

      // `error` and `t` are universal — they match any error. Otherwise exact match (future:
      // typed conditions). This is intentionally simple for now.
      const matches = condValue === "error" || condValue === "t";
      if (!matches) continue;

      // Bind the error message to the handler var, in a child environment.
      const handlerEnv = new TLispEnvironmentImpl(env);
      if (params && params.type === "list") {
        const paramList = params.value as TLispValue[];
        for (const p of paramList) {
          if (p && p.type === "symbol") {
            handlerEnv.define(p.value as string, createString(errorMessage));
          }
        }
      }

      // Evaluate each handler body expression; return the last.
      let last: Either<EvalError, EvalResult> = Either.right(createNil());
      for (const expr of handlerBody) {
        last = this.eval(expr, handlerEnv);
        if (Either.isLeft(last)) {
          return last; // handler itself errored — propagate
        }
      }
      return last;
    }

    // No handler matched — propagate the original error.
    return bodyResult;
  }

  /**
   * Evaluate progn special form (US-1.7.1)
   * Evaluates each expression in sequence and returns the value of the last one
   * @param elements - List elements (excluding 'progn')
   * @param env - Environment
   * @param inTailPosition - Whether this evaluation is in tail position
   * @returns Either with error or result of last expression
   */
  private evalProgn(elements: TLispValue[], env: TLispEnvironment, inTailPosition: boolean = false): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (accepts any body).
    const shape = validateProgn(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    // progn takes any number of arguments, evaluates them sequentially
    // and returns the value of the last expression
    const bodyExprs = shape.right.body;

    if (bodyExprs.length === 0) {
      return Either.right(createNil());
    }

    // Evaluate all expressions sequentially
    let lastResult: Either<EvalError, EvalResult> = Either.right(createNil());

    for (let i = 0; i < bodyExprs.length; i++) {
      const expr = bodyExprs[i]!;

      // Last expression is in tail position
      const isInTailPosition = inTailPosition && (i === bodyExprs.length - 1);
      lastResult = this.evalInternal(expr, env, isInTailPosition);

      if (Either.isLeft(lastResult)) {
        return this.captureAtSyncVisit(lastResult, expr, env);
      }
    }

    return lastResult;
  }

  private evalWhile(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateWhile(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const { test: testExpr, body: bodyExprs } = shape.right;
    const MAX_ITERATIONS = 100000;
    let iterations = 0;
    let lastResult: Either<EvalError, EvalResult> = Either.right(createNil());

    while (true) {
      if (iterations++ >= MAX_ITERATIONS) {
        return Either.left({ type: 'EvalError', variant: 'RuntimeError', message: "while loop exceeded maximum iterations", details: {} });
      }
      const testResult = this.eval(testExpr, env);
      if (Either.isLeft(testResult)) return testResult;
      if (!isTruthy(testResult.right)) break;

      for (const bodyExpr of bodyExprs) {
        lastResult = this.eval(bodyExpr!, env);
        if (Either.isLeft(lastResult)) return lastResult;
      }
    }
    return lastResult;
  }

  private async evalWhileAsync(elements: TLispValue[], env: TLispEnvironment, context: EvalContext): Promise<Either<EvalError, EvalResult>> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (sync + async).
    const shape = validateWhile(elements);
    if (Either.isLeft(shape)) return Promise.resolve(Either.left(shape.left));
    const { test: testExpr, body: bodyExprs } = shape.right;
    const MAX_ITERATIONS = 100000;
    let iterations = 0;
    let lastResult: Either<EvalError, EvalResult> = Either.right(createNil());

    while (true) {
      if (iterations++ >= MAX_ITERATIONS) {
        return Either.left({ type: 'EvalError', variant: 'RuntimeError', message: "while loop exceeded maximum iterations", details: {} });
      }
      const testResult = await this.evalAsync(testExpr, env, context);
      if (Either.isLeft(testResult)) return testResult;
      const resolved = await awaitIfPromise(testResult.right);
      if (Either.isLeft(resolved)) return Either.left(resolved.left as EvalError);
      if (!isTruthy(resolved.right)) break;

      for (const bodyExpr of bodyExprs) {
        lastResult = await this.evalAsync(bodyExpr!, env, context);
        if (Either.isLeft(lastResult)) return lastResult;
      }
    }
    return lastResult;
  }

  /**
   * Evaluate (dolist (var list) body...) special form.
   * Iterates over list, binding each element to var, evaluating body forms.
   * Returns nil.
   */
  private evalDolist(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator.
    const shape = validateDolist(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const { varName, listExpr, body: bodyExprs } = shape.right;

    // Evaluate the list expression
    const listResult = this.eval(listExpr, env);
    if (Either.isLeft(listResult)) return listResult;

    const listValue = listResult.right;
    if (listValue.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "dolist requires a list to iterate over",
        details: { actual: listValue.type }
      });
    }

    const items = listValue.value as TLispValue[];
    const childEnv = new TLispEnvironmentImpl(env);
    const varStr = varName.value as string;

    for (const item of items) {
      childEnv.define(varStr, item);
      for (const bodyExpr of bodyExprs) {
        const bodyResult = this.eval(bodyExpr!, childEnv);
        if (Either.isLeft(bodyResult)) return bodyResult;
      }
    }

    return Either.right(createNil());
  }

  /**
   * Evaluate (and expr1 expr2 ...) with short-circuit evaluation.
   * Returns the first falsy value, or the last value if all are truthy.
   * and/or are not in tail position, so we resolve any EvalResult to TLispValue.
   */
  private evalAnd(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (accepts any body).
    const shape = validateAnd(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const exprs = shape.right.body;
    if (exprs.length === 0) return Either.right(createBoolean(true));

    let lastValue: TLispValue = createBoolean(true);
    for (const expr of exprs) {
      const result = this.eval(expr, env);
      if (Either.isLeft(result)) return result;
      const resolved = result.right as TLispValue;
      if (!isTruthy(resolved)) return Either.right(resolved);
      lastValue = resolved;
    }
    return Either.right(lastValue);
  }

  /**
   * Evaluate (or expr1 expr2 ...) with short-circuit evaluation.
   * Returns the first truthy value, or the last value if all are falsy.
   */
  private evalOr(elements: TLispValue[], env: TLispEnvironment): Either<EvalError, EvalResult> {
    // CHORE-44 Change 4 AC4.1: shared form-shape validator (accepts any body).
    const shape = validateOr(elements);
    if (Either.isLeft(shape)) return Either.left(shape.left);
    const exprs = shape.right.body;
    if (exprs.length === 0) return Either.right(createNil());

    let lastValue: TLispValue = createNil();
    for (const expr of exprs) {
      const result = this.eval(expr, env);
      if (Either.isLeft(result)) return result;
      const resolved = result.right as TLispValue;
      if (isTruthy(resolved)) return Either.right(resolved);
      lastValue = resolved;
    }
    return Either.right(lastValue);
  }

  private async evalPrognAsync(
    elements: TLispValue[],
    env: TLispEnvironment,
    context: EvalContext,
    inTailPosition: boolean = false
  ): Promise<Either<EvalError, EvalResult>> {
    const bodyExprs = elements.slice(1);

    if (bodyExprs.length === 0) {
      return Either.right(createNil());
    }

    let lastResult: Either<EvalError, EvalResult> = Either.right(createNil());

    for (let i = 0; i < bodyExprs.length; i++) {
      const expr = bodyExprs[i]!;
      const isInTailPosition = inTailPosition && (i === bodyExprs.length - 1);
      lastResult = await this.evalInternalAsync(expr, env, context, isInTailPosition);
      if (Either.isLeft(lastResult)) {
        return this.captureAtVisit(lastResult, expr, env, context);
      }

      if (i < bodyExprs.length - 1) {
        if (isTailCall(lastResult.right)) {
          return lastResult;
        }
        const resolved = await awaitIfPromise(lastResult.right);
        if (Either.isLeft(resolved)) {
          return Either.left(resolved.left as EvalError);
        }
      }
    }

    if (Either.isLeft(lastResult)) {
      return lastResult;
    }
    if (isTailCall(lastResult.right)) {
      return lastResult;
    }
    const resolved = await awaitIfPromise(lastResult.right);
    if (Either.isLeft(resolved)) {
      return Either.left(resolved.left as EvalError);
    }
    return Either.right(resolved.right);
  }
}

/**
 * Create evaluator with built-in functions
 * @returns Evaluator with standard library
 */
export const createEvaluatorWithBuiltins = (moduleRegistry?: ModuleRegistry): { evaluator: TLispEvaluator; builtinsEnv: TLispEnvironment; env: TLispEnvironment } => {
  const evaluator = new TLispEvaluator();
  // builtinsEnv holds stdlib + editor primitives
  const builtinsEnv = new TLispEnvironmentImpl();
  // Register all builtins into builtinsEnv using the existing code pattern
  // env here IS builtinsEnv — all the env.define() calls below register builtins
  const env = builtinsEnv;
  
  // Arithmetic functions
  env.define("+", createFunction((args: TLispValue[]) => {
    let sum = 0;
    for (const arg of args) {
      if (arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "+ requires numeric arguments",
          details: { argType: arg.type }
        });
      }
      sum += arg.value as number;
    }
    return Either.right(createNumber(sum));
  }, "+"));

  env.define("-", createFunction((args: TLispValue[]) => {
    if (args.length === 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "- requires at least 1 argument",
        details: { actual: args.length }
      });
    }
    const firstArg = args[0];
    if (!firstArg || firstArg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "- requires numeric arguments",
        details: { firstArgType: firstArg?.type }
      });
    }

    let result = firstArg.value as number;
    if (args.length === 1) {
      return Either.right(createNumber(-result));
    }

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (!arg || arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "- requires numeric arguments",
          details: { argIndex: i, argType: arg?.type }
        });
      }
      result -= arg.value as number;
    }
    return Either.right(createNumber(result));
  }, "-"));

  env.define("*", createFunction((args: TLispValue[]) => {
    let product = 1;
    for (const arg of args) {
      if (arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "* requires numeric arguments",
          details: { argType: arg.type }
        });
      }
      product *= arg.value as number;
    }
    return Either.right(createNumber(product));
  }, "*"));

  env.define("/", createFunction((args: TLispValue[]) => {
    if (args.length === 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "/ requires at least 1 argument",
        details: { actual: args.length }
      });
    }
    const firstArg = args[0];
    if (!firstArg || firstArg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "/ requires numeric arguments",
        details: { firstArgType: firstArg?.type }
      });
    }

    let result = firstArg.value as number;
    if (args.length === 1) {
      return Either.right(createNumber(1 / result));
    }

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (!arg || arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "/ requires numeric arguments",
          details: { argIndex: i, argType: arg?.type }
        });
      }
      const divisor = arg.value as number;
      if (divisor === 0) {
        return Either.left({
          type: 'EvalError',
          variant: 'ArithmeticError',
          message: "Division by zero",
          details: { divisor }
        });
      }
      result /= divisor;
    }
    return Either.right(createNumber(result));
  }, "/"));
  
  // Comparison functions
  env.define("=", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "= requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "= missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== b.type) {
      return Either.right(createBoolean(false));
    }

    return Either.right(createBoolean(a.value === b.value));
  }, "="));

  env.define("equal", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "equal requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const stringify = (value: TLispValue): string => {
      if (value.type === "list") {
        return `(${(value.value as TLispValue[]).map(stringify).join(" ")})`;
      }
      if (value.type === "hashmap") {
        return JSON.stringify(Array.from((value.value as Map<string, TLispValue>).entries()).map(([k, v]) => [k, stringify(v)]));
      }
      return `${value.type}:${String(value.value)}`;
    };

    return Either.right(createBoolean(stringify(args[0]!) === stringify(args[1]!)));
  }, "equal"));

  env.define("<", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "< requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "< missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== "number" || b.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "< requires numeric arguments",
        details: { aType: a.type, bType: b.type }
      });
    }

    return Either.right(createBoolean((a.value as number) < (b.value as number)));
  }, "<"));

  env.define(">", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "> requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "> missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== "number" || b.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "> requires numeric arguments",
        details: { aType: a.type, bType: b.type }
      });
    }

    return Either.right(createBoolean((a.value as number) > (b.value as number)));
  }, ">"));

  env.define(">=", createFunction((args: TLispValue[]) => {
    if (args.length !== 2 || args[0]?.type !== "number" || args[1]?.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: ">= requires exactly 2 numeric arguments",
        details: { actual: args.length }
      });
    }
    return Either.right(createBoolean((args[0].value as number) >= (args[1].value as number)));
  }, ">="));

  env.define("<=", createFunction((args: TLispValue[]) => {
    if (args.length !== 2 || args[0]?.type !== "number" || args[1]?.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "<= requires exactly 2 numeric arguments",
        details: { actual: args.length }
      });
    }
    return Either.right(createBoolean((args[0].value as number) <= (args[1].value as number)));
  }, "<="));
  
  // List functions
  env.define("cons", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "cons requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const elem = args[0];
    const list = args[1];

    if (!elem || !list) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "cons missing arguments",
        details: { hasElem: !!elem, hasList: !!list }
      });
    }

    if (list.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "cons requires second argument to be a list",
        details: { listType: list.type }
      });
    }

    const listElements = list.value as TLispValue[];
    return Either.right(createList([elem, ...listElements]));
  }, "cons"));

  env.define("car", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "car requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const list = args[0];
    if (!list) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "car missing argument",
        details: { args }
      });
    }

    if (list.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "car requires a list argument",
        details: { listType: list.type }
      });
    }

    const listElements = list.value as TLispValue[];
    if (listElements.length === 0) {
      return Either.right(createNil());
    }

    const first = listElements[0];
    if (!first) {
      return Either.right(createNil());
    }

    return Either.right(first);
  }, "car"));

  env.define("cdr", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "cdr requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const list = args[0];
    if (!list) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "cdr missing argument",
        details: { args }
      });
    }

    if (list.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "cdr requires a list argument",
        details: { listType: list.type }
      });
    }

    const listElements = list.value as TLispValue[];
    if (listElements.length === 0) {
      return Either.right(createList([]));
    }

    return Either.right(createList(listElements.slice(1)));
  }, "cdr"));

  // List constructor
  env.define("list", createFunction((args: TLispValue[]) => {
    return Either.right(createList(args));
  }, "list"));

  // Predicate functions
  env.define("null", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "null requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "null missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(isNil(arg) || (arg.type === "list" && (arg.value as TLispValue[]).length === 0)));
  }, "null"));

  env.define("atom", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "atom requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "atom missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type !== "list"));
  }, "atom"));

  env.define("eq", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "eq requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "eq missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    // eq: identity comparison. Primitives (number, string, boolean, nil, symbol)
    // compare by type + value; lists/functions/other complex types use reference
    // equality (same object in memory). Symbols compare by name since T-Lisp
    // doesn't intern them (#128).
    const sameType = a.type === b.type;
    const sameValue = sameType && (
      a.type === "nil" ? true :
      a.type === "number" || a.type === "string" || a.type === "boolean" || a.type === "symbol"
        ? a.value === b.value
        : a === b
    );
    return Either.right(createBoolean(sameValue));
  }, "eq"));
  
  // ============================================================================
  // STANDARD LIBRARY FUNCTIONS
  // ============================================================================
  
  // String functions
  env.define("length", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "length requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "length missing argument",
        details: { args }
      });
    }

    if (arg.type === "string") {
      return Either.right(createNumber((arg.value as string).length));
    } else if (arg.type === "list") {
      return Either.right(createNumber((arg.value as TLispValue[]).length));
    } else {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "length requires string or list argument",
        details: { argType: arg.type }
      });
    }
  }, "length"));

  env.define("substring", createFunction((args: TLispValue[]) => {
    if (args.length < 2 || args.length > 3) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "substring requires 2-3 arguments: string, start, [end]",
        details: { expected: '2-3', actual: args.length }
      });
    }

    const str = args[0];
    const start = args[1];
    const end = args[2];

    if (!str || !start) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "substring missing arguments",
        details: { hasStr: !!str, hasStart: !!start }
      });
    }

    if (str.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "substring first argument must be a string",
        details: { strType: str.type }
      });
    }

    if (start.type !== "number" || (end && end.type !== "number")) {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "substring start and end must be numbers",
        details: { startType: start.type, endType: end?.type }
      });
    }

    const s = str.value as string;
    const startIdx = start.value as number;
    const endIdx = end ? end.value as number : s.length;

    return Either.right(createString(s.substring(startIdx, endIdx)));
  }, "substring"));

  env.define("string-append", createFunction((args: TLispValue[]) => {
    let result = "";
    for (const arg of args) {
      if (arg.type !== "string") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "string-append requires string arguments",
          details: { argType: arg.type }
        });
      }
      result += arg.value as string;
    }
    return Either.right(createString(result));
  }, "string-append"));

  env.define("concat", createFunction((args: TLispValue[]) => {
    let result = "";
    for (const arg of args) {
      if (arg.type === "nil") continue;
      result += String(arg.value);
    }
    return Either.right(createString(result));
  }, "concat"));

  env.define("string=", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string= requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string= missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== "string" || b.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "string= requires string arguments",
        details: { aType: a.type, bType: b.type }
      });
    }

    return Either.right(createBoolean(a.value === b.value));
  }, "string="));

  env.define("string<", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string< requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string< missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== "string" || b.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "string< requires string arguments",
        details: { aType: a.type, bType: b.type }
      });
    }

    return Either.right(createBoolean((a.value as string) < (b.value as string)));
  }, "string<"));

  env.define("string>", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string> requires exactly 2 arguments",
        details: { expected: 2, actual: args.length }
      });
    }

    const a = args[0];
    const b = args[1];

    if (!a || !b) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string> missing arguments",
        details: { hasA: !!a, hasB: !!b }
      });
    }

    if (a.type !== "string" || b.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "string> requires string arguments",
        details: { aType: a.type, bType: b.type }
      });
    }

    return Either.right(createBoolean((a.value as string) > (b.value as string)));
  }, "string>"));

  env.define("string-upcase", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string-upcase requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string-upcase missing argument",
        details: { args }
      });
    }

    if (arg.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "string-upcase requires string argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createString((arg.value as string).toUpperCase()));
  }, "string-upcase"));

  env.define("string-downcase", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string-downcase requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "string-downcase missing argument",
        details: { args }
      });
    }

    if (arg.type !== "string") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "string-downcase requires string argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createString((arg.value as string).toLowerCase()));
  }, "string-downcase"));
  
  // Advanced list functions
  env.define("append", createFunction((args: TLispValue[]) => {
    const result: TLispValue[] = [];
    for (const arg of args) {
      if (arg.type !== "list") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "append requires list arguments",
          details: { argType: arg.type }
        });
      }
      result.push(...(arg.value as TLispValue[]));
    }
    return Either.right(createList(result));
  }, "append"));

  env.define("reverse", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "reverse requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "reverse missing argument",
        details: { args }
      });
    }

    if (arg.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "reverse requires list argument",
        details: { argType: arg.type }
      });
    }

    const list = arg.value as TLispValue[];
    return Either.right(createList([...list].reverse()));
  }, "reverse"));

  env.define("nth", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "nth requires exactly 2 arguments: index, list",
        details: { expected: 2, actual: args.length }
      });
    }

    const index = args[0];
    const list = args[1];

    if (!index || !list) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "nth missing arguments",
        details: { hasIndex: !!index, hasList: !!list }
      });
    }

    if (index.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "nth index must be a number",
        details: { indexType: index.type }
      });
    }

    if (list.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "nth second argument must be a list",
        details: { listType: list.type }
      });
    }

    const idx = index.value as number;
    const elements = list.value as TLispValue[];

    if (idx < 0 || idx >= elements.length) {
      return Either.right(createNil());
    }

    const element = elements[idx];
    return Either.right(element || createNil());
  }, "nth"));

  env.define("last", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "last requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "last missing argument",
        details: { args }
      });
    }

    if (arg.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "last requires list argument",
        details: { argType: arg.type }
      });
    }

    const list = arg.value as TLispValue[];
    if (list.length === 0) {
      return Either.right(createNil());
    }

    const lastElement = list[list.length - 1];
    return Either.right(lastElement || createNil());
  }, "last"));

  env.define("member", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "member requires exactly 2 arguments: item, list",
        details: { expected: 2, actual: args.length }
      });
    }

    const item = args[0];
    const list = args[1];

    if (!item || !list) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "member missing arguments",
        details: { hasItem: !!item, hasList: !!list }
      });
    }

    if (list.type !== "list") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "member second argument must be a list",
        details: { listType: list.type }
      });
    }

    const elements = list.value as TLispValue[];
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i];
      if (element && element.type === item.type && element.value === item.value) {
        return Either.right(createList(elements.slice(i)));
      }
    }

    return Either.right(createNil());
  }, "member"));
  
  // Type predicates
  env.define("numberp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "numberp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "numberp missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type === "number"));
  }, "numberp"));

  env.define("stringp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "stringp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "stringp missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type === "string"));
  }, "stringp"));

  env.define("symbolp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "symbolp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "symbolp missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type === "symbol"));
  }, "symbolp"));

  env.define("listp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "listp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "listp missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type === "list"));
  }, "listp"));

  env.define("functionp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "functionp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "functionp missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(arg.type === "function"));
  }, "functionp"));

  env.define("zerop", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "zerop requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "zerop missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "zerop requires number argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createBoolean(arg.value === 0));
  }, "zerop"));

  env.define("evenp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "evenp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "evenp missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "evenp requires number argument",
        details: { argType: arg.type }
      });
    }

    const num = arg.value as number;
    return Either.right(createBoolean(Math.floor(num) === num && num % 2 === 0));
  }, "evenp"));

  env.define("oddp", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "oddp requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "oddp missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "oddp requires number argument",
        details: { argType: arg.type }
      });
    }

    const num = arg.value as number;
    return Either.right(createBoolean(Math.floor(num) === num && num % 2 !== 0));
  }, "oddp"));

  // Mathematical functions
  env.define("abs", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "abs requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "abs missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "abs requires number argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createNumber(Math.abs(arg.value as number)));
  }, "abs"));

  env.define("min", createFunction((args: TLispValue[]) => {
    if (args.length === 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "min requires at least 1 argument",
        details: { actual: args.length }
      });
    }

    let min = Number.POSITIVE_INFINITY;
    for (const arg of args) {
      if (arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "min requires numeric arguments",
          details: { argType: arg.type }
        });
      }
      const num = arg.value as number;
      if (num < min) {
        min = num;
      }
    }

    return Either.right(createNumber(min));
  }, "min"));

  env.define("max", createFunction((args: TLispValue[]) => {
    if (args.length === 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "max requires at least 1 argument",
        details: { actual: args.length }
      });
    }

    let max = Number.NEGATIVE_INFINITY;
    for (const arg of args) {
      if (arg.type !== "number") {
        return Either.left({
          type: 'EvalError',
          variant: 'TypeError',
          message: "max requires numeric arguments",
          details: { argType: arg.type }
        });
      }
      const num = arg.value as number;
      if (num > max) {
        max = num;
      }
    }

    return Either.right(createNumber(max));
  }, "max"));

  env.define("sqrt", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "sqrt requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "sqrt missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "sqrt requires number argument",
        details: { argType: arg.type }
      });
    }

    const num = arg.value as number;
    if (num < 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'ArithmeticError',
        message: "sqrt of negative number",
        details: { number: num }
      });
    }

    return Either.right(createNumber(Math.sqrt(num)));
  }, "sqrt"));

  env.define("expt", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "expt requires exactly 2 arguments: base, exponent",
        details: { expected: 2, actual: args.length }
      });
    }

    const base = args[0];
    const exponent = args[1];

    if (!base || !exponent) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "expt missing arguments",
        details: { hasBase: !!base, hasExponent: !!exponent }
      });
    }

    if (base.type !== "number" || exponent.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "expt requires numeric arguments",
        details: { baseType: base.type, exponentType: exponent.type }
      });
    }

    return Either.right(createNumber(Math.pow(base.value as number, exponent.value as number)));
  }, "expt"));

  env.define("mod", createFunction((args: TLispValue[]) => {
    if (args.length !== 2) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "mod requires exactly 2 arguments: dividend, divisor",
        details: { expected: 2, actual: args.length }
      });
    }

    const dividend = args[0];
    const divisor = args[1];

    if (!dividend || !divisor) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "mod missing arguments",
        details: { hasDividend: !!dividend, hasDivisor: !!divisor }
      });
    }

    if (dividend.type !== "number" || divisor.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "mod requires numeric arguments",
        details: { dividendType: dividend.type, divisorType: divisor.type }
      });
    }

    const divisorNum = divisor.value as number;
    if (divisorNum === 0) {
      return Either.left({
        type: 'EvalError',
        variant: 'ArithmeticError',
        message: "mod by zero",
        details: { divisor: divisorNum }
      });
    }

    return Either.right(createNumber((dividend.value as number) % divisorNum));
  }, "mod"));

  env.define("floor", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "floor requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "floor missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "floor requires number argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createNumber(Math.floor(arg.value as number)));
  }, "floor"));

  env.define("ceiling", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "ceiling requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "ceiling missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "ceiling requires number argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createNumber(Math.ceil(arg.value as number)));
  }, "ceiling"));

  env.define("round", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "round requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "round missing argument",
        details: { args }
      });
    }

    if (arg.type !== "number") {
      return Either.left({
        type: 'EvalError',
        variant: 'TypeError',
        message: "round requires number argument",
        details: { argType: arg.type }
      });
    }

    return Either.right(createNumber(Math.round(arg.value as number)));
  }, "round"));
  
  // Logical functions
  env.define("not", createFunction((args: TLispValue[]) => {
    if (args.length !== 1) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "not requires exactly 1 argument",
        details: { expected: 1, actual: args.length }
      });
    }

    const arg = args[0];
    if (!arg) {
      return Either.left({
        type: 'EvalError',
        variant: 'RuntimeError',
        message: "not missing argument",
        details: { args }
      });
    }

    return Either.right(createBoolean(!isTruthy(arg)));
  }, "not"));

  // Note: and/or are now special forms (short-circuit evaluation), not functions.
  // They are handled in evalList via evalAnd/evalOr.

  // I/O functions
  env.define("print", createFunction((args: TLispValue[]) => {
    const output = args.map(arg => {
      if (arg.type === "string") {
        return arg.value as string;
      } else if (arg.type === "number") {
        return (arg.value as number).toString();
      } else if (arg.type === "boolean") {
        return (arg.value as boolean) ? "t" : "nil";
      } else if (arg.type === "nil") {
        return "nil";
      } else if (arg.type === "symbol") {
        return arg.value as string;
      } else if (arg.type === "list") {
        const elements = arg.value as TLispValue[];
        const elementStrings = elements.map(el => {
          if (el.type === "string") return `"${el.value}"`;
          if (el.type === "number") return (el.value as number).toString();
          if (el.type === "boolean") return (el.value as boolean) ? "t" : "nil";
          if (el.type === "nil") return "nil";
          if (el.type === "symbol") return el.value as string;
          return "[complex]";
        });
        return `(${elementStrings.join(" ")})`;
      } else {
        return "[function]";
      }
    }).join(" ");

    console.log(output);
    return Either.right(createNil());
  }, "print"));

  // Create the user's globalEnv as an empty child of builtinsEnv
  const globalEnv = new TLispEnvironmentImpl(builtinsEnv);

  // Register standard library functions into builtinsEnv
  const interpreterMock = {
    defineBuiltin: (name: string, fn: any) => {
      builtinsEnv.define(name, createFunction(fn, name));
    },
    defineAsyncBuiltin: (name: string, fn: any, asyncFn: any) => {
      builtinsEnv.define(name, createFunction(fn, name, asyncFn));
    },
    globalEnv, // User globalEnv — test envs chain up to see both globalEnv and builtinsEnv
    eval: (expr: TLispValue, evalEnv: TLispEnvironment = globalEnv) => evaluator.eval(expr, evalEnv),
    evalAsync: (expr: TLispValue, evalEnv: TLispEnvironment = globalEnv) => evaluator.evalAsync(expr, evalEnv),
    execute: (source: string, evalEnv: TLispEnvironment = globalEnv) => {
      const parser = new TLispParser();
      const result = parser.parse(source);
      if (Either.isLeft(result)) {
        return result;
      }
      return evaluator.eval(result.right, evalEnv);
    },
    getTestDefinition: (name: string) => evaluator.getTestDefinition(name),
    getAllTestNames: () => evaluator.getAllTestNames(),
    getSuiteDefinition: (name: string) => evaluator.getSuiteDefinition(name),
    getAllSuiteNames: () => evaluator.getAllSuiteNames(),
    // RFC-043, Phase 1: the standard library puts the frame of a function
    // that a higher-order builtin calls on the stack of the evaluation.
    getDebugState: () => evaluator.getDebugState(),
    moduleRegistry
  } as any;
  registerStdlibFunctions(interpreterMock as any);


  return { evaluator, builtinsEnv, env: globalEnv };
};
