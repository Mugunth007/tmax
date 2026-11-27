/**
 * @file micro-heavy.ts
 * @description RFC-044 B2 — heavy commands.
 *
 * Times the commands that run many T-Lisp forms, one row per command:
 *
 * | row              | command                                                    |
 * |------------------|------------------------------------------------------------|
 * | `enter-hook`     | Enter in insert mode in a Markdown list, with its hook      |
 * | `tab-snippet`    | Tab in insert mode with a snippet behind the word          |
 * | `completion-build` | the M-x command completion build (the uncached candidate table) |
 * | `open-file`      | `(find-file-open path)`, the command behind `:e` and SPC f f |
 *
 * Every row is a fixed number of operations per sample. Each operation is
 * timed on its own and the sample is the sum, so the untimed preparation
 * between operations (typing the list item text, typing the snippet key) is
 * not counted. The state that each operation depends on is checked after the
 * operation; a command that does not do its work fails the row instead of
 * being timed.
 */

import { existsSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import type { Editor } from "../src/editor/editor.ts";
import { isolateHome, makeStartedEditor } from "./editor-harness.ts";
import { fixturePath } from "./fixtures/generate.ts";
import { completionCacheGeneration, completionCandidates, defineCompletionHelpers } from "./completion-helpers.ts";
import { workloadId } from "./results.ts";
import {
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  sample,
  summarize,
  type BenchRow,
  type NoteValue,
  type SampleOptions,
} from "./results.ts";

/** Operations per sample, per row. */
export const OPS = {
  "enter-hook": 200,
  "tab-snippet": 200,
  "completion-build": 50,
  "open-file": 20,
} as const;

export type HeavyRowName = keyof typeof OPS;

const MARKDOWN_BUFFER = "bench.md";
const MARKDOWN_TEXT = "# Bench\n\nA paragraph that is long enough to sit on a line of its own.\n\n- item a\n";
const LIST_LINE = MARKDOWN_TEXT.split("\n").findIndex((l) => l === "- item a");

const SNIPPET_BUFFER = "bench.txt";
/** One line that ends with a space, so that the snippet key typed after it is a word of its own. */
const SNIPPET_TEXT = "abc \n";
/** The snippet key. It is typed before each Tab. */
const SNIPPET_KEY = "bench";
const SNIPPET_BODY = "hello ${1:world} and ${2:more} $0\n";

/** The command that builds the M-x candidate table and caches it (the build is enumerate, filter, mapcar). */
const COMPLETION_REFRESH = "(command-completion-refresh)";

export interface HeavyOptions extends SampleOptions {
  /** Operations per sample for one row. The unit test uses the smallest size: one operation. */
  readonly ops?: Partial<Record<HeavyRowName, number>>;
  /** Restrict the run to these rows. Default: all four. */
  readonly rows?: readonly HeavyRowName[];
}

type EvalResult = { _tag: "Right"; right: unknown } | { _tag: "Left"; left: { variant?: string; message?: string } };

function evalTlisp(editor: Editor, source: string): EvalResult {
  return editor.getInterpreter().execute(source) as EvalResult;
}

function describe(result: EvalResult): string {
  return result._tag === "Left"
    ? `${result.left.variant ?? "error"}: ${result.left.message ?? "unknown"}`
    : `returned ${JSON.stringify(result.right)}`;
}

/** T-Lisp `t` is the boolean true; an empty list is not a true answer here. */
function isTrue(result: EvalResult): boolean {
  return result._tag === "Right"
    && typeof result.right === "object" && result.right !== null
    && (result.right as { type?: string }).type === "boolean"
    && (result.right as { value?: unknown }).value === true;
}

function expectTrue(editor: Editor, source: string, what: string): void {
  const r = evalTlisp(editor, source);
  if (!isTrue(r)) throw new Error(`${what} failed: (${source}) ${describe(r)}`);
}

async function press(editor: Editor, key: string): Promise<number> {
  const start = Bun.nanoseconds();
  await editor.handleKey(key);
  return (Bun.nanoseconds() - start) / 1e6;
}

/** The number of lines of the current buffer. The editor's buffer contract answers with an Either. */
function lineCount(editor: Editor): number {
  const buffer = editor.getModel().currentBuffer;
  const r = buffer?.getLineCount();
  if (!r || r._tag !== "Right") return -1;
  return r.right;
}

// ── enter-hook ────────────────────────────────────────────────────────────

async function resetToNormal(editor: Editor): Promise<void> {
  if (editor.getMode() !== "normal") await editor.handleKey("Escape");
}

/** The line the cursor is on, and the column of the cursor. */
function currentLine(editor: Editor): string {
  const model = editor.getModel();
  const line = model.currentBuffer?.getLine(model.cursorPosition.line);
  return line && line._tag === "Right" ? line.right : "";
}

/**
 * One sample: N times (type "x", Enter) in a Markdown list item. Returns the
 * summed ms of the Enters. Each Enter is checked untimed: the hook has
 * opened a new line below, that line starts with the list bullet "- ", and
 * the cursor stands right after the bullet. An Enter without that (a hook
 * that does not run) fails the sample instead of being timed.
 */
export async function enterHook(editor: Editor, ops: number): Promise<number> {
  await resetToNormal(editor);
  editor.createBuffer(MARKDOWN_BUFFER, MARKDOWN_TEXT);
  editor.activateMajorModeForFile(MARKDOWN_BUFFER);
  expectTrue(editor, '(equal (major-mode-get) "markdown")', "the Markdown major mode");
  evalTlisp(editor, `(cursor-move ${LIST_LINE} 8)`);
  await editor.handleKey("i");
  if (editor.getMode() !== "insert") throw new Error(`key "i" did not enter insert mode (mode is ${editor.getMode()})`);

  let totalNs = 0;
  for (let i = 0; i < ops; i++) {
    const lineBefore = editor.getModel().cursorPosition.line;
    await editor.handleKey("x");
    const start = Bun.nanoseconds();
    await editor.handleKey("Enter");
    totalNs += Bun.nanoseconds() - start;
    const cursor = editor.getModel().cursorPosition;
    if (editor.getMode() !== "insert") throw new Error(`Enter ${i} left insert mode (mode is ${editor.getMode()})`);
    if (cursor.line !== lineBefore + 1 || cursor.column !== 2) {
      throw new Error(`Enter ${i}: the cursor is at line ${cursor.line} column ${cursor.column}, expected line ${lineBefore + 1} column 2 (after the bullet)`);
    }
    const line = currentLine(editor);
    if (line !== "- ") throw new Error(`Enter ${i}: the new line is ${JSON.stringify(line)}, expected "- " (the list was not continued)`);
  }
  await editor.handleKey("Escape");
  return totalNs / 1e6;
}

// ── tab-snippet ───────────────────────────────────────────────────────────

/** Write one snippet for the `fundamental` major mode into the (private) HOME. */
export function installSnippet(): void {
  const dir = join(process.env.HOME ?? "", ".config", "tmax", "snippets", "fundamental");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SNIPPET_KEY), `# key: ${SNIPPET_KEY}\n# name: ${SNIPPET_KEY}\n# --\n${SNIPPET_BODY}`, "utf8");
}

