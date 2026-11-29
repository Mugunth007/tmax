import { describe, test, expect } from "bun:test";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import type { Editor } from "../../src/editor/editor.ts";
import type { EvalError } from "../../src/error/types.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";
import { runInScope } from "../../src/tlisp/evaluation-scope.ts";
import { createSourceRevision, type SourceRevision } from "../../src/tlisp/source-identity.ts";
import { createNil } from "../../src/tlisp/values.ts";

/**
 * RFC-043, Phase 1, items 11 and 12: what T-Lisp needs to open a location
 * at the revision that was retained, and what happens to the report of an
 * owner when its frame goes away.
 */

type Hashmap = { type: "hashmap"; value: Map<string, TLispValue> };
type List = { type: "list"; value: TLispValue[] };

const map = (value: TLispValue | undefined): Map<string, TLispValue> => (value as Hashmap).value;
const text = (value: TLispValue | undefined): string => (value as { value: string }).value;
const numberOf = (value: TLispValue | undefined): number => (value as { value: number }).value;

/** Run a failing command for an owner. */
const fail = (editor: Editor, owner: string): Promise<void> =>
  runInScope({ origin: "command", owner }, () => editor.executeCommandAsync("(car 1)")).catch(() => undefined) as Promise<void>;

describe("RFC-043 phase 1: a location names the revision that was retained", () => {
  test("every location of a report has a handle, and the handle gives the exact text that was loaded", async () => {
    const editor = await createStartedEditor();
    const source = "(defun fails (x)\n  (+ 0 (car x)))\n(fails 1)";
    await runInScope({ origin: "command", owner: "frame-1" }, () =>
      editor.executeCommandAsync(source)).catch(() => undefined);

    const report = executeTlisp(editor, '(debugger-last-report "frame-1")');
    const failure = map(map(report).get("failure"));
    expect(text(failure.get("module"))).toBe("<string>");
    const handle = text(failure.get("revision"));
    expect(handle).not.toBe("");
    expect(executeTlisp(editor, `(debugger-revision-text "${handle}")`).value).toBe(source);

    // The frames carry the handle of their call location too.
    const frames = (map(report).get("frames") as List).value;
    for (const frame of frames) {
      const call = map(map(frame).get("call"));
      expect(text(call.get("revision"))).toBe(handle);
    }
  });

  test("the failure location names the source of the function, and the call location the source of the call", async () => {
    const editor = await createStartedEditor();
    const definition = "(defun module-fn (x) (+ 0 (car x)))";
    executeTlisp(editor, definition);
    await runInScope({ origin: "command", owner: "frame-1" }, () =>
      editor.executeCommandAsync("(module-fn 1)")).catch(() => undefined);

    const report = executeTlisp(editor, '(debugger-last-report "frame-1")');
    const failureHandle = text(map(map(report).get("failure")).get("revision"));
    expect(executeTlisp(editor, `(debugger-revision-text "${failureHandle}")`).value).toBe(definition);

    const frames = (map(report).get("frames") as List).value;
    const callee = frames.find((frame) => text(map(frame).get("name")) === "module-fn")!;
    const callHandle = text(map(map(callee).get("call")).get("revision"));
    expect(callHandle).not.toBe(failureHandle);
    expect(executeTlisp(editor, `(debugger-revision-text "${callHandle}")`).value).toBe("(module-fn 1)");
  });

  test("a handle that does not exist gives nil", async () => {
    const editor = await createStartedEditor();
    expect(executeTlisp(editor, '(debugger-revision-text "r-nothing")').type).toBe("nil");
  });
});

describe("RFC-043 phase 1: an owner that goes away", () => {
  test("its report is forgotten with its frame", async () => {
    const editor = await createStartedEditor();
    await fail(editor, "frame-going");
    expect(executeTlisp(editor, '(debugger-last-report "frame-going")').type).toBe("hashmap");

    editor.getInterpreter().getDebugState().forgetOwner("frame-going");

    expect(executeTlisp(editor, '(debugger-last-report "frame-going")').type).toBe("nil");
  });

  test("the same error under an owner that stayed keeps its count", async () => {
    const editor = await createStartedEditor();
    await fail(editor, "frame-a");
    await fail(editor, "frame-b");
    editor.getInterpreter().getDebugState().forgetOwner("frame-a");
    await fail(editor, "frame-b");

    const report = executeTlisp(editor, '(debugger-last-report "frame-b")');
    expect(numberOf(map(report).get("count"))).toBe(2);
  });
});

