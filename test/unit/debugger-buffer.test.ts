import { afterAll, describe, expect, test } from "bun:test";
import { createEditorFixture, executeTlisp, expectRight } from "../helpers/editor-fixture.ts";
import type { EditorFixture } from "../helpers/editor-fixture.ts";
import type { Editor } from "../../src/editor/editor.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";
import { runInScope } from "../../src/tlisp/evaluation-scope.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * RFC-043, Phase 1, items 11 and 12: the report buffer `*Backtrace:<owner>*`,
 * the rule of section 5.8 for when it opens, its rows and their folding, the
 * keys of backtrace-mode, the retained revision a location opens, and the
 * short form of a value (R1). The T-Lisp side of the debugger.
 */

const OWNER = "frame-1";
const NAME = "*Backtrace:frame-1*";

/** Run a command for an owner and let its error be reported. */
const run = (ed: Editor, command: string, owner = OWNER): Promise<void> =>
  runInScope({ origin: "command", owner }, () => ed.executeCommandAsync(command)).catch(() => undefined) as Promise<void>;

/** Send a key, as the daemon does for a key of a frame. */
const press = (ed: Editor, key: string, owner = OWNER): Promise<void> =>
  runInScope({ origin: "command", owner }, () => ed.handleKey(key)).catch(() => undefined) as Promise<void>;

/** Bind `M-d` (unbound in normal mode) to a failing expression. */
const bindFailingKey = (ed: Editor, expression: string): void => {
  executeTlisp(ed, `(key-bind "M-d" ${JSON.stringify(expression)} "normal")`);
};

/** Run an M-x command with real keys, as the frame OWNER. */
const mx = async (ed: Editor, name: string, owner = OWNER): Promise<void> => {
  await press(ed, " ", owner);
  await press(ed, ";", owner);
  for (const ch of name) await press(ed, ch, owner);
  await press(ed, "Enter", owner);
};

const str = (ed: Editor, expression: string): string => String(executeTlisp(ed, expression).value);

/** The text of a buffer by name, without switching to it. */
const textOf = (ed: Editor, name: string): string | undefined => {
  const buffer = ed.getState().buffers?.get(name);
  return buffer ? expectRight(buffer.getContent()) : undefined;
};

const lines = (ed: Editor, name = NAME): string[] => (textOf(ed, name) ?? "<no buffer>").split("\n");

const status = (ed: Editor): string => str(ed, "(editor-status)");

/** One window as [id, buffer, line, column]. */
type Window = [string, string, number, number];
const windows = (ed: Editor): Window[] =>
  (executeTlisp(ed, "(window-list)").value as TLispValue[]).map((entry) => {
    const fields = (entry.value as TLispValue[]).map((field) => field.value);
    return [fields[1], fields[2], fields[3], fields[4]] as Window;
  });

const cursor = (ed: Editor): [number, number] => [Number(str(ed, "(cursor-line)")), Number(str(ed, "(cursor-column)"))];

/** The hook ran without an error of its own: TypeScript writes that to *Messages*. */
const expectHookClean = (ed: Editor): void => {
  const failures = ed.getMessageLog().getEntries().filter((entry) => String(entry.text ?? "").includes("debugger-on-error failed"));
  expect(failures.map((entry) => entry.text)).toEqual([]);
};

/** Make a buffer the current one, with the cursor on a known line. */
const openCode = (ed: Editor): void => {
  ed.createBuffer("code.txt", "alpha\nbeta\ngamma");
  executeTlisp(ed, '(buffer-switch "code.txt")');
  executeTlisp(ed, "(cursor-move 1 2)");
};

const THREE_LEVELS = `
  (defun dbg-level1 (a) (dbg-level2 (+ a 1)))
  (defun dbg-level2 (b) (dbg-level3 (list b b)))
  (defun dbg-level3 (c) undefined-inside-level3)`;

const reportField = (ed: Editor, owner: string, field: string): TLispValue =>
  executeTlisp(ed, `(hashmap-get (debugger-last-report "${owner}") "${field}")`) as TLispValue;

const text = (value: TLispValue | undefined): string => (value?.value as string) ?? "";
const numberOf = (value: TLispValue | undefined): number => (value?.value as number) ?? -1;

