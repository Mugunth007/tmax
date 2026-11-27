import { describe, test, expect } from "bun:test";
import { createStartedEditor, executeTlisp, type expectTlispString } from "../helpers/editor-fixture.ts";
import type { Editor } from "../../src/editor/editor.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";
import type { EvalError } from "../../src/error/types.ts";
import { runInScope } from "../../src/tlisp/evaluation-scope.ts";
import { Either } from "../../src/utils/task-either.ts";
import { createFunction, createNil } from "../../src/tlisp/values.ts";

/**
 * RFC-043, Phase 1, item 9 and section 5.8: one reporting function with the
 * origin and the owner of an error. A command with an owner calls the hook
 * `debugger-on-error` with the report. An eval request and a callback do
 * not. A caught error makes no report.
 */

type Hashmap = { type: "hashmap"; value: Map<string, TLispValue> };

/** A T-Lisp hashmap, a list and a string as plain values. */
const map = (value: TLispValue | undefined): Map<string, TLispValue> => (value as Hashmap).value;
const list = (value: TLispValue | undefined): TLispValue[] => (value as { value: TLispValue[] }).value;
const text = (value: TLispValue | undefined): string => (value as { value: string }).value;
const number = (value: TLispValue | undefined): number => (value as { value: number }).value;

/** The facts of one report, as the hook received it. */
interface Received {
  message: string;
  code: string;
  phase: string;
  owner: string;
  count: number;
  frames: string[];
  failure: string | null;
}

const read = (report: TLispValue): Received => {
  const fields = map(report);
  return {
    message: text(fields.get("message")),
    code: text(fields.get("code")),
    phase: text(fields.get("phase")),
    owner: text(fields.get("owner")),
    count: number(fields.get("count")),
    frames: list(fields.get("frames")).map((frame) => text(map(frame).get("name"))),
    failure: fields.get("failure") && fields.get("failure")!.type === "hashmap"
      ? `${text(map(fields.get("failure")).get("module"))}:${number(map(fields.get("failure")).get("line"))}:${number(map(fields.get("failure")).get("column"))}`
      : null,
  };
};

/** The reports of one test, as the hook received them. */
let recorded: TLispValue[] = [];

/**
 * Arm the hook. It is a TypeScript function, so that the test records what
 * the hook received and nothing else.
 * @param editor - The editor
 * @param fails - True when the hook itself must fail
 */
const armHook = (editor: Editor, fails = false): void => {
  recorded = [];
  editor.getInterpreter().globalEnv.define("debugger-on-error", createFunction((args) => {
    if (fails) return Either.left({ type: "EvalError", variant: "RuntimeError", message: "the hook failed" });
    if (args[0]) recorded.push(args[0]);
    return Either.right(createNil());
  }));
};

/** The reports the hook received, oldest first. */
const received = (): Received[] => recorded.map(read);

/** Run a command for an owner and let its error be reported. */
const runCommand = async (editor: Editor, command: string, owner = "frame-1"): Promise<void> => {
  await runInScope({ origin: "command", owner }, () => editor.executeCommandAsync(command)).catch(() => undefined);
};

/** The entries of `*Messages*` that mention a text. */
const messagesWith = (editor: Editor, needle: string): string[] =>
  editor.getMessageLog().getEntries().map((entry) => String(entry.text ?? "")).filter((message) => message.includes(needle));

