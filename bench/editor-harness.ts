/**
 * @file editor-harness.ts
 * @description Shared in-process Editor + TmaxServer setup for the bench
 * harness. Lighter than `micro-e2e` (which spawns a daemon via TmaxInstance):
 * the minibuffer / render / keynorm microbenchmarks need a live editor with
 * core bindings loaded but not a JSON-RPC socket.
 *
 * HOME is isolated to a fresh tmpdir once per process so a user init.tlisp or a
 * stale daemon socket can't perturb the measurement.
 */

import { Editor } from "../src/editor/editor.ts";
import { TerminalIOImpl } from "../src/core/terminal.ts";
import { FileSystemImpl } from "../src/core/filesystem.ts";
import { TmaxServer } from "../src/server/server.ts";
import { mkdtempSync } from "fs";
import { Either } from "../src/utils/task-either.ts";
import { tmpdir } from "os";
import { join } from "path";

let homeIsolated = false;

/** Point HOME at a fresh tmpdir (idempotent — once per process). */
export function isolateHome(): string {
  if (!homeIsolated) {
    process.env.HOME = mkdtempSync(join(tmpdir(), "tmax-bench-"));
    homeIsolated = true;
  }
  return process.env.HOME!;
}

/** Every editor this harness made, also after its server stopped: their buffers stay readable, so a report that opened during a sample is seen at the end. */
const editors: Editor[] = [];

/** How many editors the harness has made so far. A benchmark notes it before it runs and asks for the observation of the editors made after that. */
export function editorCount(): number {
  return editors.length;
}

/** A freshly-started editor (core bindings loaded) + its owning server. */
export async function makeStartedEditor(): Promise<{ editor: Editor; server: TmaxServer }> {
  isolateHome();
  const editor = new Editor(new TerminalIOImpl(true), new FileSystemImpl());
  const server = new TmaxServer(undefined, true, editor, undefined, true);
  await server.startEditor();
  editors.push(editor);
  return { editor, server };
}

/**
 * What the debugger of RFC-043 is in the editors the harness made (RFC-044
 * §6: a record says whether the debugger is on or off).
 *
 * Phase 1 of RFC-043 is the error report: when a command of a frame fails
 * with an error T-Lisp did not handle, the hook `debugger-on-error` opens a
 * buffer named `*Backtrace:<owner>*`. It has no switch. So the state is read,
 * not assumed: `phase1` says whether that hook is bound in the editors
 * (`editor`) or nothing of RFC-043's editor side ran (`interpreter`), and
 * `reportsOpened` is the number of `*Backtrace:` buffers open in the editors.
 * A benchmark in which a report opened did not measure a path with the
 * debugger out of the way.
 */
export interface DebuggerObservation {
  readonly phase1: "editor" | "interpreter";
  readonly reportsOpened: number;
}

/** The prefix of the report buffers, read from the debugger module; `*Backtrace:` when the module does not say. */
function reportBufferPrefix(editor: Editor): string {
  const record = editor.getInterpreter().moduleRegistry.resolve("editor/commands/debugger");
  const value = record ? record.env.lookup("debugger-buffer-prefix") : undefined;
  return value && value.type === "string" && typeof value.value === "string" ? value.value : "*Backtrace:";
}

export function debuggerObservation(since: number = 0): DebuggerObservation | undefined {
  // Only the editors made from `since` on: those of one benchmark.
  const made = editors.slice(since);
  if (made.length === 0) return undefined;
  const first = made[0]!;
  const hook = first.getInterpreter().globalEnv.lookup("debugger-on-error");
  let reportsOpened = 0;
  for (const editor of made) {
    const prefix = reportBufferPrefix(editor);
    const r = editor.getInterpreter().execute(
      `(length (filter (lambda (name) (string-prefix-p "${prefix}" name)) (buffer-list)))`,
    );
    if (Either.isLeft(r)) throw new Error(`the report buffers cannot be counted: ${JSON.stringify(r.left)}`);
    reportsOpened += (r.right as { value?: unknown }).value as number;
  }
  return { phase1: hook === undefined ? "interpreter" : "editor", reportsOpened };
}