/** A location of the report as [file, line, column], counting from 1. */
const location = (ed: Editor, path: string): [string, number, number] => {
  const field = (name: string) => executeTlisp(ed, `(hashmap-get ${path} "${name}")`);
  return [
    text(executeTlisp(ed, `(hashmap-get ${path} "file")`)),
    numberOf(executeTlisp(ed, `(hashmap-get ${path} "line")`)),
    numberOf(executeTlisp(ed, `(hashmap-get ${path} "column")`)),
  ];
};
const revision = (ed: Editor, path: string): string => text(executeTlisp(ed, `(hashmap-get ${path} "revision")`));

/** The buffer of a module and a revision, named as the debugger names it. */
const sourceName = (ed: Editor, module: string, rev: string): string => `*Source:${module}:${rev}*`;

describe("RFC-043 phase 1: the report buffer", () => {
  test("check 1: an error three calls deep lists three rows, the nearest first, each with its call location and its arguments", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, THREE_LEVELS);

    await run(ed, "(dbg-level1 5)");

    // THREE_LEVELS starts with a newline: its defuns are on lines 2, 3 and 4,
    // and the command that fails is a string of its own.
    expect(lines(ed)).toEqual([
      "[TL1001] Undefined symbol: undefined-inside-level3 — run — <string>:4 — seen 1 time",
      "1  dbg-level3  <string>:3  ((6 6))",
      "2  dbg-level2  <string>:2  (6)",
      "3  dbg-level1  <string>:1  (5)",
    ]);
    expectHookClean(ed);
  });

  test("the buffer is made the way *Help* is: read-only, in backtrace-mode, shown in the window that ran the command", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);

    await run(ed, "(car 1)");

    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(str(ed, "(major-mode-get)")).toBe("backtrace");
    expect(executeTlisp(ed, "(buffer-read-only-p)").value).toBe(true);
    expect(ed.getMode()).toBe("normal");
    expect(cursor(ed)).toEqual([0, 0]);
    expect(windows(ed).map((window) => window[1])).toEqual([NAME]);
    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 1 time");
    // The definition location is kept in the report and not shown in the row.
    expect(lines(ed).slice(1)).toEqual(["… 1 editor frame …"]);
    expectHookClean(ed);
  });

  test("check 10: the same error while the report is shown counts on the first line, and the buffer and the cursor do not move", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    await run(ed, "(car 1)");
    await press(ed, "j");
    const before = lines(ed);

    for (let i = 0; i < 9; i++) await run(ed, "(car 1)");

    expect(lines(ed).slice(1)).toEqual(before.slice(1));
    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 10 times");
    expect(cursor(ed)).toEqual([1, 0]);
    expect(windows(ed).map((window) => window[1])).toEqual([NAME]);
    expectHookClean(ed);
  });

  test("the same error while the report is shown in another window: that window counts, and the buffer being edited does not move", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    bindFailingKey(ed, "(car 1)");
    await press(ed, "M-d");
    await press(ed, "j");
    // The user goes on editing in a second window while the report stays open.
    executeTlisp(ed, '(split-window "vertical")');
    executeTlisp(ed, "(window-next)");
    executeTlisp(ed, '(buffer-switch "code.txt")');
    executeTlisp(ed, "(cursor-move 1 2)");

    await press(ed, "M-d");

    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 2 times");
    expect(str(ed, "(buffer-current)")).toBe("code.txt");
    expect(cursor(ed)).toEqual([1, 2]);
    expect(str(ed, "(window-current)")).toBe("1");
    expect(windows(ed)[0]).toEqual(["window-main", NAME, 1, 0]);
    expectHookClean(ed);
  });

  test("q closes the report and puts back the buffer and the point the owner had; the report and the buffer stay", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    const before = lines(ed, "code.txt");

    await run(ed, "(car 1)");
    await press(ed, "q");

    expect(str(ed, "(buffer-current)")).toBe("code.txt");
    expect(cursor(ed)).toEqual([1, 2]);
    expect(windows(ed).map((window) => window[1])).toEqual(["code.txt"]);
    expect(lines(ed, "code.txt")).toEqual(before);
    expect(textOf(ed, NAME)).toContain("car requires a list argument");
    expect(str(ed, '(debugger-last-report "frame-1")')).not.toBe("nil");
    expect(status(ed)).toContain("seen 1 time");
    expectHookClean(ed);
  });

  test("after q the same error only sets the status line, with the count", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    await run(ed, "(car 1)");
    await press(ed, "q");
    const report = textOf(ed, NAME);

    await run(ed, "(car 1)");
    await run(ed, "(car 1)");

    expect(str(ed, "(buffer-current)")).toBe("code.txt");
    expect(windows(ed).map((window) => window[1])).toEqual(["code.txt"]);
    expect(textOf(ed, NAME)).toBe(report);
    expect(status(ed)).toBe("[TL4001] car requires a list argument (seen 3 times)");
    expectHookClean(ed);
  });

  test("after q a different error puts its report in the same buffer and opens the window again", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    await run(ed, "(car 1)");
    await press(ed, "q");

    await run(ed, "(+ 1 \"x\")");

    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(windows(ed).map((window) => window[1])).toEqual([NAME]);
    expect(lines(ed)).toEqual([
      "[TL4001] + requires numeric arguments — run — <string>:1 — seen 1 time",
      "… 1 editor frame …",
    ]);
    expect(str(ed, "(major-mode-get)")).toBe("backtrace");
    expectHookClean(ed);
  });

  test("M-x debugger-last-error opens the latest report of the owner in that buffer", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    await run(ed, "(car 1)");
    await press(ed, "q");
    await run(ed, "(car 1)");

    await mx(ed, "debugger-last-error");

    expect(ed.getMode()).toBe("normal");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 2 times");
    expect(cursor(ed)).toEqual([0, 0]);
    expect(windows(ed).map((window) => window[1])).toEqual([NAME]);
    expectHookClean(ed);
  });

  test("check 10: a key that fails ten times opens the buffer once; after q the status line counts; last-error reopens; a different error opens", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    bindFailingKey(ed, "(car 1)");

    await press(ed, "M-d");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    await press(ed, "j");
    for (let i = 0; i < 9; i++) await press(ed, "M-d");

    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 10 times");
    expect(cursor(ed)).toEqual([1, 0]);
    await press(ed, "q");
    expect(str(ed, "(buffer-current)")).toBe("code.txt");
    expect(status(ed)).toBe("[TL4001] car requires a list argument (seen 10 times)");

    await press(ed, "M-d");
    expect(str(ed, "(buffer-current)")).toBe("code.txt");
    expect(status(ed)).toBe("[TL4001] car requires a list argument (seen 11 times)");

    await mx(ed, "debugger-last-error");
    expect(lines(ed)[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 11 times");

    bindFailingKey(ed, "(cdr 1)");
    await press(ed, "q");
    await press(ed, "M-d");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(lines(ed)).toEqual([
      "[TL4001] cdr requires a list argument — run — <string>:1 — seen 1 time",
      "… 1 editor frame …",
    ]);
    expectHookClean(ed);
  });

  test("j and k move, and stop at the ends", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, THREE_LEVELS);
    await run(ed, "(dbg-level1 5)");

    await press(ed, "k");
    expect(cursor(ed)).toEqual([0, 0]);
    await press(ed, "j");
    await press(ed, "j");
    expect(cursor(ed)).toEqual([2, 0]);
    for (let i = 0; i < 5; i++) await press(ed, "j");
    expect(cursor(ed)).toEqual([3, 0]);
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expectHookClean(ed);
  });

  test("the phase of the error is on the first line: a read error and a macro error", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;

    await run(ed, "(car");
    expect(lines(ed)[0]).toBe("[TL0001] Expected ')' to close list — read — <string>:1 — seen 1 time");

    executeTlisp(ed, '(defmacro dbg-expansion () (error "expansion"))');
    await press(ed, "q");
    await run(ed, "(dbg-expansion)");
    expect(lines(ed)[0]).toBe('[TL4001] "expansion" — macro — <string>:1 — seen 1 time');
    expect(lines(ed)[1]).toBe("… 1 editor frame …");
    expectHookClean(ed);
  });

  test("R4: a run of editor and builtin frames is folded into one row, and Tab shows them", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, '(require-module "std/strings")');
    executeTlisp(ed, `
      (defun user-calls-core () (editor/commands/grep/grep-exact-keys-p 1 (list "a")))
      (defun user-calls-embedded () (join "x" (car 1)))`);

    await run(ed, "(user-calls-core)", "frame-core");
    const failure = '(hashmap-get (debugger-last-report "frame-core") "failure")';
    const [file, line] = location(ed, failure);
    expect(file).toMatch(/src\/tlisp\/core\/commands\/grep\.tlisp$/);
    expect(lines(ed, "*Backtrace:frame-core*")).toEqual([
      `[TL4001] hashmap-keys argument must be a hash-map — run — ${file}:${line} — seen 1 time`,
      "… 2 editor frames …",
      "1  user-calls-core  <string>:1  ()",
    ]);

    // Tab on the folded row shows the editor frames, nearest first. The
    // call of grep-exact-keys-p is in the user's string; the one of
    // hashmap-keys is in the module, where the failure is.
    await press(ed, "j");
    await press(ed, "Tab");
    expect(lines(ed, "*Backtrace:frame-core*").slice(1)).toEqual([
      "… 2 editor frames …",
      `      1  hashmap-keys  ${file}:${line}  (1)`,
      // A frame is named as it was called: here by its qualified name.
      `      2  editor/commands/grep/grep-exact-keys-p  <string>:2  (1 ("a"))`,
      "1  user-calls-core  <string>:1  ()",
    ]);
    // Enter on an editor frame opens its call location too.
    await press(ed, "j");
    await press(ed, "Enter");
    const source = [...ed.getState().buffers!.keys()].find((name) => name.startsWith("*Source:"));
    expect(source).toBeDefined();
    expect(textOf(ed, source!)).toContain("(hashmap-keys hmap)");
    expect(str(ed, "(window-count)")).toBe("2");
    expect(str(ed, "(buffer-current)")).toBe("*Backtrace:frame-core*");
    await press(ed, "q");
    expect(str(ed, "(window-count)")).toBe("1");

    // Tab again folds them. The command opens the report of the frame that
    // runs it.
    await mx(ed, "debugger-last-error", "frame-core");
    expect(lines(ed, "*Backtrace:frame-core*")).toHaveLength(3);
    expectHookClean(ed);
  });

  test("an error in an embedded module is an editor frame, folded with the builtin under it", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, '(require-module "std/strings")');
    // The embedded function itself fails, inside string-join: both are folded.
    executeTlisp(ed, '(defun user-calls-embedded () (join "x" 1))');

    await run(ed, "(user-calls-embedded)", "frame-emb");

    expect(lines(ed, "*Backtrace:frame-emb*").slice(1)).toEqual([
      "… 2 editor frames …",
      "1  user-calls-embedded  <string>:1  ()",
    ]);
    await press(ed, "j");
    await press(ed, "Tab");
    // The call of string-join is in the embedded text, line 6; the call of
    // join is in the user's string.
    expect(lines(ed, "*Backtrace:frame-emb*").slice(1)).toEqual([
      "… 2 editor frames …",
      `      1  string-join  <embedded:std/strings>:6  ("x" 1)`,
      `      2  join  <string>:1  ("x" 1)`,
      "1  user-calls-embedded  <string>:1  ()",
    ]);
    const embedded = location(ed, '(hashmap-get (nth 0 (hashmap-get (debugger-last-report "frame-emb") "frames")) "call")');
    expect(embedded[0]).toBe("<embedded:std/strings>");
    // join is classed by the module it was written in: the embedded text.
    expect(text(executeTlisp(ed, '(hashmap-get (hashmap-get (nth 1 (hashmap-get (debugger-last-report "frame-emb") "frames")) "definition") "origin")'))).toBe("embedded");
    expectHookClean(ed);
  });

  test("Tab on a row shows the arguments one per line and the local variables of the snapshot, one more level deep; Tab folds them", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, `
      (defun dbg-locals (n)
        (let ((local (+ n 1))
              (deep (list (list (list 1 2)) (hashmap "k" (hashmap "j" 2)))))
          (car n)))`);

    await run(ed, "(dbg-locals 41)");

    expect(lines(ed).slice(1)).toEqual([
      "… 1 editor frame …",
      "1  dbg-locals  <string>:1  (41)",
    ]);
    await press(ed, "j");
    await press(ed, "j");
    await press(ed, "Tab");
    const shown = lines(ed);
    expect(shown.slice(1, 3)).toEqual(["… 1 editor frame …", "1  dbg-locals  <string>:1  (41)"]);
    expect(shown.slice(3).sort()).toEqual([
      "      arg 1: 41",
      "      local deep: (((1 2)) {k {j 2}})",
      "      local local: 42",
      "      local n: 41",
    ]);
    expect(cursor(ed)).toEqual([2, 0]);

    await press(ed, "Tab");
    expect(lines(ed).slice(1)).toEqual(["… 1 editor frame …", "1  dbg-locals  <string>:1  (41)"]);
    expect(cursor(ed)).toEqual([2, 0]);
    expectHookClean(ed);
  });

  test("Enter on the first line opens the failure location: the revision that was retained, read-only, labelled, at the captured line", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    const definition = "(defun retained-fn (x)\n  (car x))";
    executeTlisp(ed, definition);

    await run(ed, "(retained-fn 1)");

    expect(lines(ed)).toEqual([
      "[TL4001] car requires a list argument — run — <string>:2 — seen 1 time",
      "… 1 editor frame …",
      "1  retained-fn  <string>:1  (1)",
    ]);
    await press(ed, "Enter");

    const source = [...ed.getState().buffers!.keys()].find((name) => name.startsWith("*Source:"));
    expect(source).toBeDefined();
    const failure = '(hashmap-get (debugger-last-report "frame-1") "failure")';
    const rev = revision(ed, failure);
    expect(source).toBe(sourceName(ed, "<string>", rev));
    // The buffer holds the text that was evaluated, not anything else.
    expect(textOf(ed, source!)).toBe(`;; <string> — string — revision ${rev}, as loaded\n${definition}`);
    expect(str(ed, "(window-count)")).toBe("2");
    // The cursor of the source window is on the captured line, one line lower
    // under the label, at the captured column.
    const [, line, column] = location(ed, failure);
    expect(line).toBe(2);
    expect(windows(ed).map((window) => window.slice(0, 4))).toEqual([["window-main", NAME, 0, 0], ["window-1", source!, line, column - 1]]);
    // The source buffer is read-only.
    executeTlisp(ed, `(buffer-switch "${source}")`);
    expect(executeTlisp(ed, "(buffer-read-only-p)").value).toBe(true);
    executeTlisp(ed, `(buffer-switch "${NAME}")`);
    // The report stays open, with the focus, and q puts the layout back.
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(cursor(ed)).toEqual([0, 0]);
    await press(ed, "q");
    expect(str(ed, "(window-count)")).toBe("1");
    expect(textOf(ed, NAME)).toContain("retained-fn");
    expectHookClean(ed);
  });

  test("check 14 and 16: a module from a user root opens at the revision that was loaded, not at the file changed on disk", async () => {
    const root = mkdtempSync(join(tmpdir(), "tmax-debugger-"));
    const file = join(root, "dbgmod.tlisp");
    // Line 5 holds an anonymous function, written in the module.
    const loaded = '(defmodule dbgmod\n  (export dbg-fn dbg-anon)\n  (defun dbg-fn (a)\n    (car a))\n  (defun dbg-anon () (funcall (lambda (z) (car z)) 1))\n  (provide "dbgmod"))\n';
    writeFileSync(file, loaded);
    const previousPath = process.env.TLISP_PATH;
    process.env.TLISP_PATH = root;
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    try {
      executeTlisp(ed, '(require-module "dbgmod")');
      await run(ed, "(dbg-fn 1)");

      expect(lines(ed)).toEqual([
        `[TL4001] car requires a list argument — run — ${file}:4 — seen 1 time`,
        "… 1 editor frame …",
        `1  dbg-fn  <string>:1  (1)`,
      ]);
      const failure = '(hashmap-get (debugger-last-report "frame-1") "failure")';
      const rev = revision(ed, failure);
      expect(rev).not.toBe("");
      expect(text(executeTlisp(ed, `(hashmap-get ${failure} "origin")`))).toBe("user");

      await press(ed, "Enter");
      const source = [...ed.getState().buffers!.keys()].find((name) => name.startsWith("*Source:"));
      expect(source).toBe(sourceName(ed, "dbgmod", rev));
      expect(textOf(ed, source!)).toBe(`;; dbgmod — user — revision ${rev}, as loaded\n${loaded}`);
      // The cursor of the source window is at the captured position: line 4
      // of the file, one line lower under the label.
      const [, line, column] = location(ed, failure);
      expect(line).toBe(4);
      expect(windows(ed).map((window) => window.slice(1, 4))).toEqual([[NAME, 0, 0], [source!, line, column - 1]].sort());

      // The file changes on disk after it was loaded.
      writeFileSync(file, '(defmodule dbgmod\n  (export dbg-fn dbg-anon)\n  (defun dbg-fn (a)\n    (cdr a))\n  (defun dbg-anon () (funcall (lambda (z) (car z)) 1))\n  (provide "dbgmod"))\n');
      await press(ed, "q");
      await mx(ed, "debugger-last-error");
      await press(ed, "Enter");
      expect(textOf(ed, source!)).toBe(`;; dbgmod — user — revision ${rev}, as loaded\n${loaded}`);

      // check 17: an anonymous function written in a user module is a user
      // frame: it is open, and it has no call location of its own.
      await press(ed, "q");
      await run(ed, "(dbg-anon)");
      const anonymous = '(nth 1 (hashmap-get (debugger-last-report "frame-1") "frames"))';
      expect(text(executeTlisp(ed, `(hashmap-get (hashmap-get ${anonymous} "definition") "origin")`))).toBe("user");
      expect(lines(ed).slice(1)).toEqual([
        "… 1 editor frame …",
        "1  <anonymous>  no source  (1)",
        "… 1 editor frame …",
        "2  dbg-anon  <string>:1  ()",
      ]);
      await press(ed, "j");
      await press(ed, "j");
      await press(ed, "Enter");
      expect(status(ed)).toBe("No source for this frame");
      expectHookClean(ed);
    } finally {
      if (previousPath === undefined) delete process.env.TLISP_PATH;
      else process.env.TLISP_PATH = previousPath;
      fixture.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Enter on a row opens the call location of that frame, in a second window, and the report buffer stays open", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    openCode(ed);
    const definition = "(defun row-fn (x)\n  (car x))";
    executeTlisp(ed, definition);

    await run(ed, "(row-fn 7)");

    await press(ed, "j");
    await press(ed, "j");
    await press(ed, "Enter");

    const source = [...ed.getState().buffers!.keys()].find((name) => name.startsWith("*Source:"));
    // The call was in the command string: that revision opens, at line 1.
    const call = '(hashmap-get (nth 1 (hashmap-get (debugger-last-report "frame-1") "frames")) "call")';
    const callRevision = revision(ed, call);
    expect(callRevision).not.toBe(revision(ed, '(hashmap-get (debugger-last-report "frame-1") "failure")'));
    expect(source).toBe(sourceName(ed, "<string>", callRevision));
    expect(textOf(ed, source!)).toContain("\n(row-fn 7)");
    expect(textOf(ed, source!)).not.toContain("defun row-fn");
    expect(executeTlisp(ed, "(buffer-read-only-p)").value).toBe(true);
    expect(windows(ed).map((window) => window[1]).sort()).toEqual([NAME, source!].sort());
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(cursor(ed)).toEqual([2, 0]);

    // A second Enter reuses the source window for the other revision.
    await press(ed, "k");
    await press(ed, "k");
    await press(ed, "Enter");
    expect(str(ed, "(window-count)")).toBe("2");
    const failureSource = [...ed.getState().buffers!.keys()].find((name) => name.startsWith("*Source:") && name !== source);
    expect(textOf(ed, failureSource!)).toContain("\n  (car x)");
    expect(str(ed, "(buffer-current)")).toBe(NAME);

    // q closes the source window and puts the code buffer back.
    await press(ed, "q");
    expect(str(ed, "(window-count)")).toBe("1");
    expect(windows(ed).map((window) => window[1])).toEqual(["code.txt"]);
    expect(cursor(ed)).toEqual([1, 2]);
    expectHookClean(ed);
  });

  test("check 16: when the retained revision is not available, the status line names the module and the report stays open", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    const gone = (line: number) => `(hashmap "module" "gone-mod" "origin" "user" "file" "/x/gone-mod.tlisp" "line" ${line} "column" 1 "revision" "r-missing")`;
    executeTlisp(ed, `
      (editor/commands/debugger/debugger-on-error
        (hashmap "owner" "frame-1" "count" 1 "code" "TL4001" "message" "forged" "phase" "run"
                 "failure" ${gone(3)}
                 "frames" (list (hashmap "name" "gone-fn" "native" nil "args" (list) "call" ${gone(2)}
                                        "definition" nil "bindings" (list) "unavailable" (list)))
                 "omitted" 0 "limits" (list) "minimal" nil))`);

    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(lines(ed)).toEqual([
      "[TL4001] forged — run — /x/gone-mod.tlisp:3 — seen 1 time",
      "1  gone-fn  /x/gone-mod.tlisp:2  ()",
    ]);

    await press(ed, "Enter");
    expect(status(ed)).toBe("Source of gone-mod is not available (revision r-missing)");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(str(ed, "(window-count)")).toBe("1");
    await press(ed, "j");
    await press(ed, "Enter");
    expect(status(ed)).toBe("Source of gone-mod is not available (revision r-missing)");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(str(ed, "(window-count)")).toBe("1");
    expect([...ed.getState().buffers!.keys()].filter((name) => name.startsWith("*Source:"))).toEqual([]);
    expectHookClean(ed);
  });

  test("check 15: a row without a captured call location says No source for this frame", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;

    await run(ed, "(funcall (lambda (z) (car z)) 1)");

    expect(lines(ed)).toEqual([
      "[TL4001] car requires a list argument — run — <string>:1 — seen 1 time",
      "… 1 editor frame …",
      "1  <anonymous>  no source  (1)",
      "… 1 editor frame …",
    ]);
    await press(ed, "j");
    await press(ed, "j");
    await press(ed, "Enter");
    expect(status(ed)).toBe("No source for this frame");
    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expect(str(ed, "(window-count)")).toBe("1");
    expectHookClean(ed);
  });

  test("check 5: older frames that the limit left out are named with their limit", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, "(defun dbg-deep (n) (if (= n 0) (car 1) (+ 1 (dbg-deep (- n 1)))))");

    await run(ed, "(dbg-deep 400)");

    const shown = lines(ed);
    expect(Number(text(reportField(ed, OWNER, "omitted")))).toBe(146);
    // 256 frames are kept: car and 255 of dbg-deep, the nearest (n = 0) first.
    expect(shown.slice(1, 3)).toEqual(["… 1 editor frame …", "1  dbg-deep  <string>:1  (0)"]);
    expect(shown).toHaveLength(1 + 1 + 255 + 2);
    expect(shown.slice(-2)).toEqual([
      "… 146 older frames were not captured",
      "Limits reached: frames",
    ]);
    expectHookClean(ed);
  });

  test("two owners have their own buffer and their own count, and q in one closes that report only", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;

    await run(ed, "(car 1)", "frame-a");
    await run(ed, "(car 1)", "frame-a");
    await run(ed, "(+ 1 \"x\")", "frame-b");

    expect(lines(ed, "*Backtrace:frame-a*")[0]).toBe("[TL4001] car requires a list argument — run — <string>:1 — seen 2 times");
    expect(lines(ed, "*Backtrace:frame-b*")[0]).toBe("[TL4001] + requires numeric arguments — run — <string>:1 — seen 1 time");
    expect(str(ed, "(buffer-current)")).toBe("*Backtrace:frame-b*");

    await press(ed, "q", "frame-b");

    expect(str(ed, "(buffer-current)")).toBe("*Backtrace:frame-a*");
    expect(textOf(ed, "*Backtrace:frame-b*")).toContain("+ requires numeric arguments");
    expect(str(ed, '(debugger-last-report "frame-b")')).not.toBe("nil");
    expectHookClean(ed);
  });

  test("the hook runs for the single owner of the editor too", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;

    // A key that reaches the editor with no scope of a frame: it runs for
    // the single owner of the editor.
    bindFailingKey(ed, "(car 1)");
    await ed.handleKey("M-d").catch(() => undefined);

    expect(str(ed, "(buffer-current)")).toBe("*Backtrace:editor*");
    expectHookClean(ed);
  });

  test("check 7, the rule for the editor's own errors: a refusal of the editor does not open the report; the buffer stays and the status line says what happened", async () => {
    // `x` in a read-only buffer is the error "Buffer is read-only", made in
    // the code of the editor. Before the debugger it was a status line. The
    // report is kept for `debugger-last-error`, and it does not open.
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, '(progn (buffer-insert "alpha") (buffer-set-read-only t "*scratch*"))');

    await press(ed, "x");
    await press(ed, "x");

    expect(str(ed, "(buffer-current)")).toBe("*scratch*");
    expect(status(ed)).toContain("read-only");
    expect(status(ed)).not.toContain("seen");
    expect(executeTlisp(ed, `(debugger-last-report "${OWNER}")`).type).toBe("hashmap");
    expectHookClean(ed);
  });

  test("a failure in code that was evaluated, with only builtins on the stack, opens the report", async () => {
    // The error is the user's: the failure location is a string that was
    // evaluated, though no function of the user is on the stack.
    const fixture = await createEditorFixture();
    const ed = fixture.editor;

    await run(ed, "(car 1)");

    expect(str(ed, "(buffer-current)")).toBe(NAME);
    expectHookClean(ed);
  });

  test("an evaluation that TypeScript starts on its own is not a command: no report opens, and the reporting function writes nothing", async () => {
    // The highlighting of each visible line is a command that TypeScript
    // starts. When it fails, the report of an owner must not open under the
    // user: before, the hook ran once for each line of the window.
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    executeTlisp(ed, "(defun syntax-highlight-line (i) (car 1))");
    executeTlisp(ed, '(buffer-switch "*scratch*")');
    let hookCalls = 0;
    const hook = ed.getInterpreter().globalEnv.lookup("debugger-on-error");
    ed.getInterpreter().globalEnv.define("debugger-on-error", {
      ...hook!,
      value: () => {
        hookCalls += 1;
        return { _tag: "Right", right: { type: "nil" } };
      },
    } as TLispValue);

    const messages = (): number =>
      ed.getMessageLog().getEntries().filter((entry) => String(entry.text ?? "").includes("car requires a list argument")).length;

    // The command boundary writes the error of each failing command, as it
    // did before the debugger. The reporting function must add no line.
    ed.recomputeHighlights();
    const afterOne = messages();
    ed.recomputeHighlights();

    expect(hookCalls).toBe(0);
    expect(str(ed, "(buffer-current)")).toBe("*scratch*");
    expect(afterOne).toBeGreaterThan(0);
    expect(messages()).toBe(afterOne * 2);
  });
});

