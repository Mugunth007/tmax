/**
 * @file interpreter.ts
 * @description T-Lisp interpreter implementation
 */

import type { TLispInterpreter, TLispEnvironment, TLispValue, TLispFunctionImpl, TLispFunctionImplAsync, EvalError } from "./types.ts";
import { createEvalContext } from "./async.ts";
import type { EvalError as EvalErrorType } from "../error/types.ts";
import { TLispParser, type ParsedForm, type ParseError } from "./parser.ts";
import { TLispEvaluator, createEvaluatorWithBuiltins, FunctionReturn } from "./evaluator.ts";
import { createFunction, createNil } from "./values.ts";
import { Either } from "../utils/task-either.ts";
import { ModuleRegistry } from "./module-registry.ts";
import type { CoverageState } from "./coverage-state.ts";
import { createDiagnostic, diagnosticToJSON } from "./diagnostics.ts";
import { revisionOf, type SourceRevision } from "./source-identity.ts";
import { currentScope, type EvaluationScope } from "./evaluation-scope.ts";
import { renderDiagnostic } from "./diagnostic-renderer.ts";

/**
 * #234 (SPEC-234): parse is a fixed ~4–9µs of every execute() dispatch, and
 * command dispatch (keybinding bodies, M-x expressions) re-executes the same
 * strings on every key press. Successful parses are cached per interpreter,
 * LRU-bounded so unbounded user evals can't grow it.
 */
const PARSE_CACHE_MAX = 256;

/**
 * T-Lisp interpreter implementation
 * Complete implementation with parser, evaluator, and standard library
 */
export class TLispInterpreterImpl implements TLispInterpreter {
  public globalEnv: TLispEnvironment;
  public builtinsEnv: TLispEnvironment;
  public moduleRegistry: ModuleRegistry;
  private parser: TLispParser;
  private evaluator: TLispEvaluator;
  private parseCache = new Map<string, ParsedForm[]>();

  /**
   * Create a new T-Lisp interpreter
   */
  constructor() {
    this.parser = new TLispParser();
    this.moduleRegistry = new ModuleRegistry();
    const { evaluator, builtinsEnv, env } = createEvaluatorWithBuiltins(this.moduleRegistry);
    this.evaluator = evaluator;
    this.builtinsEnv = builtinsEnv;
    this.globalEnv = env;
    evaluator.setModuleRegistry(this.moduleRegistry);
    evaluator.setBuiltinsEnv(builtinsEnv);
    this.registerDebugBuiltins();
  }

  /**
   * Get the evaluator's debug state
   */
  getDebugState() {
    return this.evaluator.getDebugState();
  }