describe("RFC-043 phase 1: the reporting function", () => {
  test("a command with an owner calls debugger-on-error once, with the error, the owner and the frames nearest first", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runCommand(editor, "(defun inner (x) (+ 0 (car x)))\n(defun outer () (+ 0 (inner 1)))\n(outer)");

    const report = received()[0]!;
    expect(received()).toHaveLength(1);
    expect(report.message).toBe("car requires a list argument");
    expect(report.code).toBe("TL4001");
    expect(report.phase).toBe("run");
    expect(report.owner).toBe("frame-1");
    expect(report.count).toBe(1);
    expect(report.frames).toEqual(["car", "inner", "outer"]);
    expect(report.failure).toBe("<string>:1:24");
  });

  test("the same error again counts up, and a different error starts a new report", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runCommand(editor, "(car 1)");
    await runCommand(editor, "(car 1)");
    await runCommand(editor, "(car 1)");
    await runCommand(editor, "(+ 1 \"x\")");
    // The same error under another owner is another report.
    await runCommand(editor, "(car 1)", "frame-2");

    expect(received().map((report) => [report.message, report.owner, report.count])).toEqual([
      ["car requires a list argument", "frame-1", 1],
      ["car requires a list argument", "frame-1", 2],
      ["car requires a list argument", "frame-1", 3],
      ["+ requires numeric arguments", "frame-1", 1],
      ["car requires a list argument", "frame-2", 1],
    ]);
  });

  test("a caught error makes no report", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runCommand(editor, "(condition-case nil (car 1) (error nil))");

    expect(received()).toEqual([]);
  });

  test("an eval request does not call the hook", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runInScope({ origin: "eval", owner: "frame-1" }, () => editor.getInterpreter().executeAsync!("(car 1)"));

    expect(received()).toEqual([]);
  });

  test("a callback does not call the hook: its error goes to *Messages*", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runInScope({ origin: "callback", owner: "frame-1" }, async () => {
      const result = await editor.getInterpreter().executeAsync!("(car 1)");
      editor.reportError((result as { left: EvalError }).left);
    });

    expect(received()).toEqual([]);
    expect(messagesWith(editor, "car requires a list argument").length).toBeGreaterThan(0);
  });

  test("an error in the hook is written to *Messages* and is not reported again", async () => {
    const editor = await createStartedEditor();
    armHook(editor, true);

    await runCommand(editor, "(+ 1 \"x\")");

    // The hook was called once. Its error went to `*Messages*` and did not
    // reach the hook again.
    expect(received()).toEqual([]);
    expect(messagesWith(editor, "debugger-on-error failed: the hook failed").length).toBe(1);
    expect(messagesWith(editor, "requires").length).toBeGreaterThan(0);
  });

  test("a hook written in T-Lisp runs", async () => {
    const editor = await createStartedEditor();
    executeTlisp(editor, `
      (defvar hook-runs 0)
      (defun debugger-on-error (report)
        (setq hook-runs (+ hook-runs (hashmap-get report "count"))))`);

    await runCommand(editor, "(car 1)");
    await runCommand(editor, "(car 1)");

    const runs = editor.getInterpreter().globalEnv.lookup("hook-runs");
    expect((runs as { value: number }).value).toBe(3);
  });

  test("without the hook the error reaches the status line as before, and nothing fails", async () => {
    const editor = await createStartedEditor();

    await runCommand(editor, "(car 1)");

    expect(executeTlisp(editor, "(editor-status)").value).toContain("car requires a list argument");
  });

  test("debugger-last-report gives the latest report of an owner, with its count, and nil for another owner", async () => {
    const editor = await createStartedEditor();

    await runCommand(editor, "(car 1)");
    await runCommand(editor, "(car 1)");

    const latest = executeTlisp(editor, '(debugger-last-report "frame-1")');
    expect(read(latest).count).toBe(2);
    expect(read(latest).owner).toBe("frame-1");
    expect(executeTlisp(editor, '(debugger-last-report "frame-other")').type).toBe("nil");
  });

  test("the arguments of a frame and the bindings of the innermost frame are in the report", async () => {
    const editor = await createStartedEditor();
    armHook(editor);

    await runCommand(editor, "(defun takes (n) (let ((local (+ n 1))) (+ 0 (car n))))\n(takes 41)");

    const frames = list(map(recorded[0]).get("frames"));
    const takes = frames.find((frame) => text(map(frame).get("name")) === "takes")!;
    expect(list(map(takes).get("args")).map((arg) => (arg as { value: number }).value)).toEqual([41]);
    expect(map(takes).get("native")!.value).toBe(false);
    const car = frames.find((frame) => text(map(frame).get("name")) === "car")!;
    expect(map(car).get("native")!.value).toBe(true);
  });
});
