/**
 * @file micro-e2e.ts
 * @description Microbenchmark 3 — end-to-end daemon keystroke throughput.
 *
 * Spawns a fresh daemon (via `tmax-use/src/instance.ts`), opens a fixture,
 * sends N=200 keystrokes through the JSON-RPC socket, and measures wall time.
 * Each key exercises the full keystroke path: RPC serialize → buffer edit →
 * viewport re-tokenize → repaint. This is the most RFC-019-sensitive of the
 * three microbenchmarks: Tier 1 buffer fixes should move this number the most.
 *
 * Daemon lifecycle is owned by `TmaxInstance` — we never invoke
 * `bin/tmax --stop` because we use an isolated socket path.
 */

import { promises as fs, existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { TmaxInstance } from "../tmax-use/src/instance.ts";
import { TaskEither, Either } from "../src/utils/task-either.ts";
import { fixturePath } from "./fixtures/generate.ts";
import { assertFloor, type BenchResult, type BenchSize } from "./output.ts";
import { requirePrivateSocket } from "./private-env.ts";

export const N = 200;

/**
 * Per-size regression floor in milliseconds. End-to-end throughput is
 * dominated by per-key socket round-trip latency (each keypress opens a
 * fresh socket; ~10–15ms per key on the dev machine). Floors are sized to
 * the baseline measured during this chore (small ~2400ms, medium ~5140ms,
 * large ~30800ms), rounded up ~30–40% for CI variance.
 */
const FLOORS_MS: Record<BenchSize, number> = {
  small: 3500,
  medium: 7000,
  large: 40000,
};

/** Build a representative keystroke sequence: mostly cursor moves, occasional insert+escape cycles. */
export function buildKeystrokes(n: number): readonly string[] {
  const out: string[] = new Array(n);
  const moves = ["j", "l", "h", "k"];
  let i = 0;
  while (i < n) {
    // Every 6th slot starts a 3-key insert cycle: i → char → Esc.
    if (i % 6 === 0 && i + 3 <= n) {
      out[i] = "i";
      out[i + 1] = "x";
      out[i + 2] = "\x1b";
      i += 3;
      continue;
    }
    out[i] = moves[i % moves.length]!;
    i += 1;
  }
  return out;
}

/** Estimated bytes-per-keystroke: serialized JSON-RPC request size for one `keypress`. */
function estimateBytesPerKeystroke(): number {
  const sample = JSON.stringify({
    jsonrpc: "2.0",
    id: 0,
    method: "keypress",
    params: { key: "j" },
  }) + "\n";
  return sample.length;
}

/**
 * Socket path of the daemon this benchmark spawns. RFC-044 §9: the daemon
 * must use a private socket, never the default `/tmp/tmax-<uid>/server` of
 * the developer's live editor. The private environment's `TMAX_SOCKET` is
 * used when it is set; otherwise a fresh private folder under the temp
 * folder is made (and returned, so that the teardown can remove it).
 */
function isolatedSocketPath(): { socketPath: string; ownDir: string | null } {
  if (process.env.TMAX_SOCKET) return { socketPath: requirePrivateSocket(), ownDir: null };
  const dir = mkdtempSync(join(tmpdir(), "tmax-bench-e2e-"));
  return { socketPath: join(dir, "server"), ownDir: dir };
}

async function unwrap<T>(task: TaskEither<unknown, T>, label: string): Promise<T> {
  const r = await task.run();
  if (Either.isLeft(r)) {
    throw new Error(`${label} failed: ${JSON.stringify(r.left)}`);
  }
  return r.right as T;
}

export async function runE2EBench(size: BenchSize): Promise<BenchResult> {
  const fixture = await fixturePath(size);
  const { socketPath, ownDir } = isolatedSocketPath();

  const instance = await unwrap(
    TmaxInstance.launch({ socketPath }),
    "TmaxInstance.launch",
  );

  let reportsOpened = 0;
  try {
    const client = instance.client;
    await unwrap(client.open(fixture), "client.open");
    const keys = buildKeystrokes(N);

    const start = Bun.nanoseconds();
    await unwrap(client.keys(keys), "client.keys");
    const end = Bun.nanoseconds();

    const wallNs = end - start;
    const wallMs = wallNs / 1e6;
    const opsPerSec = N / (wallNs / 1e9);
    const bytesPerOp = estimateBytesPerKeystroke();

    // Untimed check that the keys did what the row says: every "x" of the key sequence is in the buffer of the daemon.
    const typed = keys.filter((k) => k === "x").length;
    const before = (await Bun.file(fixture).text()).length;
    const answered = String(await unwrap(client.eval("(length (buffer-text))"), "client.eval"));
    if (Number(answered) !== before + typed) {
      throw new Error(`e2e: the buffer of the daemon has length ${answered}, expected ${before + typed} (the fixture and ${typed} typed characters)`);
    }
    // RFC-044 §6: the state of the debugger. The error report of RFC-043 phase 1 (no switch) must not have opened while the keys ran.
    reportsOpened += Number(await unwrap(client.eval("(debugger-owner-count)"), "client.eval (debugger-owner-count)"));

    if (!Number.isInteger(reportsOpened)) throw new Error(`e2e: the daemon did not say how many error reports it opened (${reportsOpened})`);
    (globalThis as { __tmaxBenchE2eReports?: number }).__tmaxBenchE2eReports = reportsOpened;
    return assertFloor({
      name: "e2e",
      size,
      opsPerSec,
      bytesPerOp,
      wallMs,
      floorMs: FLOORS_MS[size],
    });
  } finally {
    // Always tear down the daemon we spawned, even on failure. Idempotent.
    try {
      await instance.close().run();
    } catch { /* best-effort */ }
    try {
      if (existsSync(socketPath)) await fs.unlink(socketPath);
    } catch { /* fine */ }
    if (ownDir) {
      try { rmSync(ownDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  }
}