  private registerDebugBuiltins(): void {
    const debugState = this.evaluator.getDebugState();

    this.defineBuiltin("trace", (args) => {
      if (args.length !== 1 || (args[0]?.type !== "symbol" && args[0]?.type !== "string")) {
        return Either.left({ type: 'EvalError', variant: 'TypeError', message: "trace requires a symbol or string name" });
      }
      const name = args[0].value as string;
      debugState.traceFunction(name);
      return Either.right({ type: 'string', value: `trace enabled: ${name}` });
    });

    this.defineBuiltin("untrace", (args) => {
      if (args.length !== 1 || (args[0]?.type !== "symbol" && args[0]?.type !== "string")) {
        return Either.left({ type: 'EvalError', variant: 'TypeError', message: "untrace requires a symbol or string name" });
      }
      const name = args[0].value as string;
      debugState.untraceFunction(name);
      return Either.right({ type: 'string', value: `trace disabled: ${name}` });
    });

    this.defineBuiltin("trace-list", (args) => {
      const names = debugState.getTracedFunctions();
      return Either.right({
        type: 'list',
        value: names.map(n => ({ type: 'string', value: n })),
      });
    });

    this.defineBuiltin("tlisp-last-error", (args) => {
      const d = debugState.getLastDiagnostic();
      if (!d) return Either.right(createNil());
      return Either.right({ type: 'string', value: renderDiagnostic(d) });
    });

    this.defineBuiltin("tlisp-last-error-json", (args) => {
      const d = debugState.getLastDiagnostic();
      if (!d) return Either.right(createNil());
      const json = diagnosticToJSON(d);
      const entries = Object.entries(json).map(([k, v]) => ({
        type: 'list' as const,
        value: [
          { type: 'string' as const, value: k },
          typeof v === 'string' ? { type: 'string' as const, value: v } : { type: 'string' as const, value: JSON.stringify(v) },
        ],
      }));
      return Either.right({ type: 'list', value: entries });
    });

    // RFC-043, Phase 1, item 9: the latest report of an owner, for the command
    // `debugger-last-error`.
    this.defineBuiltin("debugger-last-report", (args) => {
      const owner = args[0];
      if (!owner || owner.type !== "string") {
        return Either.left({ type: 'EvalError', variant: 'TypeError', message: 'debugger-last-report requires the ID of a frame' });
      }
      return Either.right(debugState.getLastOwnerReport(owner.value as string) ?? createNil());
    });

    // RFC-043, Phase 1, item 12: the frame that runs the command, for
    // `debugger-last-error`, which opens the report of its own frame.
    this.defineBuiltin("debugger-frame-id", () => {
      const owner = currentScope()?.owner;
      return Either.right(owner ? { type: 'string', value: owner } : createNil());
    });

    // RFC-043, Phase 1, item 11: the exact text of a revision that a report
    // refers to, so that a location opens at the revision that was retained.
    this.defineBuiltin("debugger-revision-text", (args) => {
      const handle = args[0];
      if (!handle || handle.type !== "string") {
        return Either.left({ type: 'EvalError', variant: 'TypeError', message: 'debugger-revision-text requires the handle of a revision' });
      }
      const text = debugState.textOfRevision(handle.value as string);
      return Either.right(text === null ? createNil() : { type: 'string', value: text });
    });

    // RFC-043, Phase 1, item 10: the stack of the latest error, read from its
    // snapshot. The evaluation of this builtin has its own stack, and that
    // one is empty.
    this.defineBuiltin("tlisp-backtrace", () => {
      const snapshot = debugState.getLastSnapshot();
      if (!snapshot) return Either.right(createNil());
      // The frame nearest the error is the first row.
      const frames = snapshot.frames.map((frame, index) => {
        const call = frame.call;
        const where = call
          ? ` at ${call.source?.identity.module ?? call.file ?? "<unknown>"}:${call.line + 1}:${call.column + 1}`
          : " (no source)";
        return { type: 'string', value: `${snapshot.frames.length - index}: ${frame.name}${where}` };
      }).reverse();
      return Either.right({ type: 'list', value: frames });
    });
  }

  /**
   * Parse T-Lisp source code
   * @param source - Source code to parse
   * @returns Parsed T-Lisp value
   */
  parse(source: string): TLispValue {
    const result = this.parser.parse(source);
    if ('left' in result) {
      throw new Error(`Parse error: ${result.left.message}`);
    }
    return result.right;
  }

  /**
   * Evaluate T-Lisp expression
   * @param expr - Expression to evaluate
   * @param env - Environment for evaluation
   * @returns Evaluated result
   */
  eval(expr: TLispValue, env?: TLispEnvironment): Either<EvalError, TLispValue> {
    const evalEnv = env || this.globalEnv;
    return this.evaluator.eval(expr, evalEnv);
  }

  async evalAsync(expr: TLispValue, env?: TLispEnvironment): Promise<Either<EvalError, TLispValue>> {
    const evalEnv = env || this.globalEnv;
    return this.evaluator.evalAsync(expr, evalEnv, createEvalContext());
  }