describe("RFC-043 phase 1: a revision is kept as long as a report refers to it", () => {
  /** The handle of the failure location of the latest report of an owner. */
  const failureHandle = (editor: Editor, owner: string): string =>
    text(map(map(executeTlisp(editor, `(debugger-last-report "${owner}")`)).get("failure")).get("revision"));

  /** Run source that fails, for an owner. The source is a revision of its own. */
  const run = (editor: Editor, owner: string, source: string): Promise<void> =>
    runInScope({ origin: "command", owner }, () => editor.executeCommandAsync(source)).catch(() => undefined) as Promise<void>;

  test("the revision of a report that another report replaced is released", async () => {
    // Item 6: "That text is kept as long as a function, a diagnostic or a report refers to the revision."
    const editor = await createStartedEditor();
    const first = "(defun fails-a (x) (car x)) (fails-a 1)";
    const second = "(defun fails-b (x) (cdr x)) (fails-b 1)";
    await run(editor, "frame-1", first);
    const handleOfFirst = failureHandle(editor, "frame-1");
    expect(executeTlisp(editor, `(debugger-revision-text "${handleOfFirst}")`).value).toBe(first);

    await run(editor, "frame-1", second);
    const handleOfSecond = failureHandle(editor, "frame-1");
    expect(handleOfSecond).not.toBe(handleOfFirst);
    expect(executeTlisp(editor, `(debugger-revision-text "${handleOfSecond}")`).value).toBe(second);
    expect(executeTlisp(editor, `(debugger-revision-text "${handleOfFirst}")`).type).toBe("nil");
  });

  test("the same error keeps its revision: a report that counts does not release it", async () => {
    const editor = await createStartedEditor();
    const source = "(defun fails-c (x) (car x)) (fails-c 1)";
    await run(editor, "frame-1", source);
    const handle = failureHandle(editor, "frame-1");
    await run(editor, "frame-1", source);
    expect(failureHandle(editor, "frame-1")).toBe(handle);
    expect(executeTlisp(editor, `(debugger-revision-text "${handle}")`).value).toBe(source);
  });

  test("a revision that the report of another owner still names is kept", async () => {
    const editor = await createStartedEditor();
    const source = "(defun fails-d (x) (car x)) (fails-d 1)";
    await run(editor, "frame-1", source);
    await run(editor, "frame-2", source);
    const handle = failureHandle(editor, "frame-1");
    expect(failureHandle(editor, "frame-2")).toBe(handle);

    editor.getInterpreter().getDebugState().forgetOwner("frame-1");
    expect(executeTlisp(editor, `(debugger-revision-text "${handle}")`).value).toBe(source);

    editor.getInterpreter().getDebugState().forgetOwner("frame-2");
    expect(executeTlisp(editor, `(debugger-revision-text "${handle}")`).type).toBe("nil");
  });
});

describe("RFC-043 phase 1: each report holds one reference to each revision it names", () => {
  // Item 6. The door is `recordOwnerReport`, with `forgetOwner`. A revision
  // is released when no report names it, and only then.
  const revision = (text: string): SourceRevision =>
    createSourceRevision({ module: text, origin: "string", location: text }, text);

  /** A fresh debug state with handles that tell whether a revision is retained. */
  const setup = () => {
    const debugState = new TLispInterpreterImpl().getDebugState();
    const retained = new Map<SourceRevision, string>();
    return {
      retained,
      report: (owner: string, revisions: SourceRevision[]): void => {
        // A report takes the handle of each revision it names, as the reporting function does.
        for (const rev of revisions) retained.set(rev, debugState.handleOfRevision(rev));
        debugState.recordOwnerReport(owner, "identity", createNil(), revisions);
      },
      forget: (owner: string): void => debugState.forgetOwner(owner),
      /** Whether a revision is still retained, by the handle its first report gave it. */
      kept: (rev: SourceRevision): boolean =>
        debugState.textOfRevision(retained.get(rev) ?? "") !== null,
    };
  };

  test("the same report again, then the owner goes: the revision is released", () => {
    const a = revision("a");
    const state = setup();
    state.report("owner", [a]);
    state.report("owner", [a]);
    state.report("owner", [a]);
    expect(state.kept(a)).toBe(true);
    state.forget("owner");
    expect(state.kept(a)).toBe(false);
  });

  test("A, A again, then B: A is released when B replaces the report, and B is kept", () => {
    const a = revision("a");
    const b = revision("b");
    const state = setup();
    state.report("owner", [a]);
    state.report("owner", [a]);
    state.report("owner", [b]);
    expect(state.kept(a)).toBe(false);
    expect(state.kept(b)).toBe(true);
    state.forget("owner");
    expect(state.kept(b)).toBe(false);
  });

  test("A, then A and B, then B: a revision that stays keeps its handle, the other is released", () => {
    const a = revision("a");
    const b = revision("b");
    const state = setup();
    state.report("owner", [a]);
    state.report("owner", [a, b]);
    expect(state.kept(a)).toBe(true);
    expect(state.kept(b)).toBe(true);
    const handleOfB = state.retained.get(b);
    state.report("owner", [b]);
    expect(state.kept(a)).toBe(false);
    expect(state.kept(b)).toBe(true);
    expect(state.retained.get(b)).toBe(handleOfB);
  });

  test("two owners name one revision: it is released after the last owner goes", () => {
    const a = revision("a");
    const state = setup();
    state.report("first", [a]);
    state.report("second", [a]);
    state.report("first", [a]);
    state.report("first", [a]);
    state.forget("first");
    expect(state.kept(a)).toBe(true);
    state.report("second", [a]);
    state.forget("second");
    expect(state.kept(a)).toBe(false);
  });

  test("a report that names a revision more than once holds one reference", () => {
    const a = revision("a");
    const state = setup();
    state.report("owner", [a, a, a]);
    state.report("owner", [a]);
    state.forget("owner");
    expect(state.kept(a)).toBe(false);
  });
});

describe("RFC-043 phase 1: the frame that runs a command", () => {
  test("debugger-frame-id is the frame of the scope inside a command, and nil outside any scope", async () => {
    // M-x debugger-last-error uses it to open the report of its own frame.
    const editor = await createStartedEditor();
    const inFrame = await runInScope({ origin: "command", owner: "frame-7" }, async () =>
      (await editor.getInterpreter().executeAsync("(debugger-frame-id)")) as { right: { value: string } });
    expect(inFrame.right.value).toBe("frame-7");
    expect(executeTlisp(editor, "(debugger-frame-id)").type).toBe("nil");
  });
});