async function typeSnippetKey(editor: Editor): Promise<void> {
  for (const key of SNIPPET_KEY) await editor.handleKey(key);
}

/** Put the editor in insert mode at the end of the one line of the snippet buffer, with snippet-mode on. */
async function enterSnippetBuffer(editor: Editor): Promise<void> {
  await resetToNormal(editor);
  editor.createBuffer(SNIPPET_BUFFER, SNIPPET_TEXT);
  expectTrue(editor, '(equal (major-mode-get) "fundamental")', "the fundamental major mode");
  // An expansion of an earlier operation must not be active: a Tab would then move to its next field instead of expanding.
  evalTlisp(editor, "(snippet-exit)");
  evalTlisp(editor, "(snippet-mode 1)");
  expectTrue(editor, '(minor-mode-active-p "snippet")', "snippet-mode");
  evalTlisp(editor, `(cursor-move 0 ${SNIPPET_TEXT.length - 1})`);
  await editor.handleKey("i");
}

/**
 * One sample: N times (Tab on a snippet key). Every operation starts from the
 * same state, prepared untimed: a fresh buffer, the cursor at the end of its
 * line, insert mode, and the snippet key typed. Only the Tab is timed. It is
 * checked that the Tab expanded the snippet (a field is active afterwards).
 * What the user does after the expansion (the field Tabs) belongs to the
 * next operation's preparation, not to this row.
 */
async function tabSnippet(editor: Editor, ops: number): Promise<number> {
  let totalNs = 0;
  for (let i = 0; i < ops; i++) {
    await enterSnippetBuffer(editor);
    await typeSnippetKey(editor);
    const start = Bun.nanoseconds();
    await editor.handleKey("Tab");
    totalNs += Bun.nanoseconds() - start;
    if (!isTrue(evalTlisp(editor, "(snippet-field-active-p)"))) {
      throw new Error(`Tab ${i} did not expand the snippet`);
    }
    if (editor.getMode() !== "insert") throw new Error(`Tab ${i} left insert mode (mode is ${editor.getMode()})`);
  }
  await editor.handleKey("Escape");
  return totalNs / 1e6;
}

