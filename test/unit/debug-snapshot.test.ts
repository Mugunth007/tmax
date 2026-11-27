/**
 * @file debug-snapshot.test.ts
 * @description Unit tests for the failure snapshot (src/tlisp/debug-snapshot.ts)
 */

import { describe, test, expect } from "bun:test";
import {
  CAPTURE_LIMITS,
  captureFailureSnapshot,
  type CaptureContextInput,
  type CaptureErrorInput,
  type DebugFrameSnapshotInput,
  type FailureSnapshot,
} from "../../src/tlisp/debug-snapshot.ts";
import { TLispEnvironmentImpl } from "../../src/tlisp/environment.ts";
import {
  createBoolean,
  createFunction,
  createHashmap,
  createList,
  createMacro,
  createNil,
  createNumber,
  createPromise,
  createString,
  createSymbol,
} from "../../src/tlisp/values.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";

const ERROR: CaptureErrorInput = { message: "Undefined variable: foo", code: "UNDEFINED_VARIABLE" };
const CONTEXT: CaptureContextInput = {
  evaluationId: 7,
  phase: "run",
  failureFile: "init.tlisp",
  failureSpan: { start: { line: 3, column: 5, offset: 20 }, end: { line: 3, column: 8, offset: 23 } },
};

/**
 * A frame input with defaults that every test can override.
 * @param overrides - The fields to change
 * @returns A frame description
 */
const frame = (overrides: Partial<DebugFrameSnapshotInput> = {}): DebugFrameSnapshotInput => ({
  name: "fn",
  native: false,
  definition: { file: "lib.tlisp", line: 10, column: 0 },
  call: { file: "init.tlisp", line: 3, column: 5 },
  args: [],
  env: null,
  activeEnv: null,
  ...overrides,
});

/**
 * A frame whose `args` property throws when it is read.
 * @returns The broken frame
 */
const brokenFrame = (): DebugFrameSnapshotInput => {
  const broken = frame();
  Object.defineProperty(broken, "args", {
    get() {
      throw new Error("args exploded");
    },
  });
  return broken;
};

/**
 * The marker type of a value, when the value is a marker.
 * @param value - A captured value
 * @returns The marker type, or null
 */
const markerType = (value: TLispValue | undefined): string | null => {
  if (value === undefined || value.type !== "hashmap") return null;
  const map = value.value as Map<string, TLispValue>;
  const type = map.get("type");
  return type !== undefined && type.type === "string" ? (type.value as string) : null;
};

/**
 * Whether a value is a marker of a given type.
 * @param value - A captured value
 * @param type - The marker type
 * @returns True when the value is that marker
 */
const isMarker = (value: TLispValue | undefined, type: string): boolean =>
  markerType(value) === type;

/**
 * Whether a value is the truncation marker of a given limit.
 * @param value - A captured value
 * @param limit - The limit the marker should name
 * @returns True when the value is `{ "type": "truncated", "limit": limit }`
 */
const isTruncated = (value: TLispValue | undefined, limit: string): boolean =>
  isMarker(value, "truncated") && markerText(value!, "limit") === limit;

/**
 * The first truncation marker of a limit anywhere in the snapshot.
 * @param snapshot - The snapshot
 * @param limit - The limit the marker should name
 * @returns The marker, or undefined
 */
const findTruncated = (snapshot: FailureSnapshot, limit: string): TLispValue | undefined =>
  allValues(snapshot).find((value) => isTruncated(value, limit));

/**
 * The string held by a marker, for example its limit or description.
 * @param marker - A marker
 * @param key - The key to read
 * @returns The string, or null
 */
const markerText = (marker: TLispValue, key: string): string | null => {
  const map = marker.value as Map<string, TLispValue>;
  const field = map.get(key);
  return field !== undefined && field.type === "string" ? (field.value as string) : null;
};

/**
 * Every captured value of a snapshot, in depth-first order, markers included.
 * @param snapshot - The snapshot
 * @returns All values held by the frames
 */
