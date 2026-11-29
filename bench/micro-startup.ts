/**
 * @file micro-startup.ts
 * @description Microbenchmark — module-load / `startEditor()` wall time.
 *
 * Measures the cost of loading every core `.tlisp` file and registering all
 * editor primitives — the user-visible first-impression latency. startEditor is
 * async and size-independent, so the workload averages N full
 * create→start→shutdown cycles and caches a single measurement; the runner
 * dispatches it per-size but each call returns the same cached row.
 */

import { Editor } from "../src/editor/editor.ts";
import { TerminalIOImpl } from "../src/core/terminal.ts";
import { FileSystemImpl } from "../src/core/filesystem.ts";
import { TmaxServer } from "../src/server/server.ts";
import { isolateHome } from "./editor-harness.ts";
import { assertFloor, type BenchResult, type BenchSize } from "./output.ts";

export const N = 5;

/**
 * Regression floor in milliseconds for one startEditor cycle. Sized to the
 * baseline measured during CHORE-84 (~1490ms averaged over 5 cycles), rounded
 * up ~65% to absorb CI variance.
 */
const FLOOR_MS = 2500;

/** Cached single measurement (startup is size-independent — measured once). */
let cached: BenchResult | null = null;

/**
 * A started editor answers with its commands and sits in normal mode.
 * Throws when it does not: a start that loaded nothing is not a start.
 */
export function checkStartedEditor(editor: Pick<Editor, "getInterpreter">): void {
  const interp = editor.getInterpreter();
  // `find-file` is a command of a core module: the editor has it only after startEditor loaded the core bindings.
  const commands = interp.execute('(member "find-file" (mapcar (lambda (d) (hashmap-get d "name")) (callable-command-details t)))');
  const hasFindFile = commands._tag === "Right" && (commands.right as { type?: string }).type === "list";
  if (!hasFindFile) {
    throw new Error(`startup: the started editor does not list the core command find-file: ${JSON.stringify(commands).slice(0, 200)}`);
  }
  const mode = interp.execute('(equal (editor-mode) "normal")');
  const inNormal = mode._tag === "Right" && (mode.right as { type?: string; value?: unknown }).type === "boolean"
    && (mode.right as { value?: unknown }).value === true;
  if (!inNormal) throw new Error(`startup: the started editor is not in normal mode: ${JSON.stringify(mode)}`);
  // RFC-044 §6: the error report of RFC-043 phase 1 opened nothing while the editor started.
  const reports = interp.execute('(length (filter (lambda (name) (string-prefix-p "*Backtrace:" name)) (buffer-list)))');
  const opened = reports._tag === "Right" ? (reports.right as { value?: unknown }).value : undefined;
  if (opened !== 0) throw new Error(`startup: ${JSON.stringify(opened)} error report buffers are open in the started editor: ${JSON.stringify(reports).slice(0, 200)}`);
}

/**
 * One uncached measurement (N startEditor cycles). `bench record` (RFC-044)
 * calls this once per sample: through `runStartupBench` every call after the
 * first would return the same cached number.
 */
export async function measureStartupOnce(): Promise<BenchResult> {
  isolateHome();
  let totalNs = 0;
  for (let i = 0; i < N; i++) {
    const editor = new Editor(new TerminalIOImpl(true), new FileSystemImpl());
    const server = new TmaxServer(undefined, true, editor, undefined, true);
    const start = Bun.nanoseconds();
    await server.startEditor();
    const end = Bun.nanoseconds();
    totalNs += end - start;
    // Untimed check that the cycle did what the row says: the editor started with its commands loaded.
    try { checkStartedEditor(editor); } finally { try { await server.shutdown(); } catch { /* best-effort */ } }
  }
  const wallNs = totalNs / N;
  const wallMs = wallNs / 1e6;
  const opsPerSec = 1000 / wallMs; // startups per second
  // Record against the first size dispatched; other sizes relabel below.
  return assertFloor({
    name: "startup",
    size: "small",
    opsPerSec,
    bytesPerOp: 0, // not meaningful — the metric is ms-to-first-edit
    wallMs,
    floorMs: FLOOR_MS,
  });
}

export async function runStartupBench(size: BenchSize): Promise<BenchResult> {
  if (!cached) cached = await measureStartupOnce();
  // Same measurement, relabeled for the requested size row.
  return cached.size === size ? cached : { ...cached, size };
}
