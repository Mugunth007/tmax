/**
 * @file micro-keymodes.ts
 * @description RFC-044 B1 — keys in every mode.
 *
 * Presses 1,000 keys in-process (`editor.handleKey`, no socket) in each of
 * normal, insert, replace, visual and command-line mode. One row per mode.
 * It extends `micro-keynorm.ts`, which covers normal mode only.
 *
 * The editor fixture is the one `micro-keynorm.ts` uses (`makeStartedEditor`,
 * the small fixture). The keys that enter a mode are pressed before the
 * timer starts. The mode is read after every key: a key that leaves the mode
 * fails the benchmark instead of being counted. Every key cycle of four keys
 * gives the editor state back (cursor, line, number of lines, command line),
 * and that is checked after every cycle, so the buffer does not grow and the
 * thousandth key costs what the first cost.
 */

import { readFileSync } from "fs";
import type { Editor } from "../src/editor/editor.ts";
import { Either } from "../src/utils/task-either.ts";
import { makeStartedEditor } from "./editor-harness.ts";
import { fixturePath } from "./fixtures/generate.ts";
import { workloadId } from "./results.ts";
import {
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  sample,
  summarize,
  type BenchRow,
  type SampleOptions,
} from "./results.ts";

/** Keys per sample (RFC-044 §5.1 B1): 250 cycles of four keys. */
export const KEYS_PER_RUN = 1_000;
const BUFFER = "bench";
/** A line in the middle of the small fixture, with room on both sides. */
const START = { line: 10, column: 5 };

export type KeyedMode = "normal" | "insert" | "replace" | "visual" | "command";

export interface ModeCase {
  readonly mode: KeyedMode;
  /** Keys pressed in normal mode to enter `mode`. Not timed. */
  readonly enter: readonly string[];
  /** The keys of the timed loop. Their net cursor movement is zero. */
  readonly keys: readonly string[];
}

/**
 * The key mixes. Each one is a cycle of four keys, so 1,000 keys are 250
 * complete cycles and the run is deterministic. Each cycle brings the cursor
 * back to where it started:
 * - normal and visual: the `micro-keynorm.ts` keys (j k l h).
 * - insert: two letters, two Backspaces.
 * - replace: a letter that overwrites, a Backspace that steps back (it does
 *   not delete in replace mode), a second letter, a Backspace. The same two
 *   characters are overwritten by every cycle, so the line is steady after
 *   the first cycle.
 * - command: `wa` typed into the command line, then erased. Enter is left
 * out on purpose: it runs the command and leaves the mode.
 */
const CASES: readonly ModeCase[] = [
  { mode: "normal", enter: [], keys: ["j", "k", "l", "h"] },
  { mode: "insert", enter: ["i"], keys: ["a", "s", "Backspace", "Backspace"] },
  { mode: "replace", enter: ["R"], keys: ["a", "Backspace", "s", "Backspace"] },
  { mode: "visual", enter: ["v"], keys: ["j", "k", "l", "h"] },
  { mode: "command", enter: [":"], keys: ["w", "a", "Backspace", "Backspace"] },
];

export interface KeymodesOptions extends SampleOptions {
  /** Keys per sample. The smallest size for the unit test. */
  readonly keys?: number;
}

function setCursor(editor: Editor, line: number, column: number): void {
  const r = editor.getInterpreter().execute(`(cursor-move ${line} ${column})`);
  if (Either.isLeft(r)) throw new Error(`cursor-move failed: ${JSON.stringify(r.left)}`);
}

/** The state a key cycle must give back: the cursor, the line under it, the number of lines, the command line. */
function stateOf(editor: Editor): string {
  const model = editor.getModel();
  const line = model.currentBuffer?.getLine(START.line);
  const count = model.currentBuffer?.getLineCount();
  return JSON.stringify([
    model.cursorPosition,
    line && line._tag === "Right" ? line.right : null,
    count && count._tag === "Right" ? count.right : null,
    model.commandLine,
  ]);
}

/** Put the editor back into a known state: normal mode, a fresh buffer, the cursor at START. */
async function reset(editor: Editor, text: string): Promise<void> {
  await editor.handleKey("Escape");
  editor.createBuffer(BUFFER, text);
  setCursor(editor, START.line, START.column);
  if (editor.getMode() !== "normal") throw new Error(`reset did not reach normal mode (mode is ${editor.getMode()})`);
}

/**
 * One sample: enter the mode, press `keys` keys, leave it. Returns the ms of
 * the timed keys. The mode is read after every key. After every complete key
 * cycle from the second on, the editor state must equal the state after the
 * first cycle: a cycle that loses or gains text, or moves the cursor, fails
 * the sample instead of being timed.
 */
export async function pressKeys(editor: Editor, text: string, c: ModeCase, keys: number): Promise<number> {
  await reset(editor, text);
  const before = stateOf(editor);
  for (const key of c.enter) await editor.handleKey(key);
  if (editor.getMode() !== c.mode) {
    throw new Error(`key ${JSON.stringify(c.enter)} did not enter ${c.mode} mode (mode is ${editor.getMode()})`);
  }

  let steady: string | undefined;
  const start = Bun.nanoseconds();
  for (let i = 0; i < keys; i++) {
    await editor.handleKey(c.keys[i % c.keys.length]!);
    if (editor.getMode() !== c.mode) {
      throw new Error(`key ${i} (${JSON.stringify(c.keys[i % c.keys.length])}) left ${c.mode} mode (mode is ${editor.getMode()})`);
    }
    if ((i + 1) % c.keys.length === 0) {
      const now = stateOf(editor);
      if (steady === undefined) steady = now;
      else if (now !== steady) {
        throw new Error(`cycle ${(i + 1) / c.keys.length} in ${c.mode} mode changed the editor state: ${now} (was ${steady})`);
      }
    }
  }
  const ms = (Bun.nanoseconds() - start) / 1e6;
  // Except in replace mode (two characters are overwritten), the cycles must give the start state back.
  if (c.mode !== "replace" && steady !== before) {
    throw new Error(`a ${c.mode} cycle changed the editor state: ${steady} (was ${before})`);
  }

  await editor.handleKey("Escape");
  return ms;
}

export async function runKeymodesBench(opts: KeymodesOptions = {}): Promise<BenchRow[]> {
  const keys = opts.keys ?? KEYS_PER_RUN;
  const { editor, server } = await makeStartedEditor();
  try {
    const text = readFileSync(await fixturePath("small"), "utf8");
    const rows: BenchRow[] = [];
    for (const c of CASES) {
      const wall = await sample(() => pressKeys(editor, text, c, keys), opts);
      rows.push({
        name: c.mode,
        workload: workloadId("keys-modes", 1, { mode: c.mode, enter: c.enter, keys: c.keys, fixture: "small", start: START }),
        ops: keys,
        ran: true,
        metrics: [wall, summarize("ms_per_key", "ms", wall.samples.map((ms) => ms / keys))],
        notes: { keys: c.keys.join(" "), fixture: "small" },
      });
    }
    return rows;
  } finally {
    try { await server.shutdown(); } catch { /* best-effort */ }
  }
}
