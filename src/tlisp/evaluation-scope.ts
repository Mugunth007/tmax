/**
 * @file evaluation-scope.ts
 * @description The origin and the owner of an evaluation (RFC-043, Phase 1,
 *   item 9).
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Where an evaluation was started from. */
export type EvaluationOrigin =
  /** A command that a key or the M-x prompt ran. */
  | "command"
  /** An `eval` request to the daemon. */
  | "eval"
  /** A callback: a process filter, a sentinel, an HTTP callback. */
  | "callback"
  /** Any other method of the daemon: `insert`, `open`, `save-file`, a command
   *  that changes state, an operation on a workspace, and the two entries that
   *  are not methods, the handshake and the cleanup of a connection. */
  | "rpc";

/**
 * The scope of an evaluation: its origin, and the frame of the client that
 * owns it when there is one. A callback is not taken for a command, and two
 * owners never share a report.
 */
export interface EvaluationScope {
  readonly origin: EvaluationOrigin;
  /** The ID of the frame that owns the evaluation. */
  readonly owner?: string;
  /** With the origin `rpc`: the name of the method, or of the entry that is not a method. */
  readonly method?: string;
}

// The scope is kept per asynchronous chain of calls, so that two key presses
// of two clients that wait at the same time each keep their own scope.
const storage = new AsyncLocalStorage<EvaluationScope>();

/**
 * Run code inside a scope. Everything the code starts, also after an
 * `await`, finds that scope, until the code returns.
 * @param scope - The scope
 * @param fn - The code
 * @returns The result of the code
 */
export const runInScope = <T>(scope: EvaluationScope, fn: () => T): T => storage.run(scope, fn);

/**
 * The scope of the code that runs now.
 * @returns The scope, or undefined outside any scope
 */
export const currentScope = (): EvaluationScope | undefined => storage.getStore();
