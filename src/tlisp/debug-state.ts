/**
 * @file debug-state.ts
 * @description T-Lisp debug state: a call stack for each evaluation, trace,
 *   the last error, and the failure snapshot (RFC-043, Phase 1).
 */

import type { TLispEnvironment, TLispValue } from "./types.ts";
import type { TLispDiagnostic, TLispStackFrame } from "./diagnostics.ts";
import { createDiagnostic } from "./diagnostics.ts";
import type { EvalError } from "../error/types.ts";
import type { SourceSpan } from "./source.ts";
import { getSourceSpan } from "./source-metadata.ts";
import type { FailureSnapshot, SnapshotLocation } from "./debug-snapshot.ts";
import { captureFailureSnapshot } from "./debug-snapshot.ts";
import type { SourceRevision } from "./source-identity.ts";
import type { EvaluationScope } from "./evaluation-scope.ts";

const MAX_STACK_DEPTH = 256;
const MAX_TRACE_HISTORY = 1000;

export interface TraceEntry {
  depth: number;
  functionName: string;
  args: TLispValue[];
  result?: TLispValue;
  span?: SourceSpan;
  direction: "enter" | "exit";
}

/** The phase of the evaluation in which an error was made (RFC-043, item 8). */
export type DebugPhase = "read" | "macro" | "run";

/** One call on the debug stack of an evaluation. */
export interface DebugFrameRecord {
  /** The name of the called function, or `<anonymous>`. */
  function: string;
  /** The position of the call expression that entered the frame. */
  callSpan?: SourceSpan;
  /** The arguments as they were evaluated. */
  args?: TLispValue[];
  /** True for a TypeScript function (a builtin). */
  native: boolean;
  /** Where the function was defined, when known. */
  definition: SnapshotLocation | null;
  /** The environment made for the call. */
  env: TLispEnvironment | null;
  /**
   * The environment of the expression that runs in the frame now. It is
   * recorded when the frame makes a call, so a frame that waits for a call
   * keeps the scope of that call.
   */
  activeEnv: TLispEnvironment | null;
}

/**
 * The stack of frames of one evaluation: a ring that holds the newest
 * {@link MAX_STACK_DEPTH} frames.
 *
 * This runs on every call. A push and a pop do work that does not depend on
 * the depth, and a frame that the limit evicts is released, so a long
 * recursion keeps a bounded amount of memory.
 */
class FrameRing {
  /** The frames, or undefined in a slot that is not used. Made at the first push. */
  private slots: Array<DebugFrameRecord | undefined> = [];
  /** The index of the oldest frame. */
  private head = 0;
  /** The number of frames on the stack. */
  private count = 0;
  /**
   * The calls that are live and whose frame the limit removed. It grows when
   * the stack is full and a frame is pushed, and it goes down when such a call
   * returns. A frame that was removed is not brought back.
   */
  private removed = 0;

  /** The number of frames on the stack. */
  get length(): number {
    return this.count;
  }

  /**
   * Put a frame on the stack. When the stack is full, the oldest frame leaves.
   * @param frame - The frame
   */
  push(frame: DebugFrameRecord): void {
    if (this.slots.length === 0) this.slots = new Array(MAX_STACK_DEPTH);
    this.slots[(this.head + this.count) % MAX_STACK_DEPTH] = frame;
    if (this.count < MAX_STACK_DEPTH) {
      this.count += 1;
    } else {
      this.head = (this.head + 1) % MAX_STACK_DEPTH;
      this.removed += 1;
    }
  }

  /**
   * Take the newest frame off the stack. When no frame is retained and a call
   * whose frame was removed is live, that call is the one that returns: the
   * count of the removed frames goes down by one. A push and a pop stay in
   * step, so the count is always the number of live calls below the retained
   * ones. Nothing happens when no call is live.
   */
  pop(): void {
    if (this.count > 0) {
      this.count -= 1;
      this.slots[(this.head + this.count) % MAX_STACK_DEPTH] = undefined;
      return;
    }
    if (this.removed > 0) this.removed -= 1;
  }

  /**
   * The newest frame.
   * @returns The frame, or undefined when the stack is empty
   */
  top(): DebugFrameRecord | undefined {
    return this.count === 0 ? undefined : this.slots[(this.head + this.count - 1) % MAX_STACK_DEPTH];
  }

