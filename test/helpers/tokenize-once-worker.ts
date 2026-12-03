/**
 * @file tokenize-once-worker.ts
 * @description Tokenize LINES in a worker thread and post the tokens back.
 *   Used by a test that must FAIL when the tokenizer does not end, instead of
 *   hanging: a synchronous loop cannot be interrupted by the test runner's
 *   own timeout, but a worker that does not answer can be ended by the test.
 */

import { parentPort, workerData } from "node:worker_threads";
import { tokenize } from "../../src/syntax/tokenizer.ts";
import { ParseState } from "../../src/syntax/parse-state.ts";
import { rules } from "../../src/syntax/languages/lisp.ts";

const lines = (workerData as { lines: string[] }).lines;
let state = new ParseState();
const rows = lines.map((line, n) => {
  const result = tokenize(line, n, rules, state, "tlisp");
  if (!Array.isArray(result)) state = result.nextState;
  return (Array.isArray(result) ? result : result.tokens).map(token => `${token.type}:${token.value}`);
});
parentPort!.postMessage(rows);