const allValues = (snapshot: FailureSnapshot): TLispValue[] => {
  const found: TLispValue[] = [];
  const seen = new Set<TLispValue>();
  const pending: TLispValue[] = [];
  for (const captured of snapshot.frames) {
    pending.push(...captured.args, ...captured.bindings.map((binding) => binding.value));
  }
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === undefined || seen.has(value)) continue;
    seen.add(value);
    found.push(value);
    if (value.type === "list") pending.push(...(value.value as TLispValue[]));
    if (value.type === "hashmap" && markerType(value) === null) {
      pending.push(...(value.value as Map<string, TLispValue>).values());
    }
  }
  return found;
};

/**
 * Count the nodes of a snapshot: every value that is not a marker.
 * @param snapshot - The snapshot
 * @returns The number of copied nodes
 */
const countNodes = (snapshot: FailureSnapshot): number =>
  allValues(snapshot).filter((value) => markerType(value) === null).length;

/**
 * Count the bytes of string text of a snapshot that is not a marker.
 * @param snapshot - The snapshot
 * @returns The number of characters (the tests use ASCII, so bytes equal characters)
 */
const countText = (snapshot: FailureSnapshot): number =>
  allValues(snapshot)
    .filter((value) => value.type === "string")
    .reduce((total, value) => total + (value.value as string).length, 0);

