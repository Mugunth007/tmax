/**
 * @file error-report.ts
 * @description The reporting function for an error that T-Lisp did not
 *   handle (RFC-043, Phase 1, item 9, and section 5.8).
 */

import type { EvalError } from "../error/types.ts";
import { reportToTlisp, reportIdentity } from "../tlisp/debug-report.ts";
import type { DebugState } from "../tlisp/debug-state.ts";
import type { EvaluationScope } from "../tlisp/evaluation-scope.ts";
import type { TLispValue } from "../tlisp/types.ts";

/** What the reporting function needs from the editor. */
export interface ErrorReportDeps {
  /** The debug state: it keeps the latest report of each owner and its count. */
  getDebugState(): DebugState;
  /** Run the hook `debugger-on-error` with the report. An error of the hook is handled there. */
  callDebuggerHook(report: TLispValue): void;
  /** Write a line to `*Messages*`. */
  logMessage(message: string): void;
}

/**
 * One reporting function for the three kinds of place that receive an
 * uncaught error: the command boundary, the `eval` request of the daemon,
 * and a callback. Each place calls it once, after its own handling.
 *
 * TypeScript keeps the facts that the rule needs: the latest report of each
 * owner and its count. T-Lisp owns the rule: `debugger-on-error` decides
 * what a report does.
 */
export class ErrorReporter {
  private readonly deps: ErrorReportDeps;

  constructor(deps: ErrorReportDeps) {
    this.deps = deps;
  }

  /**
   * Report an error that was not handled.
   *
   * - A command with an owner: the report of the owner is updated, and the
   *   hook `debugger-on-error` is called with it.
   * - A callback: the hook is not called. The error goes to `*Messages*`.
   * - An `eval` request: the hook is not called. The diagnostic went back to
   *   the caller.
   * @param error - The error, with its snapshot
   * @param scope - The scope the evaluation ran in
   */
  report(error: EvalError, scope: EvaluationScope): void {
    if (scope.origin === "eval") return;
    if (scope.origin === "callback") {
      this.deps.logMessage(error.message);
      return;
    }
    if (!scope.owner || !error.snapshot) return;
    // The interpreter is made after the editor, so its debug state is read here.
    const debugState = this.deps.getDebugState();
    const snapshot = error.snapshot;
    const identity = reportIdentity(snapshot);
    // The same error in a row counts up. Another error starts a new report.
    const count = debugState.countOfOwnerReport(scope.owner, identity) + 1;
    debugState.recordOwnerReport(scope.owner, identity, reportToTlisp(snapshot, scope.owner, count, (revision) => debugState.handleOfRevision(revision)));
    this.deps.callDebuggerHook(debugState.getLastOwnerReport(scope.owner) as TLispValue);
  }
}