/**
 * The snippet row. The expansion is probed once before anything is timed.
 * When the Tab does not expand the snippet on this commit, the row says so
 * and carries no samples: timing a Tab that fell through to `insert-tab`
 * would not be "Tab with a snippet".
 */
export async function tabSnippetRow(editor: Editor, ops: number, opts: HeavyOptions): Promise<BenchRow> {
  await enterSnippetBuffer(editor);
  await typeSnippetKey(editor);
  await editor.handleKey("Tab");
  const expanded = isTrue(evalTlisp(editor, "(snippet-field-active-p)"));
  await editor.handleKey("Escape");
  if (!expanded) {
    // Two facts for the reader: the form the insert handler runs (its error is
    // read here instead of swallowed), and whether the snippet was found.
    const probe = evalTlisp(editor, "(snippet-try-expand)");
    const lookup = evalTlisp(editor, `(snippet-lookup "${SNIPPET_KEY}" (major-mode-get))`);
    return {
      name: "tab-snippet",
      workload: workloadOf("tab-snippet"),
      ops,
      ran: false,
      error: `Tab did not expand the snippet on this commit: the Tab falls through to insert-tab. `
        + `(snippet-try-expand) ${describe(probe)}. (snippet-lookup "${SNIPPET_KEY}" (major-mode-get)) ${describe(lookup)}`,
      metrics: [],
    };
  }
  return {
    name: "tab-snippet",
    workload: workloadOf("tab-snippet"),
    ops,
    ran: true,
    metrics: [await sample(() => tabSnippet(editor, ops), opts)],
    notes: { snippet: SNIPPET_BODY.trimEnd() },
  };
}

// ── completion-build ──────────────────────────────────────────────────────

/** A command that the completion table must list: `find-file` is an interactive command of the core. */
const KNOWN_CANDIDATE = "find-file";

/** The names ("value" fields) of the candidates a completion build returned. Throws when the result is not a list of hashmaps. */
export function candidateNames(result: unknown): string[] {
  const list = result as { type?: string; value?: unknown } | null | undefined;
  if (!list || list.type !== "list" || !Array.isArray(list.value)) {
    throw new Error(`the completion build did not return a list, it returned ${JSON.stringify(result)}`);
  }
  return list.value.map((item) => {
    // A T-Lisp hashmap value is a Map from string keys to T-Lisp values; a candidate is (hashmap "value" name ...).
    const map = (item as { type?: string; value?: unknown } | null)?.value;
    const value = map instanceof Map ? map.get("value") : undefined;
    if (!item || (item as { type?: string }).type !== "hashmap" || !value || typeof value !== "object"
      || (value as { type?: string }).type !== "string" || typeof (value as { value?: unknown }).value !== "string") {
      throw new Error(`a completion candidate is not a hashmap with a string "value": ${JSON.stringify(item)}`);
    }
    return (value as { value: string }).value;
  });
}

/**
 * One sample: N times the real uncached completion build. Before each
 * operation, untimed, the cache is invalidated (the cached generation is set
 * to -1 in the module). The operation is the editor's own command path,
 * `executeCommandAsync`: the async evaluator, as M-x runs it. After each
 * operation, untimed: it answered, the table was rebuilt (the cached
 * generation is the registry's again), and `find-file` is among the
 * candidates.
 */
async function completionBuild(editor: Editor, ops: number): Promise<number> {
  const interp = editor.getInterpreter();
  let totalNs = 0;
  for (let i = 0; i < ops; i++) {
    evalTlisp(editor, "(bench-completion-invalidate)");
    const generation = evalTlisp(editor, "(module-registry-generation)");
    const start = Bun.nanoseconds();
    const r = await editor.executeCommandAsync(COMPLETION_REFRESH) as EvalResult | undefined;
    totalNs += Bun.nanoseconds() - start;
    if (!r || r._tag !== "Right") throw new Error(`the completion refresh ${i} failed: ${r ? describe(r) : "no result"}`);
    const cached = completionCacheGeneration(interp);
    if (generation._tag !== "Right" || cached !== (generation.right as { value: number }).value) {
      throw new Error(`the completion refresh ${i} left the cache at generation ${cached}, not at the registry's: the table was not rebuilt`);
    }
    const names = candidateNames(completionCandidates(interp));
    if (!names.includes(KNOWN_CANDIDATE)) {
      throw new Error(`the completion build returned ${names.length} candidates and "${KNOWN_CANDIDATE}" is not among them`);
    }
  }
  return totalNs / 1e6;
}

// ── open-file ─────────────────────────────────────────────────────────────

/** The first line of the fixture file, read once. */
async function firstLineOf(path: string): Promise<string> {
  const first = (await Bun.file(path).text()).split("\n")[0] ?? "";
  if (!first) throw new Error(`the fixture ${path} has no first line`);
  return first;
}