describe("captureFailureSnapshot", () => {
  test("an empty stack keeps the error and the failure location", () => {
    const snapshot = captureFailureSnapshot([], ERROR, CONTEXT);

    expect(snapshot.minimal).toBe(false);
    expect(snapshot.frames).toEqual([]);
    expect(snapshot.omitted).toBe(0);
    expect(snapshot.limits).toEqual([]);
    expect(snapshot.evaluationId).toBe(7);
    expect(snapshot.phase).toBe("run");
    expect(snapshot.code).toBe("UNDEFINED_VARIABLE");
    expect(snapshot.message).toBe("Undefined variable: foo");
    expect(snapshot.failure).toEqual({ file: "init.tlisp", line: 3, column: 5 });
  });

  test("the failure location is null without a span and has no file without a file", () => {
    const withoutSpan = captureFailureSnapshot([], ERROR, { evaluationId: 1, phase: "read", failureSpan: null });
    const withoutFile = captureFailureSnapshot([], ERROR, {
      evaluationId: 1,
      phase: "macro",
      failureFile: null,
      failureSpan: CONTEXT.failureSpan,
    });
    const withoutCode = captureFailureSnapshot([], { message: "boom" }, { evaluationId: 1, phase: "run" });

    expect(withoutSpan.failure).toBeNull();
    expect(withoutSpan.phase).toBe("read");
    expect(withoutFile.failure).toEqual({ line: 3, column: 5 });
    expect("file" in (withoutFile.failure as object)).toBe(false);
    expect(withoutCode.code).toBeNull();
  });

  test("one frame copies its arguments and bindings", () => {
    const env = new TLispEnvironmentImpl();
    env.define("zeta", createNumber(1));
    env.define("alpha", createString("hello"));

    const snapshot = captureFailureSnapshot(
      [frame({
        name: "my-fn",
        native: false,
        args: [
          createNumber(42),
          createString("text"),
          createSymbol("sym"),
          createList([createNumber(1), createNumber(2)]),
          createHashmap([["k", createBoolean(true)]]),
        ],
        env,
        activeEnv: env,
      })],
      ERROR,
      CONTEXT,
    );

    expect(snapshot.frames.length).toBe(1);
    const captured = snapshot.frames[0]!;
    expect(captured.name).toBe("my-fn");
    expect(captured.native).toBe(false);
    expect(captured.definition).toEqual({ file: "lib.tlisp", line: 10, column: 0 });
    expect(captured.call).toEqual({ file: "init.tlisp", line: 3, column: 5 });
    expect(captured.unavailable).toEqual([]);
    expect(snapshot.limits).toEqual([]);

    expect(captured.args.length).toBe(5);
    expect(captured.args[0]).toEqual({ type: "number", value: 42 });
    expect(captured.args[1]).toEqual({ type: "string", value: "text" });
    expect(captured.args[2]).toEqual({ type: "symbol", value: "sym" });
    expect(captured.args[3]).toEqual({ type: "list", value: [{ type: "number", value: 1 }, { type: "number", value: 2 }] });
    expect(captured.args[4]).toEqual({ type: "hashmap", value: new Map([["k", { type: "boolean", value: true }]]) });

    // Bindings are sorted by name.
    expect(captured.bindings.map((binding) => binding.name)).toEqual(["alpha", "zeta"]);
    expect(captured.bindings[0]!.value).toEqual({ type: "string", value: "hello" });
    expect(captured.bindings[1]!.value).toEqual({ type: "number", value: 1 });
  });

  test("nested let scopes: the innermost binding of a shadowed name wins and every scope's locals are shown", () => {
    const global = new TLispEnvironmentImpl();
    global.define("outside", createNumber(99));
    const callEnv = new TLispEnvironmentImpl(global);
    callEnv.define("x", createNumber(1));
    callEnv.define("param", createNumber(10));
    const outerLet = callEnv.createChild();
    outerLet.define("x", createNumber(2));
    outerLet.define("outer-local", createNumber(20));
    const innerLet = outerLet.createChild();
    innerLet.define("x", createNumber(3));
    innerLet.define("inner-local", createNumber(30));

    const deepest = captureFailureSnapshot(
      [frame({ env: callEnv, activeEnv: innerLet })],
      ERROR,
      CONTEXT,
    ).frames[0]!;
    expect(deepest.bindings).toEqual([
      { name: "inner-local", value: { type: "number", value: 30 } },
      { name: "outer-local", value: { type: "number", value: 20 } },
      { name: "param", value: { type: "number", value: 10 } },
      { name: "x", value: { type: "number", value: 3 } },
    ]);

    const middle = captureFailureSnapshot(
      [frame({ env: callEnv, activeEnv: outerLet })],
      ERROR,
      CONTEXT,
    ).frames[0]!;
    expect(middle.bindings).toEqual([
      { name: "outer-local", value: { type: "number", value: 20 } },
      { name: "param", value: { type: "number", value: 10 } },
      { name: "x", value: { type: "number", value: 2 } },
    ]);

    // Without an active environment, the bindings of the call environment are shown.
    const callOnly = captureFailureSnapshot(
      [frame({ env: callEnv, activeEnv: null })],
      ERROR,
      CONTEXT,
    ).frames[0]!;
    expect(callOnly.bindings.map((binding) => binding.name)).toEqual(["param", "x"]);
  });

  test("a frame with no environment says so and has no bindings", () => {
    const snapshot = captureFailureSnapshot(
      [frame({ args: [createNumber(1)], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );

    const captured = snapshot.frames[0]!;
    expect(captured.bindings).toEqual([]);
    expect(captured.unavailable).toEqual(["environment not available"]);
    expect(captured.args).toEqual([{ type: "number", value: 1 }]);
    expect(snapshot.minimal).toBe(false);
  });

  test("a copied list shares no object with the original", () => {
    const inner = createList([createString("before")]);
    const map = createHashmap([["key", createNumber(1)]]);
    const original = createList([
      ...Array.from({ length: 50 }, (_, index) => createNumber(index)),
      inner,
      map,
    ]);

    const snapshot = captureFailureSnapshot(
      [frame({ args: [original], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );
    const copy = snapshot.frames[0]!.args[0]!;
    expect(copy.type).toBe("list");
    expect((copy.value as TLispValue[]).length).toBe(52);
    expect(snapshot.limits).toEqual([]);

    // Mutate the original afterwards.
    original.value.push(createNumber(999));
    original.value[0] = createNumber(-1);
    inner.value[0] = createString("after");
    (map.value as Map<string, TLispValue>).set("key", createNumber(2));
    (map.value as Map<string, TLispValue>).set("new", createNil());

    const copyItems = copy.value as TLispValue[];
    expect(copyItems.length).toBe(52);
    expect(copyItems[0]).toEqual({ type: "number", value: 0 });
    expect(copyItems[51]).not.toBe(map);
    expect(copyItems[51]).toEqual({ type: "hashmap", value: new Map([["key", { type: "number", value: 1 }]]) });
    const copiedInner = copyItems[50]!;
    expect(copiedInner).not.toBe(inner);
    expect(copiedInner).toEqual({ type: "list", value: [{ type: "string", value: "before" }] });
    expect(copyItems).not.toContain(original);
  });

  test("a list nested deeper than the depth limit gets a depth marker at level 32 and nothing below it", () => {
    let nested: TLispValue = createSymbol("bottom");
    for (let level = 0; level < 40; level++) nested = createList([nested]);

    const snapshot = captureFailureSnapshot(
      [frame({ args: [nested], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );
    const copy = snapshot.frames[0]!.args[0]!;

    expect(snapshot.limits).toEqual(["depth"]);
    // Walk down the copied lists: 32 lists are copied, the 33rd level is the marker.
    let current: TLispValue = copy;
    let levels = 0;
    while (current.type === "list") {
      const items = current.value as TLispValue[];
      expect(items.length).toBe(1);
      levels += 1;
      current = items[0]!;
    }
    expect(levels).toBe(32);
    expect(isTruncated(current, "depth")).toBe(true);
    expect(current).toEqual({
      type: "hashmap",
      value: new Map([["type", { type: "string", value: "truncated" }], ["limit", { type: "string", value: "depth" }]]),
    });
    expect(allValues(snapshot).some((value) => value.type === "symbol")).toBe(false);
  });

  test("a cyclic list gives a back-reference and the call returns", () => {
    const cycle = createList([createNumber(1)]);
    cycle.value.push(cycle);
    cycle.value.push(createList([cycle]));

    const snapshot = captureFailureSnapshot(
      [frame({ args: [cycle], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );
    const copy = snapshot.frames[0]!.args[0]!;
    const items = copy.value as TLispValue[];

    expect(copy.type).toBe("list");
    expect(items.length).toBe(3);
    expect(items[0]).toEqual({ type: "number", value: 1 });
    expect(isMarker(items[1], "back-reference")).toBe(true);
    expect((items[1]!.value as Map<string, TLispValue>).get("id")).toEqual({ type: "number", value: 1 });
    const inner = items[2]!;
    expect(inner.type).toBe("list");
    expect(isMarker((inner.value as TLispValue[])[0], "back-reference")).toBe(true);
    expect(snapshot.limits).toEqual([]);
    expect(snapshot.minimal).toBe(false);
  });

  test("a list shared by two frames is a back-reference in the frame that is captured last", () => {
    // Frames are captured from the one nearest the error, so that frame (the
    // last in the snapshot) holds the copy and its caller holds the reference.
    const shared = createList([createNumber(5)]);

    const snapshot = captureFailureSnapshot(
      [
        frame({ name: "outer", args: [shared], env: null, activeEnv: null }),
        frame({ name: "inner", args: [shared], env: null, activeEnv: null }),
      ],
      ERROR,
      CONTEXT,
    );

    expect(snapshot.frames.length).toBe(2);
    expect(snapshot.frames[1]!.args[0]).toEqual({ type: "list", value: [{ type: "number", value: 5 }] });
    const second = snapshot.frames[0]!.args[0]!;
    expect(isMarker(second, "back-reference")).toBe(true);
    expect((second.value as Map<string, TLispValue>).get("id")).toEqual({ type: "number", value: 1 });
  });

  test("a value tree with more nodes than the budget stops with a nodes marker within the budget", () => {
    const innerLists = Array.from({ length: 300 }, (_, index) =>
      createList(Array.from({ length: 40 }, (_, n) => createNumber(index * 100 + n))),
    );
    const tree = createList(innerLists);

    const snapshot = captureFailureSnapshot(
      [frame({ name: "wide", args: [tree], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );

    const marker = findTruncated(snapshot, "nodes");
    expect(marker).toBeDefined();
    expect(snapshot.limits).toEqual(["nodes"]);
    expect(countNodes(snapshot)).toBe(CAPTURE_LIMITS.nodes);
    // The frame had no environment either, so both notes are kept.
    expect(snapshot.frames[0]!.unavailable).toEqual([
      "environment not available",
      "capture stopped at the node limit",
    ]);
  });

  test("a string larger than the text budget gives a text marker and the captured text stays within the budget", () => {
    const huge = createString("a".repeat(CAPTURE_LIMITS.textBytes + 51_000));

    const snapshot = captureFailureSnapshot(
      [frame({ args: [huge, createString("later"), createNumber(1)], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );
    const args = snapshot.frames[0]!.args!;

    expect(snapshot.limits).toEqual(["text"]);
    // The cut string is followed by the text marker in the argument list.
    expect(args.length).toBe(4);
    expect(args[0]!.type).toBe("string");
    expect((args[0]!.value as string).length).toBe(CAPTURE_LIMITS.textBytes);
    expect(isTruncated(args[1], "text")).toBe(true);
    // Nothing of the text budget is left, so the next string is only a marker.
    expect(isTruncated(args[2], "text")).toBe(true);
    expect(args[3]).toEqual({ type: "number", value: 1 });
    expect(countText(snapshot)).toBeLessThanOrEqual(CAPTURE_LIMITS.textBytes);
  });

  test("a string that does not fit a single slot is represented by the text marker", () => {
    const env = new TLispEnvironmentImpl();
    env.define("big", createString("b".repeat(CAPTURE_LIMITS.textBytes + 1)));
    env.define("small", createString("c".repeat(1000)));

    const snapshot = captureFailureSnapshot(
      [frame({ env, activeEnv: env })],
      ERROR,
      CONTEXT,
    );
    const bindings = snapshot.frames[0]!.bindings;

    expect(snapshot.limits).toEqual(["text"]);
    // A binding has one slot: a string that does not fit is only the marker.
    expect(bindings.map((binding) => binding.name)).toEqual(["big", "small"]);
    expect(isTruncated(bindings[0]!.value, "text")).toBe(true);
    expect(bindings[1]!.value.type).toBe("string");
    expect((bindings[1]!.value.value as string).length).toBe(1000);
    expect(countText(snapshot)).toBe(1000);
  });

  test("when the node budget runs out inside the bindings of a frame, the bindings that are left are marked", () => {
    const env = new TLispEnvironmentImpl();
    env.define("a-big-list", createList(Array.from({ length: CAPTURE_LIMITS.nodes + 100 }, (_, index) => createNumber(index))));
    env.define("z-small", createNumber(1));

    const snapshot = captureFailureSnapshot([frame({ env, activeEnv: env })], ERROR, CONTEXT);

    // A binding that is not captured is marked. It is not left out silently.
    const bindings = snapshot.frames[0]!.bindings;
    expect(bindings.map((binding) => binding.name)).toEqual(["a-big-list", "z-small"]);
    expect(isTruncated(bindings[1]!.value, "nodes")).toBe(true);
    expect(snapshot.limits).toEqual(["nodes"]);
  });

  test("400 frames give the newest 256 frames and omit 144", () => {
    const frames = Array.from({ length: 400 }, (_, index) =>
      frame({ name: `f${index}`, args: [createNumber(index)], env: null, activeEnv: null }),
    );

    const snapshot = captureFailureSnapshot(frames, ERROR, CONTEXT);

    expect(snapshot.frames.length).toBe(256);
    expect(snapshot.omitted).toBe(144);
    expect(snapshot.frames[0]!.name).toBe("f144");
    expect(snapshot.frames[0]!.args[0]).toEqual({ type: "number", value: 144 });
    expect(snapshot.frames[255]!.name).toBe("f399");
    expect(snapshot.limits).toEqual(["frames"]);
  });

  test("a function, a macro and a promise become opaque markers", () => {
    const anonymous = createFunction(() => {
      throw new Error("never called");
    });
    const named = createFunction(() => {
      throw new Error("never called");
    }, "my-fn");
    const macro = createMacro(() => {
      throw new Error("never called");
    }, "when");
    const promise = createPromise(Promise.resolve(createNumber(1)));
    const longName = createFunction(() => {
      throw new Error("never called");
    }, "n".repeat(200));

    const snapshot = captureFailureSnapshot(
      [frame({ args: [anonymous, named, macro, promise, longName], env: null, activeEnv: null })],
      ERROR,
      CONTEXT,
    );
    const args = snapshot.frames[0]!.args;

    expect(args.length).toBe(5);
    for (const value of args) {
      expect(isMarker(value, "opaque")).toBe(true);
      expect((value!.value as Map<string, TLispValue>).size).toBe(2);
      expect(markerText(value!, "description")!.length).toBeLessThanOrEqual(80);
    }
    expect(markerText(args[0]!, "description")).toBe("#<function>");
    expect(markerText(args[1]!, "description")).toBe("#<function my-fn>");
    expect(markerText(args[2]!, "description")).toBe("#<macro when>");
    expect(markerText(args[3]!, "description")).toBe("#<promise pending>");
    expect(countText(snapshot)).toBe(0);
  });

  test("a frame whose args throw on access gives a minimal snapshot that keeps the error", () => {
    const broken = frame({ args: [createNumber(1)] });
    Object.defineProperty(broken, "args", {
      get() {
        throw new Error("args exploded");
      },
    });

    const snapshot = captureFailureSnapshot(
      [frame({ name: "outer" }), broken],
      ERROR,
      CONTEXT,
    );

    expect(snapshot.minimal).toBe(true);
    expect(snapshot.frames).toEqual([]);
    expect(snapshot.omitted).toBe(0);
    expect(snapshot.limits).toEqual([]);
    expect(snapshot.code).toBe("UNDEFINED_VARIABLE");
    expect(snapshot.message).toBe("Undefined variable: foo");
    expect(snapshot.failure).toEqual({ file: "init.tlisp", line: 3, column: 5 });
    expect(snapshot.evaluationId).toBe(7);
    expect(snapshot.phase).toBe("run");
    // The original error is not replaced.
    expect(ERROR.message).toBe("Undefined variable: foo");
  });

  test("a frame whose environment throws on access gives a minimal snapshot that keeps the error", () => {
    const env = new TLispEnvironmentImpl();
    env.define("x", createNumber(1));
    Object.defineProperty(env, "bindings", {
      get() {
        throw new Error("bindings exploded");
      },
    });

    const snapshot = captureFailureSnapshot(
      [frame({ name: "outer" }), frame({ name: "inner", args: [createNumber(2)], env })],
      ERROR,
      CONTEXT,
    );

    expect(snapshot.minimal).toBe(true);
    expect(snapshot.frames).toEqual([]);
    expect(snapshot.code).toBe("UNDEFINED_VARIABLE");
    expect(snapshot.message).toBe("Undefined variable: foo");
    expect(snapshot.failure).toEqual({ file: "init.tlisp", line: 3, column: 5 });
  });

  test("a broken error or context in a minimal snapshot never throws", () => {
    const brokenError = {
      get message(): string {
        throw new Error("message exploded");
      },
    } as unknown as CaptureErrorInput;
    const brokenContext = {
      evaluationId: 3,
      phase: "run",
      get failureSpan(): null {
        throw new Error("span exploded");
      },
    } as unknown as CaptureContextInput;

    const snapshot = captureFailureSnapshot([brokenFrame()], brokenError, brokenContext);

    expect(snapshot.minimal).toBe(true);
    expect(snapshot.message).toBe("");
    expect(snapshot.code).toBeNull();
    expect(snapshot.failure).toBeNull();
    expect(snapshot.evaluationId).toBe(3);
  });

  test("each limit appears at most once in limits", () => {
    const cycle = createList([]);
    cycle.value.push(cycle);
    let deep: TLispValue = createSymbol("bottom");
    for (let level = 0; level < 40; level++) deep = createList([deep]);
    const frames = Array.from({ length: 300 }, (_, index) =>
      frame({
        name: `f${index}`,
        args: [
          createString("x".repeat(600_000)),
          createString("y".repeat(600_000)),
          createString("z".repeat(10)),
          cycle,
          deep,
        ],
        env: null,
        activeEnv: null,
      }),
    );

    const snapshot = captureFailureSnapshot(frames, ERROR, CONTEXT);

    expect(snapshot.limits.length).toBe(new Set(snapshot.limits).size);
    expect(snapshot.limits).toEqual(["frames", "text", "depth"]);
    expect(snapshot.omitted).toBe(44);
    expect(countText(snapshot)).toBeLessThanOrEqual(CAPTURE_LIMITS.textBytes);
  });
});