  /**
   * The calls that are live and whose frame the limit removed.
   * @returns The number of those calls
   */
  get removedCount(): number {
    return this.removed;
  }

  /**
   * The frames of the stack.
   * @returns A new array, outermost first
   */
  toArray(): DebugFrameRecord[] {
    const frames: DebugFrameRecord[] = [];
    for (let index = 0; index < this.count; index++) {
      frames.push(this.slots[(this.head + index) % MAX_STACK_DEPTH] as DebugFrameRecord);
    }
    return frames;
  }
}

/** A record of an evaluation with an empty stack. */
const makeEvaluation = (id: number, source: SourceRevision | null, scope?: EvaluationScope): EvaluationRecord => ({
  id,
  ring: new FrameRing(),
  get omitted(): number {
    return this.ring.removedCount;
  },
  phase: "run",
  source,
  ...(scope ? { scope } : {}),
});

/** The debug state of one evaluation: its own stack, its ID and its phase. */
export interface EvaluationRecord {
  readonly id: number;
  /** The stack: the newest frames, outermost first. */
  readonly ring: FrameRing;
  /** The calls that are live and whose frame the limit removed. */
  readonly omitted: number;
  phase: DebugPhase;
  /** The revision of the source that is evaluated. */
  readonly source: SourceRevision | null;
  /** Where the evaluation was started from, and the frame that owns it (RFC-043, Phase 1, item 9). */
  readonly scope?: EvaluationScope;
}

/** What a boundary knows about an error when it captures the failure. */
export interface FailureCaptureInput {
  /** The evaluation that made the error. Defaults to the current evaluation. */
  evaluation?: EvaluationRecord;
  /** The environment of the failing expression, when the error first leaves an expression. */
  env?: TLispEnvironment | null;
  /** The failing expression, when the error first leaves an expression. */
  expr?: TLispValue;
  /** The position of the failing expression, when the caller knows it and gives no expression. */
  failureSpan?: SourceSpan | null;
  /** The phase of the error, when the boundary is not the one of the evaluation (a failure of the reader). */
  phase?: DebugPhase;
}

/** Convert a frame record into the plain frame of a diagnostic. */
const toStackFrame = (frame: DebugFrameRecord): TLispStackFrame => ({
  function: frame.function,
  ...(frame.callSpan ? { callSpan: frame.callSpan } : {}),
});

/** Convert a source position into a snapshot location, with the revision of its source. */
const toLocation = (span: SourceSpan | undefined): SnapshotLocation | null =>
  span
    ? { line: span.start.line, column: span.start.column, ...(span.source ? { source: span.source } : {}) }
    : null;

export class DebugState {
  private evaluationSequence = 0;
  private revisionSequence = 0;
  private defaultEvaluation: EvaluationRecord = makeEvaluation(0, null);
  /** The evaluation that synchronous evaluator code runs in now. */
  private currentEvaluation: EvaluationRecord = this.defaultEvaluation;
  private tracedFunctions: Set<string> = new Set();
  private traceHistory: TraceEntry[] = [];
  private lastDiagnostic: TLispDiagnostic | null = null;
  private lastSnapshot: FailureSnapshot | null = null;
  /** The latest report of each owner, with the identity of its error, its count and the revisions it names. */
  private readonly ownerReports = new Map<string, { identity: string; count: number; report: TLispValue; revisions: readonly SourceRevision[] }>();
  /** The handle of each revision that a report refers to, and the revision of each handle. */
  private readonly revisionHandles = new Map<SourceRevision, string>();
  private readonly revisions = new Map<string, SourceRevision>();
  /** How many reports name each revision. A revision with none is released. */
  private readonly revisionReferences = new Map<SourceRevision, number>();

  /**
   * Start a new evaluation with its own stack.
   * @param source - The revision of the source that is evaluated, when it is known
   * @param scope - The origin of the evaluation and the frame that owns it, when it is known
   * @returns The record of the new evaluation
   */
  beginEvaluation(source?: SourceRevision, scope?: EvaluationScope): EvaluationRecord {
    this.evaluationSequence += 1;
    return makeEvaluation(this.evaluationSequence, source ?? null, scope);
  }