/**
 * One sample: N times `(find-file-open path)` on the editor's own command
 * path, `executeCommandAsync` (the async evaluator), as `:e` and SPC f f run
 * it. Every open is checked untimed: it answered, the current buffer is
 * `path`, and its first line is the first line of the file.
 */
async function openFile(editor: Editor, path: string, firstLine: string, ops: number): Promise<number> {
  let totalNs = 0;
  for (let i = 0; i < ops; i++) {
    const start = Bun.nanoseconds();
    const r = await editor.executeCommandAsync(`(find-file-open "${path}")`) as EvalResult | undefined;
    totalNs += Bun.nanoseconds() - start;
    if (!r || r._tag !== "Right") throw new Error(`find-file-open ${i} failed: ${r ? describe(r) : "no result"}`);
    const current = evalTlisp(editor, "(buffer-current)");
    if (current._tag === "Left" || (current.right as { value?: string }).value !== path) {
      throw new Error(`find-file-open ${i} did not switch to ${path}: ${describe(current)}`);
    }
    const buffer = editor.getModel().currentBuffer;
    const line = buffer?.getLine(0);
    if (!line || line._tag !== "Right" || line.right !== firstLine) {
      throw new Error(`find-file-open ${i}: the first line of the buffer is ${line && line._tag === "Right" ? JSON.stringify(line.right) : "missing"}, expected the first line of the file`);
    }
  }
  return totalNs / 1e6;
}

// ── the benchmark ─────────────────────────────────────────────────────────

function perOpMs(wallMs: readonly number[], ops: number): number[] {
  return wallMs.map((ms) => ms / ops);
}

/** The workload identity of each row, from what the row really runs. */
function workloadOf(name: HeavyRowName): string {
  switch (name) {
    case "enter-hook":
      return workloadId("heavy-commands", 1, { row: name, buffer: MARKDOWN_TEXT, mode: "markdown", typed: "x", key: "Enter" });
    case "tab-snippet":
      return workloadId("heavy-commands", 1, { row: name, buffer: SNIPPET_TEXT, mode: "fundamental", typed: SNIPPET_KEY, snippet: SNIPPET_BODY, key: "Tab" });
    case "completion-build":
      return workloadId("heavy-commands", 1, { row: name, path: "executeCommandAsync", command: COMPLETION_REFRESH, cache: "invalidated before each call" });
    case "open-file":
      return workloadId("heavy-commands", 1, { row: name, path: "executeCommandAsync", command: "find-file-open", fixture: "bench/fixtures/medium.txt" });
  }
}

/** What each row is, for the reader of a result file. */
const WORK_NOTE: Record<HeavyRowName, string> = {
  "enter-hook": "Enter in insert mode in a Markdown list item, with its hook (handleKey)",
  "tab-snippet": "Tab in insert mode on a snippet key (handleKey)",
  "completion-build": "(command-completion-refresh) with the cache invalidated before each call, through executeCommandAsync",
  "open-file": "(find-file-open <medium fixture>) through executeCommandAsync",
};

export async function runHeavyBench(opts: HeavyOptions = {}): Promise<BenchRow[]> {
  const wanted = opts.rows ?? (Object.keys(OPS) as HeavyRowName[]);
  // The snippet must be in the private HOME before the editor starts: the
  // snippet manager caches the list of a mode when a mode is first asked for.
  if (wanted.includes("tab-snippet")) {
    isolateHome();
    installSnippet();
  }
  const { editor, server } = await makeStartedEditor();
  try {
    defineCompletionHelpers(editor.getInterpreter());
    const rows: BenchRow[] = [];
    for (const name of wanted) {
      const ops = opts.ops?.[name] ?? OPS[name];
      if (name === "tab-snippet") {
        rows.push(await tabSnippetRow(editor, ops, opts));
        continue;
      }
      // Untimed preparation before every sample, then the timed operations.
      const workload: () => Promise<number> = name === "enter-hook"
        ? () => enterHook(editor, ops)
        : name === "completion-build"
          ? () => completionBuild(editor, ops)
          : async () => {
              const path = await fixturePath("medium");
              return openFile(editor, path, await firstLineOf(path), ops);
            };
      const wall = await sample(workload, opts);
      rows.push({
        name,
        workload: workloadOf(name),
        ops,
        ran: true,
        metrics: [wall, summarize("ms_per_op", "ms", perOpMs(wall.samples, ops))],
        notes: { workload: WORK_NOTE[name] },
      });
    }
    return rows;
  } finally {
    try { await server.shutdown(); } catch { /* best-effort */ }
  }
}