describe("RFC-043 phase 1: the short form of a value (R1)", () => {
  const short = (ed: Editor, expression: string, depth = 0): string =>
    str(ed, `(editor/commands/debugger/debugger-short-value ${expression} ${depth})`);

  test("a list shows at most ten elements, then …", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    expect(short(ed, "(list 1 2 3 4 5 6 7 8 9 10 11 12)")).toBe("(1 2 3 4 5 6 7 8 9 10 …)");
    expect(short(ed, "(list 1 2 3)")).toBe("(1 2 3)");
    expect(short(ed, "(list)")).toBe("()");
    fixture.dispose();
  });

  test("a value is shown two levels deep; one more level shows one more", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    // The list, its elements, and the elements of those: two levels.
    expect(short(ed, "(list (list (list 1 2)) (list 3 4) (hashmap \"k\" (hashmap \"j\" 2)) 5)")).toBe("(((…)) (3 4) {k {…}} 5)");
    expect(short(ed, "(list (list (list 1 2)) (list 3 4) (hashmap \"k\" (hashmap \"j\" 2)) 5)", -1)).toBe("(((1 2)) (3 4) {k {j 2}} 5)");
    expect(short(ed, "(hashmap \"a\" (list 1 (list 2 3)))")).toBe("{a (1 (…))}");
    fixture.dispose();
  });

  test("one line of at most 80 characters, and scalars without structure", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    const long = short(ed, `"${"ab".repeat(80)}"`);
    expect(long).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
    expect(short(ed, "nil")).toBe("nil");
    expect(short(ed, "t")).toBe("t");
    expect(short(ed, "-3")).toBe("-3");
    expect(short(ed, "'foo/bar")).toBe("foo/bar");
    expect(short(ed, '"a\\nb"')).toBe("\"a\\nb\"");
    fixture.dispose();
  });

  test("markers of the snapshot: … for truncated, <cycle> for a back-reference, the description of an opaque value", async () => {
    const fixture = await createEditorFixture();
    const ed = fixture.editor;
    expect(short(ed, '(hashmap "type" "truncated" "limit" "nodes")')).toBe("…");
    expect(short(ed, '(hashmap "type" "back-reference" "id" 4)')).toBe("<cycle>");
    expect(short(ed, '(hashmap "type" "opaque" "description" "#<function car>")')).toBe("#<function car>");
    // A function argument and a shared value come as markers in a report.
    executeTlisp(ed, "(defvar dbg-shared (list 1 2))");
    executeTlisp(ed, "(defun dbg-markers (a b c) (car 1))");
    await run(ed, "(dbg-markers car dbg-shared dbg-shared)");
    expect(lines(ed)[2]).toBe("1  dbg-markers  <string>:1  (#<function car> (1 2) <cycle>)");
    fixture.dispose();
  });
});
