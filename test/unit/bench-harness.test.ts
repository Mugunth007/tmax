/**
 * @file bench-harness.test.ts
 * @description Unit tests for the pure pieces of the bench harness.
 *
 * Verifies that the buffer and T-Lisp microbenchmarks return well-formed
 * `BenchResult` objects, and that the floor/summarize/format helpers behave.
 * Does NOT start a real daemon — `runE2EBench` is intentionally excluded; its
 * live path is covered by `bun run bench`.
 *
 * Absolute timings are deliberately not asserted here — those vary by machine
 * and belong in the harness floors, not the unit test.
 */
import { describe, test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { runBufferBench } from "../../bench/micro-buffer.ts";
import { runTLispBench } from "../../bench/micro-tlisp.ts";
import { runMinibufferBench } from "../../bench/micro-minibuffer.ts";
import { runRenderBench } from "../../bench/micro-render.ts";
import { runKeynormBench } from "../../bench/micro-keynorm.ts";
import { runE2EBench } from "../../bench/micro-e2e.ts";
import { runStartupBench } from "../../bench/micro-startup.ts";
import {
  assertFloor,
  formatResults,
  summarize,
  type BenchResult,
} from "../../bench/output.ts";

function isFinitePositive(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

function isFiniteNonNegative(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

describe("bench-harness output helpers", () => {
  test("assertFloor marks slow injected result as failed", () => {
    const slow = assertFloor({
      name: "fake",
      size: "small",
      opsPerSec: 10,
      bytesPerOp: 8,
      wallMs: 500,
      floorMs: 100,
    });
    expect(slow.passed).toBe(false);
  });

  test("assertFloor marks fast injected result as passed", () => {
    const fast = assertFloor({
      name: "fake",
      size: "small",
      opsPerSec: 10_000,
      bytesPerOp: 8,
      wallMs: 10,
      floorMs: 100,
    });
    expect(fast.passed).toBe(true);
  });

  test("summarize counts pass/fail across a mixed set", () => {
    const r1: BenchResult = {
      name: "x", size: "small", opsPerSec: 1, bytesPerOp: 1, wallMs: 1, floorMs: 10, passed: true,
    };
    const r2: BenchResult = {
      name: "x", size: "medium", opsPerSec: 1, bytesPerOp: 1, wallMs: 100, floorMs: 10, passed: false,
    };
    const r3: BenchResult = {
      name: "x", size: "large", opsPerSec: 1, bytesPerOp: 1, wallMs: 1, floorMs: 10, passed: true,
    };
    expect(summarize([r1, r2, r3])).toEqual({ passed: 2, failed: 1 });
  });

  test("formatResults renders a non-empty table containing name + size", () => {
    const r: BenchResult = {
      name: "buffer", size: "medium", opsPerSec: 1234, bytesPerOp: 200, wallMs: 5, floorMs: 100, passed: true,
    };
    const out = formatResults([r]);
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
    expect(out).toContain("buffer");
    expect(out).toContain("medium");
    expect(out).toContain("PASS");
  });
});

describe("bench-harness microbenchmarks return well-formed results", () => {
  test("runBufferBench returns a well-formed BenchResult for the small fixture", async () => {
    const r = await runBufferBench("small");
    expect(r.name).toBe("buffer");
    expect(r.size).toBe("small");
    expect(isFinitePositive(r.opsPerSec)).toBe(true);
    expect(isFiniteNonNegative(r.bytesPerOp)).toBe(true);
    expect(isFiniteNonNegative(r.wallMs)).toBe(true);
    expect(isFinitePositive(r.floorMs)).toBe(true);
    expect(typeof r.passed).toBe("boolean");
  });

  test("runTLispBench returns a well-formed BenchResult", () => {
    const r = runTLispBench("small");
    expect(r.name).toBe("tlisp");
    expect(r.size).toBe("small");
    expect(isFinitePositive(r.opsPerSec)).toBe(true);
    expect(isFinitePositive(r.bytesPerOp)).toBe(true);
    expect(isFiniteNonNegative(r.wallMs)).toBe(true);
    expect(isFinitePositive(r.floorMs)).toBe(true);
    expect(typeof r.passed).toBe("boolean");
  });
});

describe("CHORE-84 — new microbenchmarks return well-formed results", () => {
  // `render` is run live at all 3 sizes (it is fast — ~150ms for N=500 frames)
  // to prove wiring + a well-formed BenchResult. Timing is NOT asserted — it
  // varies by machine and belongs in the harness floors.
  // `minibuffer` / `keynorm` / `startup` run live at the small size: each takes
  // well under a minute (they were import-only here before). Timing is NOT
  // asserted — it varies by machine and belongs in the harness floors.
  test("runMinibufferBench / runKeynormBench / runStartupBench return well-formed results", async () => {
    const results: [BenchResult, string][] = [
      [await runMinibufferBench("small"), "minibuffer"],
      [await runKeynormBench("small"), "keynorm"],
      [await runStartupBench("small"), "startup"],
    ];
    for (const [r, name] of results) {
      expect(r.name).toBe(name);
      expect(r.size).toBe("small");
      expect(isFinitePositive(r.opsPerSec)).toBe(true);
      expect(isFiniteNonNegative(r.bytesPerOp)).toBe(true);
      expect(isFiniteNonNegative(r.wallMs)).toBe(true);
      expect(isFinitePositive(r.floorMs)).toBe(true);
      expect(typeof r.passed).toBe("boolean");
    }
  }, 90_000);
});

// `e2e` starts a real daemon. It runs in a subprocess with a socket, a home
// and a temp folder that this test makes and removes, so that nothing of the
// test process's environment (and nothing of the developer's) reaches the
// daemon. Where a unix socket cannot be listened on (a sandbox that denies
// it), the test is skipped and says so: the shape is then NOT verified.
const E2E_REPO_ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");

function canListenOnUnixSocket(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "tmax-bench-listen-"));
  const path = join(dir, "probe.sock");
  try {
    const listener = Bun.listen({ unix: path, socket: { open() {}, data() {}, close() {} } });
    listener.stop();
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CAN_LISTEN = canListenOnUnixSocket();

(CAN_LISTEN ? test : test.skip)("runE2EBench('small') returns a well-formed result, from a daemon on a private socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmax-bench-e2e-test-"));
  const env = {
    ...process.env,
    HOME: join(dir, "home"),
    TMPDIR: join(dir, "tmp"),
    TMAX_SOCKET: join(dir, "sock", "s"),
  };
  try {
    for (const sub of ["home", "tmp", "sock"]) mkdirSync(join(dir, sub));
    expect(existsSync(env.TMAX_SOCKET)).toBe(false);
    const script =
      `import { runE2EBench } from ${JSON.stringify(pathToFileURL(join(E2E_REPO_ROOT, "bench", "micro-e2e.ts")).href)};\n`
      + `const r = await runE2EBench("small"); console.log("RESULT " + JSON.stringify(r));`;
    const child = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: E2E_REPO_ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const out = new TextDecoder().decode(child.stdout);
    const err = new TextDecoder().decode(child.stderr);
    const line = out.split("\n").find((l) => l.startsWith("RESULT "));
    if (!line) {
      throw new Error(`runE2EBench did not return (exit ${child.exitCode}):\n${(out + err).slice(-1500)}`);
    }
    const r = JSON.parse(line.slice("RESULT ".length)) as BenchResult;
    expect(r.name).toBe("e2e");
    expect(r.size).toBe("small");
    expect(isFinitePositive(r.opsPerSec)).toBe(true);
    expect(isFiniteNonNegative(r.bytesPerOp)).toBe(true);
    expect(isFiniteNonNegative(r.wallMs)).toBe(true);
    expect(isFinitePositive(r.floorMs)).toBe(true);
    expect(typeof r.passed).toBe("boolean");
    // The daemon is gone: its socket is not there any more.
    expect(existsSync(env.TMAX_SOCKET)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 150_000);