  /**
   * parseProgram with the parse cache (#234 / SPEC-234). Keyed by
   * sourceName + source so identical dispatch strings skip re-parsing.
   * Cache safety: only the UNEXPANDED parse is cached (macro expansion
   * happens at eval, so macro redefinitions take effect on the next
   * dispatch), and sharing parsed AST nodes is safe because nothing in
   * T-Lisp mutates parsed values in place (evaluator builds fresh values;
   * no rplaca/vector-set-style primitives exist). Syntax errors and empty
   * programs are never cached.
   */
  private parseProgramCached(source: string, revision: SourceRevision): Either<ParseError, ParsedForm[]> {
    const key = `${revision.identity.origin}\0${revision.identity.module}\0${source}`;
    const hit = this.parseCache.get(key);
    if (hit !== undefined) {
      // LRU refresh: re-insert so Map insertion order tracks recency.
      this.parseCache.delete(key);
      this.parseCache.set(key, hit);
      return Either.right(hit);
    }
    // The spans of the forms name the revision of their first parse. A later
    // evaluation of the same text shares them: the text is the same.
    const result = this.parser.parseProgram(source, revision.identity.module, revision);
    if (Either.isLeft(result) || result.right.length === 0) {
      return result;
    }
    this.parseCache.set(key, result.right);
    if (this.parseCache.size > PARSE_CACHE_MAX) {
      const oldest = this.parseCache.keys().next().value;
      if (oldest !== undefined) this.parseCache.delete(oldest);
    }
    return result;
  }

  /**
   * Turn a failure of the reader into an error of the evaluation
   * (RFC-043, Phase 1, item 8). The message stays as it was. The error gets
   * a diagnostic with the position and the source, and a snapshot whose
   * phase is `read`.
   * @param failure - The failure of the parser or of the tokenizer
   * @param revision - The revision that was read
   * @returns The error
   */
  private readError(failure: ParseError, revision: SourceRevision): EvalError {
    const { identity } = revision;
    const span = failure.span ? { ...failure.span, source: revision } : undefined;
    const diagnostic = createDiagnostic({
      code: failure.code,
      message: failure.message,
      source: {
        kind: identity.origin,
        name: identity.module,
        // A string has no place to open: its revision is the text itself.
        ...(identity.origin === "string" ? {} : { uri: identity.location }),
      },
      ...(span ? { primarySpan: span } : {}),
      ...(failure.endOfInput
        ? { related: [{ span: { ...failure.endOfInput, source: revision }, sourceName: identity.module, message: "end of the input" }] }
        : {}),
    });
    const debugState = this.evaluator.getDebugState();
    return debugState.captureFailure(
      { type: 'EvalError', variant: 'SyntaxError', message: failure.message, diagnostic },
      { evaluation: debugState.beginEvaluation(revision), failureSpan: span ?? null, phase: "read" },
    );
  }

  /**
   * Drop all cached parses. Hook for memory-pressure wiring (#243) and tests.
   */
  clearParseCache(): void {
    this.parseCache.clear();
  }

  /**
   * Number of cached parses (test/observability only).
   */
  parseCacheSize(): number {
    return this.parseCache.size;
  }

  /**
   * Execute T-Lisp source code (single expression or multiple expressions)
   * @param source - Source code to execute
   * @param env - Environment for execution
   * @param origin - The revision of the source (a module), or the name of the string
   * @returns Either with error or execution result (result of last expression for multiple expressions)
   */
  execute(source: string, env?: TLispEnvironment, origin?: string | SourceRevision, scope?: EvaluationScope): Either<EvalError, TLispValue> {
    const evalEnv = env || this.globalEnv;
    // RFC-043, Phase 1: the evaluation has the revision of its source: the
    // one it is given, or the revision of the string that is evaluated.
    const revision = revisionOf(origin, source);
    const programResult = this.parseProgramCached(source, revision);
    if (Either.isLeft(programResult)) {
      return Either.left(this.readError(programResult.left, revision));
    }

    const forms = programResult.right;
    if (forms.length === 0) {
      return Either.right(createNil());
    }

    let lastResult: Either<EvalError, TLispValue> | null = null;

    // RFC-043, Phase 1: each top-level evaluation has its own stack, and the
    // scope of the code that runs it when no scope was given.
    const evaluation = this.evaluator.getDebugState().beginEvaluation(revision, scope ?? currentScope());
    try {
      for (const form of forms) {
        const evalResult = this.evaluator.getDebugState().withEvaluation(evaluation, () => this.evaluator.eval(form.value, evalEnv));
        if (Either.isLeft(evalResult)) {
          return evalResult;
        }
        lastResult = evalResult;
      }
    } catch (e) {
      // Top-level return-from (no enclosing function) -> clean error, not a crash (BUG-32).
      if (e instanceof FunctionReturn) {
        return Either.left({ type: 'EvalError', variant: 'RuntimeError', message: `return-from: '${e.blockName}' has no enclosing function` });
      }
      throw e;
    }

    return lastResult || Either.right(createNil());
  }