  /**
   * The evaluation that synchronous evaluator code runs in now.
   * @returns The current evaluation record
   */
  getCurrentEvaluation(): EvaluationRecord {
    return this.currentEvaluation;
  }

  /**
   * Run synchronous evaluator code inside one evaluation, and put the
   * previous evaluation back afterwards. The async evaluator uses this
   * each time it hands a form to the sync evaluator.
   * @param evaluation - The evaluation to run in (no-op when undefined)
   * @param fn - The synchronous code
   * @returns The result of the code
   */
  withEvaluation<T>(evaluation: EvaluationRecord | undefined, fn: () => T): T {
    if (!evaluation) return fn();
    const previous = this.currentEvaluation;
    this.currentEvaluation = evaluation;
    try {
      return fn();
    } finally {
      this.currentEvaluation = previous;
    }
  }

  /**
   * Run code in a phase of the evaluation, and put the previous phase back.
   * @param evaluation - The evaluation (no-op when undefined)
   * @param phase - The phase while the code runs
   * @param fn - The code
   * @returns The result of the code
   */
  withPhase<T>(evaluation: EvaluationRecord | undefined, phase: DebugPhase, fn: () => T): T {
    if (!evaluation) return fn();
    const previous = evaluation.phase;
    evaluation.phase = phase;
    try {
      return fn();
    } finally {
      evaluation.phase = previous;
    }
  }

  /**
   * Record that the frame at the top of an evaluation runs in an environment now.
   * @param env - The environment of the expression that runs in that frame
   * @param evaluation - The evaluation (defaults to the current evaluation)
   */
  setCallerActiveEnv(env: TLispEnvironment | undefined, evaluation?: EvaluationRecord): void {
    if (!env) return;
    const caller = (evaluation ?? this.currentEvaluation).ring.top();
    if (caller) caller.activeEnv = env;
  }

  /**
   * Give the frame at the top of an evaluation the environment that was made
   * for its call. It is called right after the frame was pushed and before
   * anything else runs.
   * @param env - The environment of the call
   * @param evaluation - The evaluation (defaults to the current evaluation)
   */
  setTopFrameEnv(env: TLispEnvironment, evaluation?: EvaluationRecord): void {
    const top = (evaluation ?? this.currentEvaluation).ring.top();
    if (top) top.env = env;
  }

  /**
   * Push a frame for a function call. This runs on every call: the values
   * are plain parameters, and nothing is allocated but the frame.
   * @param name - The name of the called function
   * @param span - The position of the call expression
   * @param args - The arguments as they were evaluated
   * @param native - True for a TypeScript function (a builtin)
   * @param definition - Where the function was defined, or null
   * @param evaluation - The evaluation (defaults to the current evaluation)
   */
  pushFrame(
    name: string,
    span?: SourceSpan,
    args?: TLispValue[],
    native?: boolean,
    definition?: SnapshotLocation | null,
    evaluation?: EvaluationRecord,
  ): void {
    const target = evaluation ?? this.currentEvaluation;
    const frame: DebugFrameRecord = {
      function: name,
      args,
      native: native ?? false,
      definition: definition ?? null,
      env: null,
      activeEnv: null,
    };
    if (span) frame.callSpan = span;
    // The newest frames are kept: when the stack is full, the oldest frame
    // leaves, and the ring counts it.
    target.ring.push(frame);
  }

  /**
   * Pop the frame of the function call that ends.
   * @param evaluation - The evaluation (defaults to the current evaluation)
   */
  popFrame(evaluation?: EvaluationRecord): void {
    (evaluation ?? this.currentEvaluation).ring.pop();
  }

  /**
   * The live stack of an evaluation, as plain frames.
   * @param evaluation - The evaluation (defaults to the current evaluation)
   * @returns A copy of the frames, outermost first
   */
  getStack(evaluation?: EvaluationRecord): TLispStackFrame[] {
    return (evaluation ?? this.currentEvaluation).ring.toArray().map(toStackFrame);
  }

  /**
   * The number of frames on the live stack of an evaluation.
   * @param evaluation - The evaluation (defaults to the current evaluation)
   * @returns The depth
   */
  getStackDepth(evaluation?: EvaluationRecord): number {
    return (evaluation ?? this.currentEvaluation).ring.length;
  }

