/**
 * @file completion-helpers.ts
 * @description Two builtins the benchmarks define on the interpreter, to
 * reach the state of the command completion from outside its module.
 *
 * `command-completion-refresh` (src/tlisp/core/commands/
 * execute-extended-command.tlisp) builds the M-x candidate table once and
 * caches it, keyed on the module registry generation. The module variables
 * are not visible from the global environment, so a benchmark cannot read or
 * reset them with a plain evaluation. These builtins act on the module's own
 * environment and do nothing else:
 *
 * - `bench-completion-invalidate` sets the cached generation to -1, so the
 *   next refresh rebuilds the table.
 * - `bench-completion-cache-generation` answers the cached generation.
 *
 * They are for the benchmarks only; nothing under src/ knows of them.
 */

import { Either } from "../src/utils/task-either.ts";
import { createNil, createNumber } from "../src/tlisp/values.ts";
import type { TLispInterpreterImpl } from "../src/tlisp/interpreter.ts";
import type { TLispValue } from "../src/tlisp/types.ts";

const MODULE = "editor/commands/execute-extended-command";

/** The environment of the completion module. Throws when the module is not loaded. */
export function completionModuleEnv(interp: TLispInterpreterImpl) {
  const record = interp.moduleRegistry.resolve(MODULE);
  if (!record) throw new Error(`the module ${MODULE} is not loaded`);
  return record.env;
}

/** The number a module variable holds. */
function generationOf(env: ReturnType<typeof completionModuleEnv>): number {
  const value: TLispValue | undefined = env.lookup("command-completion-cache-gen");
  if (!value || value.type !== "number" || typeof value.value !== "number") {
    throw new Error(`command-completion-cache-gen is not a number: ${JSON.stringify(value)}`);
  }
  return value.value;
}

/** Define the two builtins on the interpreter of a started editor. */
export function defineCompletionHelpers(interp: TLispInterpreterImpl): void {
  interp.defineBuiltin("bench-completion-invalidate", () => {
    completionModuleEnv(interp).define("command-completion-cache-gen", createNumber(-1));
    return Either.right(createNil());
  });
  interp.defineBuiltin("bench-completion-cache-generation", () =>
    Either.right(createNumber(generationOf(completionModuleEnv(interp)))));
}

/** The generation the completion table was cached at. */
export function completionCacheGeneration(interp: TLispInterpreterImpl): number {
  return generationOf(completionModuleEnv(interp));
}

/** The cached candidate list, as the T-Lisp value the refresh stored. */
export function completionCandidates(interp: TLispInterpreterImpl): TLispValue {
  const value: TLispValue | undefined = completionModuleEnv(interp).lookup("command-completion-candidates");
  if (!value) throw new Error("command-completion-candidates is not defined in the completion module");
  return value;
}