  async executeAsync(source: string, env?: TLispEnvironment, origin?: string | SourceRevision, scope?: EvaluationScope): Promise<Either<EvalError, TLispValue>> {
    const evalEnv = env || this.globalEnv;
    // RFC-043, Phase 1: the evaluation has the revision of its source: the
    // one it is given, or the revision of the string that is evaluated.
    const revision = revisionOf(origin, source);
    const programResult = this.parseProgramCached(source, revision);
    if (Either.isLeft(programResult)) {
      return Either.left(this.readError(programResult.left, revision));
    }

    const forms = programResult.right;
    if (forms.length === 0) {
      return Either.right(createNil());
    }

    const context = createEvalContext({ sourceName: revision.identity.module, source: revision, scope: scope ?? currentScope() });
    let lastResult: Either<EvalError, TLispValue> | null = null;

    try {
      for (const form of forms) {
        const evalResult = await this.evaluator.evalAsync(form.value, evalEnv, context);
        if (Either.isLeft(evalResult)) {
          return evalResult;
        }
        lastResult = evalResult;
      }
    } catch (e) {
      if (e instanceof FunctionReturn) {
        return Either.left({ type: 'EvalError', variant: 'RuntimeError', message: `return-from: '${e.blockName}' has no enclosing function` });
      }
      throw e;
    }

    return lastResult || Either.right(createNil());
  }

  /**
   * Define a built-in function
   * @param name - Function name
   * @param fn - Function implementation that returns Either
   */
  /**
   * The per-instance coverage state (CHORE-44 Change 4 AC4.8). Threaded
   * through to the trt bridge builtins so coverage is owned per evaluator,
   * not module-globally.
   */
  get coverage(): CoverageState {
    return this.evaluator.coverage;
  }

  defineBuiltin(name: string, fn: TLispFunctionImpl): void {
    const func = createFunction(fn, name);
    // Register into builtinsEnv so modules can see editor primitives
    this.builtinsEnv.define(name, func);

    // Register builtin function for coverage tracking (US-0.6.6).
    // CHORE-44 Change 4 AC4.8: per-instance CoverageState (was module-global).
    this.coverage.registerFunction(name, undefined, undefined, true);
  }

  defineAsyncBuiltin(name: string, fn: TLispFunctionImpl, asyncFn: TLispFunctionImplAsync): void {
    const func = createFunction(fn, name, asyncFn);
    this.builtinsEnv.define(name, func);

    this.coverage.registerFunction(name, undefined, undefined, true);
  }

  /**
   * Set the module loader hook for resolving module names to file paths
   */
  setModuleLoader(loader: (name: string) => Either<EvalErrorType, TLispValue> | null): void {
    (this.evaluator as any).setModuleLoader(loader);
  }

  /**
   * Get test definition by name
   * @param name - Name of the test
   * @returns Test definition or undefined if not found
   */
  getTestDefinition(name: string): { body: TLispValue[], name: string, params: TLispValue, isAsync?: boolean } | undefined {
    // Access the evaluator's test registry
    // Since the evaluator is private, we need to add a method to access the registry
    // This is a workaround - ideally we'd have a cleaner interface
    return (this.evaluator as any).getTestDefinition?.(name);
  }

  /**
   * Get all test names
   * @returns Array of test names
   */
  getAllTestNames(): string[] {
    // Access the evaluator's test registry
    return (this.evaluator as any).getAllTestNames?.() || [];
  }

  /**
   * Get suite definition by name.
   * @param name - Name of the suite
   * @returns Suite definition or undefined if not found
   */
  getSuiteDefinition(name: string): { body: TLispValue[], name: string, params: TLispValue, setup?: TLispValue[], teardown?: TLispValue[], tests: string[] } | undefined {
    return (this.evaluator as any).getSuiteDefinition?.(name);
  }

  /**
   * Get all suite names.
   * @returns Array of suite names
   */
  getAllSuiteNames(): string[] {
    return (this.evaluator as any).getAllSuiteNames?.() || [];
  }
}