  /**
   * Attach the failure snapshot to an error at the first boundary that sees it.
   * An error that has a snapshot already is left alone.
   * @param error - The error that was made
   * @param input - What the boundary knows about where the error was made
   * @returns The error with its snapshot (a copy of the error)
   */
  captureFailure(error: EvalError, input: FailureCaptureInput = {}): EvalError {
    if (error.snapshot) return error;
    const evaluation = input.evaluation ?? this.currentEvaluation;
    const failureSpan = input.expr
      ? getSourceSpan(input.expr) ?? null
      : input.failureSpan ?? null;
    // A span names its own revision. One that does not name any gets the
    // revision of the evaluation.
    const located = failureSpan && evaluation.source && !failureSpan.source
      ? { ...failureSpan, source: evaluation.source }
      : failureSpan;
    let snapshot: FailureSnapshot;
    try {
      const frames = evaluation.ring.toArray();
      snapshot = captureFailureSnapshot(
        frames.map((frame, index) => ({
          name: frame.function,
          native: frame.native,
          definition: frame.definition,
          call: toLocation(frame.callSpan),
          args: frame.args ?? [],
          env: frame.env,
          // The failing expression runs in the innermost frame: that scope is
          // known exactly. Other frames use the scope of their last call.
          activeEnv: index === frames.length - 1 && input.env ? input.env : frame.activeEnv,
        })),
        // The code of the diagnostic. An error without one gets the code of
        // its diagnostic below, so a report names the same code both ways.
        { message: error.message, code: error.diagnostic?.code ?? "TL4001" },
        {
          evaluationId: evaluation.id,
          phase: input.phase ?? evaluation.phase,
          failureSpan: located ?? undefined,
          omitted: evaluation.omitted,
        },
      );
    } catch {
      // The capture failed: keep the error, and nothing else.
      return error;
    }
    this.lastSnapshot = snapshot;
    if (error.diagnostic) {
      this.lastDiagnostic = error.diagnostic;
    } else {
      // The diagnostic names the failure location, with its offsets.
      this.lastDiagnostic = createDiagnostic({
        code: snapshot.code ?? "TL4001",
        message: error.message,
        ...(located ? { primarySpan: located } : {}),
        stack: evaluation.ring.toArray().map(toStackFrame),
      });
    }
    return { ...error, snapshot };
  }

  /**
   * The handle of a retained revision (RFC-043, Phase 1, item 11): T-Lisp
   * uses it to open the text that was loaded. The same revision always has
   * the same handle. A revision is retained from its first handle until no
   * report names it any more ({@link recordOwnerReport}, {@link forgetOwner}).
   * @param revision - The revision
   * @returns The handle
   */
  handleOfRevision(revision: SourceRevision): string {
    const known = this.revisionHandles.get(revision);
    if (known) return known;
    // The number of a handle is not used again after its revision was released.
    const handle = `r${++this.revisionSequence}`;
    this.revisionHandles.set(revision, handle);
    this.revisions.set(handle, revision);
    return handle;
  }

  /**
   * Count one more report that names a revision.
   * @param revision - The revision
   */
  private retainRevision(revision: SourceRevision): void {
    this.revisionReferences.set(revision, (this.revisionReferences.get(revision) ?? 0) + 1);
  }

  /**
   * Count one report less that names a revision. The revision is released
   * when no report names it: its text is not kept any more.
   * @param revision - The revision
   */
  private releaseRevision(revision: SourceRevision): void {
    const left = (this.revisionReferences.get(revision) ?? 0) - 1;
    if (left > 0) {
      this.revisionReferences.set(revision, left);
      return;
    }
    this.revisionReferences.delete(revision);
    const handle = this.revisionHandles.get(revision);
    if (handle) this.revisions.delete(handle);
    this.revisionHandles.delete(revision);
  }

  /**
   * The exact text of a retained revision.
   * @param handle - The handle of the revision
   * @returns The text, or null when no revision has that handle
   */
  textOfRevision(handle: string): string | null {
    return this.revisions.get(handle)?.text ?? null;
  }

