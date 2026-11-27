/**
 * @file micro-minibuffer.ts
 * @description Microbenchmark — the M-x candidate table, cached.
 *
 * Measures the cached `(command-completion-refresh)` — the M-x candidate
 * snapshot after #182's per-session cache — on the editor's own command path
 * (`executeCommandAsync`, the async evaluator), as M-x runs it. Pre-#182 the
 * uncached build was ~280ms; post-#182 (BUG-78) it is cached per session,
 * invalidated only on module load.
 *
 * The bench warmup populates the cache, so the timed loop measures the REALISTIC
 * cached path — the M-x experience a user gets. A cache regression (or
 * accidental cache-bust) drops back to the uncached build, failing the floor.
 * After the timed loop the cache is read: it must be at the registry's
 * generation (so the timed calls were cached) and it must list `find-file`.
 * The uncached build is `heavy-commands` / `completion-build`.
 *
 * Size-independent (the candidate set does not depend on a buffer) and the
 * build is cached after warmup, so it is measured ONCE — the runner
 * dispatches it per-size but each call returns the same cached row.
 */


import { makeStartedEditor } from "./editor-harness.ts";
import { Either } from "../src/utils/task-either.ts";
import { candidateNames } from "./micro-heavy.ts";
import { completionCacheGeneration, completionCandidates, defineCompletionHelpers } from "./completion-helpers.ts";
import { assertFloor, type BenchResult, type BenchSize } from "./output.ts";

export const N = 50;
const WARMUP = 3;

/**
 * Regression floor in milliseconds (total budget for N=50 cached refreshes).
 * Measured 2026-11-10 (#238): cached path ~1ms for N=50 (~16–21µs/call) —
 * the floor is ~100× that to absorb CI / cold-JIT variance. A full cache-bust
 * regression lands at ~400ms (50 × ~8ms post-#234), failing this 4× over;
 * at the old 400ms floor a bust sat exactly ON the pass boundary
 * (`wallMs <= floorMs` passes), so the floor was tightened 400→100 (#238 /
 * ADR-0268).
 */
const FLOOR_MS = 100;

export const EXPR = "(command-completion-refresh)";

/** Cached single measurement (candidate-build is size-independent). */
let cached: BenchResult | null = null;

/**
 * One uncached measurement. `bench record` (RFC-044) calls this once per
 * sample: through `runMinibufferBench` every call after the first would
 * return the same cached number.
 */
export async function measureMinibufferOnce(): Promise<BenchResult> {
  const { editor, server } = await makeStartedEditor();
  try {
    const interp = editor.getInterpreter();
    defineCompletionHelpers(interp);

    // The editor's own command path (executeCommandAsync, the async evaluator), as M-x runs the refresh.
    const refresh = async (i: number) => {
      const r = await editor.executeCommandAsync(EXPR) as unknown;
      if (!r || typeof r !== "object" || (r as { _tag?: string })._tag !== "Right") {
        throw new Error(`the cached refresh failed at i=${i}: ${JSON.stringify(r)}`);
      }
    };

    for (let i = 0; i < WARMUP; i++) await refresh(i);

    const start = Bun.nanoseconds();
    for (let i = 0; i < N; i++) await refresh(i);
    const end = Bun.nanoseconds();

    // The warm-ups filled the cache; the timed calls must have reused it, and it must hold the candidates.
    const cached = completionCacheGeneration(interp);
    const registry = interp.execute("(module-registry-generation)");
    if (Either.isLeft(registry) || (registry.right as { value?: number }).value !== cached) {
      throw new Error(`the cache is at generation ${cached}, not at the registry's: the timed calls did not use the cache`);
    }
    const names = candidateNames(completionCandidates(interp));
    if (!names.includes("find-file")) throw new Error(`the cached completion table does not list find-file (${names.length} candidates)`);

    const wallNs = end - start;
    const wallMs = wallNs / 1e6;
    const opsPerSec = N / (wallNs / 1e9);

    return assertFloor({
      name: "minibuffer",
      size: "small",
      opsPerSec,
      bytesPerOp: 0, // not meaningful — the metric is candidate-builds/sec
      wallMs,
      floorMs: FLOOR_MS,
    });
  } finally {
    try { await server.shutdown(); } catch { /* best-effort */ }
  }
}

export async function runMinibufferBench(size: BenchSize): Promise<BenchResult> {
  if (!cached) cached = await measureMinibufferOnce();
  return cached.size === size ? cached : { ...cached, size };
}