  /**
   * Forget the report of an owner. It is called when the frame of the owner
   * goes away, with its report and its buffer. The revisions that only that
   * report named are released.
   * @param owner - The ID of the frame
   */
  forgetOwner(owner: string): void {
    const report = this.ownerReports.get(owner);
    if (!report) return;
    for (const revision of report.revisions) this.releaseRevision(revision);
    this.ownerReports.delete(owner);
  }

  /**
   * How many times an error was reported in a row for an owner. The count
   * of another error for that owner does not count (RFC-043 section 5.8).
   * @param owner - The ID of the frame
   * @param identity - The identity of the error
   * @returns The number of reports of this error in a row, 0 when there was none
   */
  countOfOwnerReport(owner: string, identity: string): number {
    const report = this.ownerReports.get(owner);
    return report?.identity === identity ? report.count : 0;
  }

  /**
   * Keep the latest report of an owner and its count.
   * @param owner - The ID of the frame
   * @param identity - The identity of the error
   * @param report - The report as T-Lisp data
   * @param revisions - The revisions that the report names. A revision that the report before named, and this one does not, is released.
   */
  recordOwnerReport(owner: string, identity: string, report: TLispValue, revisions: readonly SourceRevision[]): void {
    // Each report holds one reference to each revision it names: a revision
    // the report before named and this one names too keeps its reference.
    // A revision the report names more than once is stored once.
    const named = [...new Set(revisions)];
    const before = this.ownerReports.get(owner)?.revisions ?? [];
    for (const revision of named) {
      if (!before.includes(revision)) this.retainRevision(revision);
    }
    for (const revision of before) {
      if (!named.includes(revision)) this.releaseRevision(revision);
    }
    this.ownerReports.set(owner, { identity, count: this.countOfOwnerReport(owner, identity) + 1, report, revisions: named });
  }

  /**
   * The latest report of an owner.
   * @param owner - The ID of the frame
   * @returns The report as T-Lisp data, or null when the owner has no report
   */
  getLastOwnerReport(owner: string): TLispValue | null {
    return this.ownerReports.get(owner)?.report ?? null;
  }

  /**
   * Store the last diagnostic.
   * @param d - The diagnostic
   */
  setLastDiagnostic(d: TLispDiagnostic): void {
    this.lastDiagnostic = d;
  }

  /**
   * The last diagnostic.
   * @returns The diagnostic, or null
   */
  getLastDiagnostic(): TLispDiagnostic | null {
    return this.lastDiagnostic;
  }

  /**
   * The snapshot of the last error that was captured.
   * @returns The snapshot, or null
   */
  getLastSnapshot(): FailureSnapshot | null {
    return this.lastSnapshot;
  }

  /**
   * Start tracing a function by name.
   * @param name - The function name
   */
  traceFunction(name: string): void {
    this.tracedFunctions.add(name);
  }

  /**
   * Stop tracing a function by name.
   * @param name - The function name
   */
  untraceFunction(name: string): void {
    this.tracedFunctions.delete(name);
  }

  /**
   * Whether a function is traced.
   * @param name - The function name
   * @returns True when the function is traced
   */
  isTraced(name: string): boolean {
    return this.tracedFunctions.has(name);
  }

  /**
   * The traced function names.
   * @returns A copy of the names
   */
  getTracedFunctions(): string[] {
    return [...this.tracedFunctions];
  }

  /**
   * Add an entry to the trace history.
   * @param entry - The entry
   */
  recordTrace(entry: TraceEntry): void {
    if (this.traceHistory.length >= MAX_TRACE_HISTORY) {
      this.traceHistory.shift();
    }
    this.traceHistory.push(entry);
  }

  /**
   * The trace history.
   * @returns A copy of the entries
   */
  getTraceHistory(): TraceEntry[] {
    return [...this.traceHistory];
  }

  /**
   * Empty the trace history.
   */
  clearTrace(): void {
    this.traceHistory = [];
  }

  /**
   * Put the debug state back to its start.
   */
  reset(): void {
    this.defaultEvaluation = makeEvaluation(0, null);
    this.currentEvaluation = this.defaultEvaluation;
    this.tracedFunctions.clear();
    this.traceHistory = [];
    this.lastDiagnostic = null;
    this.lastSnapshot = null;
    this.ownerReports.clear();
    this.revisionHandles.clear();
    this.revisions.clear();
    this.revisionReferences.clear();
  }
}
