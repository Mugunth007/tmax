import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createStartedEditor } from "../helpers/editor-fixture.ts";
import { createEditingHandlers } from "../../src/server/rpc/handlers/editing.ts";
import { createFramesHandlers } from "../../src/server/rpc/handlers/frames.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { editorStateToJson, renderHeightForTerminalSize, withTransientRevision } from "../../src/server/serialize.ts";
import type { SerializedEditorState } from "../../src/server/rpc/types.ts";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { forceShutdown, testSocketPath } from "../fixtures/server-test-helpers.ts";
import { entryOfCleanup, entryOfHandshake, entryOfRequest, REQUEST_CLASS } from "../../src/editor/runtime/scheduler.ts";
import type { EntryParams } from "../../src/editor/runtime/scheduler.ts";
import { isRpcMethod, SYNC_POLICY } from "../../src/server/rpc/router.ts";
import { currentScope, runInScope } from "../../src/tlisp/evaluation-scope.ts";
import type { EvaluationOrigin, EvaluationScope } from "../../src/tlisp/evaluation-scope.ts";
import type { ServerContext } from "../../src/server/rpc/handlers/context.ts";
import { TmaxServer } from "../../src/server/server.ts";
import type { Frame } from "../../src/core/contracts/workspace.ts";
import type { FrameTarget } from "../../src/server/rpc/types.ts";

/**
 * SPEC-DBG-SCHEDULER-S1-OWNER: T1 of the scheduler design, part 7.
 * The table of the 25 methods, and of the two entries that are not methods:
 * each has one owner, one class and one entry identity. This is piece A of
 * step 1 (SPEC-DBG-SCHEDULER-S1-OWNER.md); the mark on the frame is piece B
 * (test/unit/scheduler-client-kind.test.ts).
 */

const SERVER_TIMEOUT = 60_000;

// ── the tables, written here by hand from the design (part 3.4) ───────────

const EDITOR_METHODS = ["keypress", "eval", "command", "query", "insert", "open", "save-file"];
const WORKSPACE_METHODS = [
  "workspace-list", "workspace-new", "workspace-switch", "workspace-save",
  "workspace-kill", "workspace-rename", "workspace-load", "workspace-move-window",
];
const PUBLISHED_METHODS = ["render-state", "capture", "status", "frames", "clients", "client-event"];
const NO_EDITOR_METHODS = ["ping", "server-identity", "shutdown", "confirmation/mediate"];
const ALL_METHODS = [...EDITOR_METHODS, ...WORKSPACE_METHODS, ...PUBLISHED_METHODS, ...NO_EDITOR_METHODS];

/** The 27 entries: the 25 methods and the two that are not methods. */
type Expected = { owner: string; cls: string; origin: string; method: string; queuedBy: string };

const entry = (method: string, params: Record<string, unknown> | undefined, facts: Partial<Facts> = {}) =>
  entryOfRequest(method, params, { frames: new Map<string, Frame>(FRAMES), activeFrameId: "B", activeWorkspaceId: "ws-b", ...facts });

/** Two frames in two workspaces, each with the mark its connection declared. */
const FRAMES: [string, Frame][] = [
  ["A", { id: "A", workspaceId: "ws-a", clientKind: "human" } as unknown as Frame],
  ["B", { id: "B", workspaceId: "ws-b", clientKind: "agent" } as unknown as Frame],
];
type Facts = { frames: Map<string, Frame>; activeFrameId: string | null; activeWorkspaceId: string; connectionFrameId?: string | null };

/** The entry as five short strings, so that a wrong one reads at once. A request that got no entry fails the test. */
const shape = (value: ReturnType<typeof entryOfRequest>): Expected => {
  if (value === undefined) throw new Error("the request got no entry");
  return {
  owner: value.owner.kind === "frame" ? `frame ${value.owner.frameId} in ${value.owner.workspaceId}` : `workspace ${value.owner.workspaceId}`,
  cls: value.entryClass,
  origin: value.identity.origin,
  method: value.identity.method,
  queuedBy: value.queuedBy,
  };
};

// ── CC1, CC2: the table of the 25 methods ─────────────────────────────────

describe("T1: the table of the 25 methods", () => {
  const sorted = (names: string[]): string[] => [...names].sort();

  test("CC1: the table covers exactly the methods the router knows: no method without a class, no name the router does not know", () => {
    expect(Object.keys(REQUEST_CLASS)).toHaveLength(25);
    expect(sorted(Object.keys(REQUEST_CLASS))).toEqual(sorted(ALL_METHODS));
    expect(sorted(Object.keys(SYNC_POLICY))).toEqual(sorted(ALL_METHODS));
    for (const method of ALL_METHODS) expect(isRpcMethod(method)).toBe(true);
    // Asked of the function too, not only of its table: the function gives an entry for exactly these 25
    // names, and each comes back in the class the table gives it.
    const noFrames = { frames: new Map<string, Frame>(), activeFrameId: null, activeWorkspaceId: "ws" };
    const placed = sorted(ALL_METHODS.filter((method) => entryOfRequest(method, {}, noFrames) !== undefined));
    expect(placed).toEqual(sorted(ALL_METHODS));
    for (const method of ALL_METHODS) {
      const placedClass = entryOfRequest(method, {}, noFrames)?.entryClass;
      expect(placedClass).toBe(REQUEST_CLASS[method]);
    }
  });

  test("CC1: a method the router does not know gets no entry, and a name from the prototype of an object is not a method", () => {
    const facts = { frames: new Map<string, Frame>(), activeFrameId: null, activeWorkspaceId: "ws" };
    expect(entryOfRequest("no-such-method", {}, facts)).toBeUndefined();
    expect(entryOfRequest("toString", {}, facts)).toBeUndefined();
    expect(entryOfRequest("constructor", {}, facts)).toBeUndefined();
    expect(entryOfRequest("__proto__", {}, facts)).toBeUndefined();
    expect(entryOfRequest("", {}, facts)).toBeUndefined();
    // A method of the table is placed even when the daemon has no frame.
    expect(shape(entryOfRequest("ping", {}, facts)).owner).toBe("workspace ws");
  });

  test("CC1: the four classes hold 7, 8, 6 and 4 methods, the ones the design names, as the function gives them", () => {
    // Asked of the function, not of its table: each method, sent as a request, comes back in its class.
    const ofClass = (cls: string): string[] =>
      sorted(ALL_METHODS.filter((method) => entryOfRequest(method, {}, { frames: new Map<string, Frame>(), activeFrameId: null, activeWorkspaceId: "ws" })?.entryClass === cls));
    expect(ofClass("editor")).toEqual(sorted(EDITOR_METHODS));
    expect(ofClass("workspace")).toEqual(sorted(WORKSPACE_METHODS));
    expect(ofClass("published")).toEqual(sorted(PUBLISHED_METHODS));
    expect(ofClass("none")).toEqual(sorted(NO_EDITOR_METHODS));
    expect(new Set(Object.values(REQUEST_CLASS))).toEqual(new Set(["editor", "workspace", "published", "none"]));
  });

  test("CC2: keypress is a command, eval is an eval, and the other 23 are rpc with the name of the method", () => {
    expect(shape(entry("keypress", { key: "x" })).origin).toBe("command");
    expect(shape(entry("eval", { code: "(+ 1 2)" })).origin).toBe("eval");
    for (const method of ALL_METHODS.filter((name) => name !== "keypress" && name !== "eval")) {
      const identity = shape(entry(method, {}));
      expect([identity.origin, identity.method]).toEqual(["rpc", method]);
    }
    // The method `command` keeps the name of the method, not of its sub-command.
    expect(shape(entry("command", { command: "kill-buffer" })).method).toBe("command");
  });
});

// ── CC3: the owner ────────────────────────────────────────────────────────

describe("T1: the owner of a request", () => {
  test("CC3: a request that names a frame the daemon knows is owned by that frame and its workspace", () => {
    expect(shape(entry("eval", { code: "1", frameId: "A" }))).toEqual(
      { owner: "frame A in ws-a", cls: "editor", origin: "eval", method: "eval", queuedBy: "agent" },
    );
    expect(shape(entry("render-state", { frameId: "A" })).owner).toBe("frame A in ws-a");
    expect(shape(entry("ping", {})).owner).toBe("frame B in ws-b");
  });

  test("CC3: a request that names no frame and whose connection made none goes to the frame that is active", () => {
    expect(shape(entry("eval", { code: "1" })).owner).toBe("frame B in ws-b");
    expect(shape(entry("capture", undefined)).owner).toBe("frame B in ws-b");
    expect(shape(entry("eval", { code: "1" }, { connectionFrameId: null })).owner).toBe("frame B in ws-b");
  });

  test("CC3: a request that names no frame goes to the frame of its connection before the frame that is active", () => {
    // The active frame is B; the connection made A.
    expect(shape(entry("eval", { code: "1" }, { connectionFrameId: "A" })).owner).toBe("frame A in ws-a");
    for (const method of ALL_METHODS) {
      expect(shape(entryOfRequest(method, {}, { frames: new Map<string, Frame>(FRAMES), activeFrameId: "B", activeWorkspaceId: "ws-b", connectionFrameId: "A" })).owner).toBe("frame A in ws-a");
    }
    // The frame the request names comes before the frame of its connection.
    expect(shape(entry("eval", { code: "1", frameId: "B" }, { connectionFrameId: "A" })).owner).toBe("frame B in ws-b");
    // A workspace it names comes before both, unless it is the one of that frame.
    expect(shape(entry("eval", { code: "1", workspaceId: "ws-b" }, { connectionFrameId: "A" })).owner).toBe("workspace ws-b");
    expect(shape(entry("eval", { code: "1", workspaceId: "ws-a" }, { connectionFrameId: "A" })).owner).toBe("frame A in ws-a");
    // A frame that is named and not known is no frame: the frame of the connection is not tried.
    expect(shape(entry("eval", { code: "1", frameId: "not-known" }, { connectionFrameId: "A" })).owner).toBe("workspace ws-b");
    // A frame of a connection that is no longer known counts as none: the frame that is active, when there is one.
    expect(shape(entry("eval", { code: "1" }, { connectionFrameId: "gone" })).owner).toBe("frame B in ws-b");
    expect(shape(entry("eval", { code: "1" }, { connectionFrameId: "gone", activeFrameId: null })).owner).toBe("workspace ws-b");
  });

  test("CC3: a request that names another workspace than the one of its frame is owned by that workspace, with no frame", () => {
    expect(shape(entry("eval", { code: "1", frameId: "A", workspaceId: "ws-b" }))).toEqual(
      { owner: "workspace ws-b", cls: "editor", origin: "eval", method: "eval", queuedBy: "agent" },
    );
    // The frame that is active, when the request names no frame.
    expect(shape(entry("keypress", { key: "x", workspaceId: "ws-a" })).owner).toBe("workspace ws-a");
    // The same workspace as the frame is no override.
    expect(shape(entry("keypress", { key: "x", frameId: "A", workspaceId: "ws-a" })).owner).toBe("frame A in ws-a");
    // An empty name is no name.
    expect(shape(entry("keypress", { key: "x", frameId: "A", workspaceId: "" })).owner).toBe("frame A in ws-a");
  });

  test("CC3: a request for which no frame is found is owned by the workspace it names, or the active one", () => {
    const none = { activeFrameId: null };
    expect(shape(entry("eval", { code: "1" }, none)).owner).toBe("workspace ws-b");
    expect(shape(entry("eval", { code: "1", workspaceId: "ws-a" }, none)).owner).toBe("workspace ws-a");
  });

  test("CC3: a frame that is named and not known is no frame: the owner is the active workspace", () => {
    const gone = shape(entryOfRequest("eval", { code: "1", frameId: "gone" }, {
      frames: new Map<string, Frame>(FRAMES), activeFrameId: "B", activeWorkspaceId: "ws-b",
    }));
    expect(gone.owner).toBe("workspace ws-b");
  });

  test("who queued it: what the request says, else the frame of its connection, else an agent", () => {
    // The frame of the connection says human.
    expect(shape(entry("keypress", { key: "x" }, { connectionFrameId: "A" })).queuedBy).toBe("human");
    expect(shape(entry("keypress", { key: "x" }, { connectionFrameId: "B" })).queuedBy).toBe("agent");
    // A connection without a frame declares nothing.
    expect(shape(entry("eval", { code: "1" }, { connectionFrameId: null })).queuedBy).toBe("agent");
    expect(shape(entry("eval", { code: "1" })).queuedBy).toBe("agent");
    // The request itself says it, over the frame of its connection.
    expect(shape(entry("keypress", { key: "x", clientKind: "human" }, { connectionFrameId: "B" })).queuedBy).toBe("human");
    expect(shape(entry("keypress", { key: "x", clientKind: "agent" }, { connectionFrameId: "A" })).queuedBy).toBe("agent");
    // A value that is neither declares nothing.
    expect(shape(entry("keypress", { key: "x", clientKind: "dog" }, { connectionFrameId: "A" })).queuedBy).toBe("human");
    expect(shape(entry("keypress", { key: "x", clientKind: "HUMAN" })).queuedBy).toBe("agent");
    expect(shape(entry("keypress", { key: "x", clientKind: null })).queuedBy).toBe("agent");
  });
});

// ── T1: one owner for each of the 25 methods, over five shapes of request ──

describe("T1: each of the 25 methods has one owner, for seven shapes of request", () => {
  // The seven shapes of a request, and the owner each one has, whatever the method.
  const shapes: [string, Record<string, unknown>, Partial<Facts>, string][] = [
    ["a frame it names", { frameId: "A" }, {}, "frame A in ws-a"],
    ["no frame: the active one", {}, {}, "frame B in ws-b"],
    ["another workspace than the one of its frame", { frameId: "A", workspaceId: "ws-b" }, {}, "workspace ws-b"],
    ["a frame that is not known: the active workspace", { frameId: "not-known" }, {}, "workspace ws-b"],
    ["no frame and none active: the active workspace", {}, { activeFrameId: null }, "workspace ws-b"],
    ["no frame, the frame of its connection before the active one", {}, { connectionFrameId: "A" }, "frame A in ws-a"],
    ["a frame named and not known, though the connection made one", { frameId: "not-known" }, { connectionFrameId: "A" }, "workspace ws-b"],
  ];

  for (const [label, params, facts, owner] of shapes) {
    test(`CC3: ${label}: the owner is the same for every method, ${owner}`, () => {
      const owners = ALL_METHODS.map((method) => [method, shape(entryOfRequest(method, { ...params }, {
        frames: new Map<string, Frame>(FRAMES), activeFrameId: "B", activeWorkspaceId: "ws-b", ...facts,
      })).owner] as const);
      // Every one of the 25 answers, and each answers the same.
      expect(owners.map(([method]) => method)).toEqual(ALL_METHODS);
      expect(owners.map(([, own]) => own)).toEqual(ALL_METHODS.map(() => owner));
    });
  }

  test("CC2: the class and the identity are read for every method, with the parameters a request of it carries", () => {
    // One real request of each method, as a client sends it.
    const requests: [string, Record<string, unknown>][] = [
      ["keypress", { key: "j", frameId: "A" }], ["eval", { code: "(+ 1 2)" }], ["command", { command: "list-buffers" }],
      ["query", { query: "buffers" }], ["insert", { text: "a" }], ["open", { filepath: "/tmp/f" }], ["save-file", { filename: "/tmp/f" }],
      ["render-state", { frameId: "A" }], ["capture", { format: "ansi" }], ["status", {}], ["clients", {}], ["frames", {}],
      ["client-event", { event: "resize", frameId: "A" }], ["ping", {}], ["server-identity", {}], ["shutdown", {}],
      ["confirmation/mediate", { source: "s", token: "t", kind: "k", detail: "d" }],
      ["workspace-list", {}], ["workspace-new", { name: "w" }], ["workspace-switch", { name: "w" }], ["workspace-save", { name: "w" }],
      ["workspace-kill", { name: "w" }], ["workspace-rename", { oldName: "a", newName: "b" }], ["workspace-load", { filename: "/f" }],
      ["workspace-move-window", { windowId: "w", target: "t" }],
    ];
    expect(requests.map(([method]) => method).sort()).toEqual([...ALL_METHODS].sort());
    for (const [method, params] of requests) {
      const got = shape(entry(method, params));
      const expectedClass: string = REQUEST_CLASS[method] ?? "no class";
      expect(`${got.cls} ${got.origin} ${got.method}`).toBe(`${expectedClass} ${method === "keypress" ? "command" : method === "eval" ? "eval" : "rpc"} ${method}`);
      // And its owner: the frame it names (A), else the one that is active (B). In particular a workspace
      // operation whose own parameter is a `name` stays on the frame of its request.
      expect(got.owner).toBe(params.frameId === "A" ? "frame A in ws-a" : "frame B in ws-b");
    }
  });
});

// ── a difference of today that step 2 closes ─────────────────────────────

describe("T1: the handlers of today and the workspace a request names (until step 2)", () => {
  let server: TmaxServer;

  beforeAll(async () => {
    const editor = await createStartedEditor("");
    server = new TmaxServer(testSocketPath("sched-owner-activate"), true, editor, undefined, true);
  }, SERVER_TIMEOUT);

  afterAll(async () => {
    await forceShutdown(server);
  }, SERVER_TIMEOUT);

  test("CC7: open, eval, insert, command and keypress activate the workspace a request names; save-file and query do not. A pin: it passes before the change", async () => {
    const frameId = server.createFrame("sched-activate");
    const folder = mkdtempSync(join(tmpdir(), "sched-activate-"));
    const file = join(folder, "f.txt");
    const ctx = (server as unknown as { serverContext: () => ServerContext }).serverContext();
    const activated: string[] = [];
    const recording: ServerContext = {
      ...ctx,
      activateWorkspace: async (id) => { activated.push(id); await ctx.activateWorkspace(id); },
      activateFrameWorkspace: async (frame, id) => {
        // The workspace a request names, when it names one; else the one of the frame.
        if (id !== undefined) activated.push(id);
        await ctx.activateFrameWorkspace(frame, id);
      },
    };
    const editing = createEditingHandlers(recording);
    const named = "sched-other-workspace";
    const target = { frameId, workspaceId: named };

    try {
    // Each handler by itself: what it activates with the request, and whether
    // the workspace that was active is back after it. One count for all seven
    // would let one handler activate twice and another never.
    const each = async (method: string, run: () => Promise<unknown>, activations: number): Promise<void> => {
      activated.length = 0;
      await run();
      expect([method, activated.filter((id) => id === named)]).toEqual([method, Array.from({ length: activations }, () => named)]);
      expect([method, (server as unknown as { activeWorkspaceId: string }).activeWorkspaceId]).toEqual([method, "default"]);
    };
    await each("open", () => editing.open({ filepath: file, ...target }), 1);
    await each("eval", () => editing.eval({ code: "(+ 1 2)", ...target }), 1);
    await each("insert", () => editing.insert({ text: "a", ...target }), 1);
    await each("command", () => editing.command({ command: "list-buffers", ...target }), 1);
    await each("keypress", () => editing.keypress({ key: "Escape", ...target }), 1);
    await each("save-file", () => editing["save-file"]({ filename: file, ...target }), 0);
    await each("query", () => editing.query({ query: "buffers", ...target }), 0);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

// ── CC4: the frame the handlers resolve today ─────────────────────────────

  test("CC7: render-state and capture read the view of the frame the request names, whatever workspace the request names. A pin", async () => {
    const frameId = server.createFrame("sched-read");
    const named = "sched-other-workspace";
    const ctx = (server as unknown as { serverContext: () => ServerContext }).serverContext();
    const activated: string[] = [];
    const framesHandlers = createFramesHandlers({
      ...ctx,
      activateWorkspace: async (id) => { activated.push(id); await ctx.activateWorkspace(id); },
      activateFrameWorkspace: async (frame, id) => {
        if (id !== undefined) activated.push(id);
        await ctx.activateFrameWorkspace(frame, id);
      },
    });
    const facts = {
      frames: (server as unknown as { frames: Map<string, Frame> }).frames,
      activeFrameId: (server as unknown as { activeFrameId: string | null }).activeFrameId,
      activeWorkspaceId: "default",
    };
    const withWorkspace = { frameId, workspaceId: named };
    // The function: such a request is owned by the workspace it names.
    for (const method of ["render-state", "capture"]) {
      expect(entryOfRequest(method, withWorkspace, facts)?.owner).toEqual({ kind: "workspace", workspaceId: named });
    }
    // A marker that the named frame carries and the state of the editor does not: a status message, and a cursor.
    const frame = facts.frames.get(frameId) as unknown as { statusMessage: string; cursorPosition: { line: number; column: number } };
    const MARKER = "the-marker-of-the-named-frame";
    frame.statusMessage = MARKER;
    frame.cursorPosition = { line: 1, column: 2 };
    expect(ctx.editor.getState().statusMessage).not.toBe(MARKER);
    expect(ctx.editor.getState().cursorPosition).not.toEqual({ line: 1, column: 2 });
    // The view of the named frame, built from the frame itself: what each answer must carry.
    const viewOfFrame = ctx.frameToEditorState(facts.frames.get(frameId)!);
    const viewOfEditor = ctx.editor.getState();
    expect(viewOfFrame.statusMessage).toBe(MARKER);
    expect(viewOfEditor.statusMessage).not.toBe(MARKER);
    const asState = (result: unknown): { statusMessage?: string; cursorPosition?: unknown } =>
      (typeof result === "string" ? JSON.parse(result) : result) as { statusMessage?: string; cursorPosition?: unknown };
    const size = { format: "text" as const, width: 40, height: 10 };
    const linesOfFrame = captureFrame(viewOfFrame, size.width, size.height);
    const linesOfEditor = captureFrame(viewOfEditor, size.width, size.height);
    expect(linesOfFrame.join("\n")).toContain(MARKER);
    expect(linesOfEditor.join("\n")).not.toContain(MARKER);

    // The whole answer of render-state, built as the handler builds it (src/server/rpc/handlers/frames.ts):
    // the view of the frame, with the transient revision, serialized with the height of its terminal.
    const observability = ctx.frameObservability.get(frameId)?.terminalSize;
    const wireOf = (view: EditorState): SerializedEditorState =>
      editorStateToJson(withTransientRevision(view, ctx.editor.tlispInterpreter), renderHeightForTerminalSize(observability), observability?.width);
    const expectedOfFrame = wireOf(viewOfFrame);
    const expectedOfEditor = wireOf(viewOfEditor);
    expect(expectedOfFrame).not.toEqual(expectedOfEditor);
    // Two fields of the answer are counts of the moment of the answer, not of the view: `bufferRevision` is a
    // count of the time (it differs between two answers of one frame), and `transientRevision` a count of the
    // display layer. The comparison is of every other field, and of the list of the fields themselves.
    const withoutCounters = (answer: SerializedEditorState): Record<string, unknown> => {
      const counters = ["bufferRevision", "transientRevision"] as const;
      const rest: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(answer)) if (!counters.includes(name as never)) rest[name] = value;
      return rest;
    };
    const keysOf = (answer: SerializedEditorState): string[] => Object.keys(answer).sort();
    // The two counters, on an answer: each must be a number. It is asked of every answer: those built here,
    // and those the handlers give.
    const countersAreNumbers = (answer: SerializedEditorState): boolean =>
      typeof answer.bufferRevision === "number" && typeof answer.transientRevision === "number";
    expect(countersAreNumbers(expectedOfFrame)).toBe(true);
    expect(countersAreNumbers(expectedOfEditor)).toBe(true);

    // The handlers of today: with the workspace named and without it, each answer is the whole view of the
    // named frame (it equals the answer built from the frame, and carries its marker), and not the view of
    // the editor. For capture, the lines and the two dimensions.
    activated.length = 0;
    for (const params of [withWorkspace, { frameId }]) {
      const answer = await framesHandlers["render-state"](params);
      expect(countersAreNumbers(answer)).toBe(true);
      expect(keysOf(answer)).toEqual(keysOf(expectedOfFrame));
      expect(withoutCounters(answer)).toEqual(withoutCounters(expectedOfFrame));
      expect(withoutCounters(answer)).not.toEqual(withoutCounters(expectedOfEditor));
      const state = asState(answer);
      expect([state.statusMessage, state.cursorPosition]).toEqual([MARKER, { line: 1, column: 2 }]);
      expect(await framesHandlers.capture({ ...params, ...size })).toEqual({ lines: linesOfFrame, width: size.width, height: size.height });
    }
    expect(activated).toEqual([]);
    // The check has teeth. (a) An answer built from the view of the editor fails the same assertions: it has
    // no marker. (b) An answer that keeps the marker and the cursor and changes one other field fails too:
    // the comparison is of the whole answer.
    expect(withoutCounters(expectedOfEditor)).not.toEqual(withoutCounters(expectedOfFrame));
    expect(expectedOfEditor.statusMessage).not.toBe(MARKER);
    expect(withoutCounters({ ...expectedOfFrame, currentFilename: "changed-by-the-test" })).not.toEqual(withoutCounters(expectedOfFrame));
    expect(withoutCounters({ ...expectedOfFrame, cursorPosition: { line: 1, column: 2 }, statusMessage: MARKER, mode: "insert" })).not.toEqual(withoutCounters(expectedOfFrame));
    expect(keysOf({ ...expectedOfFrame, currentFilename: "changed-by-the-test" })).toEqual(keysOf(expectedOfFrame));
    // (c) An answer whose counter is not a number fails the check of the counters, while every other field
    // is right: the check is asked of the answer itself.
    expect(countersAreNumbers({ ...expectedOfFrame, bufferRevision: "not-a-number" } as unknown as SerializedEditorState)).toBe(false);
    expect(countersAreNumbers({ ...expectedOfFrame, transientRevision: undefined } as unknown as SerializedEditorState)).toBe(false);
    expect(captureFrame(viewOfEditor, size.width, size.height)).toEqual(linesOfEditor);
    expect(linesOfEditor).not.toEqual(linesOfFrame);
  });
});
describe("T1: the frame of the function is the frame the handlers resolve today", () => {
  let server: TmaxServer;

  beforeAll(async () => {
    const editor = await createStartedEditor("");
    server = new TmaxServer(testSocketPath("sched-owner-parity"), true, editor, undefined, true);
  }, SERVER_TIMEOUT);

  afterAll(async () => {
    await forceShutdown(server);
  }, SERVER_TIMEOUT);

  test("CC4: for a named frame, the active frame, a frame that is not known, no frame and no parameters", () => {
    const a = server.createFrame("sched-a");
    const b = server.createFrame("sched-b");
    // The frame made last is the active one.
    // The handlers take the typed parameters (their type says no `undefined`; the code reads one).
    const resolve = (server as unknown as { serverContext: () => ServerContext }).serverContext().resolveFrameOptional as (
      params: FrameTarget | undefined,
    ) => Frame | undefined;
    const frames = (server as unknown as { frames: Map<string, Frame> }).frames;
    const active = (server as unknown as { activeFrameId: string | null }).activeFrameId;
    const facts = { frames, activeFrameId: active, activeWorkspaceId: "default" };
    expect(active).toBe(b);

    // The handlers take the typed parameters; the function takes them as they came.
    const cases: FrameTarget[] = [{ frameId: a }, { frameId: b }, { frameId: "not-known" }, {}];
    for (const params of [...cases, undefined]) {
      const ofHandlers = resolve(params)?.id;
      const ofFunction = entryOfRequest("eval", params as EntryParams | undefined, facts)?.owner;
      if (ofFunction === undefined) throw new Error("eval got no entry");
      expect(ofFunction.kind === "frame" ? ofFunction.frameId : undefined).toBe(ofHandlers);
    }
    // What each case resolves to, so that the loop above is not empty of meaning.
    expect(resolve({ frameId: a })?.id).toBe(a);
    expect(resolve({})?.id).toBe(b);
    expect(resolve({ frameId: "not-known" })).toBeUndefined();
    expect(resolve(undefined)?.id).toBe(b);
  });
});

// ── CC5: the two entries that are not methods ─────────────────────────────

describe("T1: the handshake and the cleanup", () => {
  test("CC5: the handshake is a job of the workspace it asks for, with no frame", () => {
    expect(entryOfHandshake("ws-a", { clientType: "tui", clientKind: "human" })).toEqual({
      owner: { kind: "workspace", workspaceId: "ws-a" },
      entryClass: "workspace",
      identity: { origin: "rpc", method: "connect-frame" },
      queuedBy: "human",
    });
    // A connection that declares nothing counts as an agent.
    expect(entryOfHandshake("ws-a", {}).queuedBy).toBe("agent");
    expect(entryOfHandshake("ws-a", undefined).queuedBy).toBe("agent");
    expect(entryOfHandshake("ws-a", { clientKind: "robot" }).queuedBy).toBe("agent");
  });

  test("CC5: the cleanup of a connection is a job of the frame that goes away", () => {
    expect(entryOfCleanup({ id: "A", workspaceId: "ws-a", clientKind: "human" } as unknown as Frame, "ws-b")).toEqual({
      owner: { kind: "frame", frameId: "A", workspaceId: "ws-a", clientKind: "human" },
      entryClass: "workspace",
      identity: { origin: "rpc", method: "disconnect" },
      queuedBy: "human",
    });
    // A frame without a workspace is in the one that is active; an agent stays an agent.
    expect(entryOfCleanup({ id: "B", clientKind: "agent" } as unknown as Frame, "ws-b")).toEqual({
      owner: { kind: "frame", frameId: "B", workspaceId: "ws-b", clientKind: "agent" },
      entryClass: "workspace",
      identity: { origin: "rpc", method: "disconnect" },
      queuedBy: "agent",
    });
  });

  test("CC5: neither is a method the router knows, so there are 27 entries and 25 methods", () => {
    const noFrames = { frames: new Map<string, Frame>(), activeFrameId: null, activeWorkspaceId: "ws" };
    expect(isRpcMethod("connect-frame")).toBe(false);
    expect(isRpcMethod("disconnect")).toBe(false);
    // Asked of the function: a request of either name gets no entry, as a method the router does not know.
    expect(entryOfRequest("connect-frame", {}, noFrames)).toBeUndefined();
    expect(entryOfRequest("disconnect", {}, noFrames)).toBeUndefined();
    expect(REQUEST_CLASS["connect-frame"]).toBeUndefined();
    expect(REQUEST_CLASS["disconnect"]).toBeUndefined();
    expect(Object.keys(REQUEST_CLASS)).toHaveLength(25);
  });
});

// ── CC6: the scope ────────────────────────────────────────────────────────

describe("T1: the evaluation scope", () => {
  test("CC6 (a pin: its run passes before the change; the type check below is the proof): the scope keeps the origin and the method it is given, also after an await", async () => {
    const scope = { origin: "rpc" as const, method: "open", owner: "A" };
    const seen: unknown[] = [];
    await runInScope(scope, async () => {
      seen.push(currentScope());
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(currentScope());
    });
    expect(seen).toEqual([scope, scope]);
    expect(currentScope()).toBeUndefined();
    // The three origins the scope had are still ones it takes, and `rpc` is the fourth.
    const origins: EvaluationOrigin[] = ["command", "eval", "callback", "rpc"];
    for (const origin of origins) {
      const seenOrigin = runInScope({ origin }, () => currentScope()?.origin);
      expect(seenOrigin).toBe(origin);
    }
    // A scope without a method, as the key press and the eval request make one today.
    expect(runInScope({ origin: "command", owner: "A" }, () => currentScope())).toEqual({ origin: "command", owner: "A" });
  });

  test("CC6 (a pin as well: its assertions run and pass before the change; the type check is the proof): `rpc` with a method compiles; an origin outside the four does not", () => {
    // These two lines are checked by `bun run typecheck:test`, not by this run.
    // On main, where the origin `rpc` and the field `method` do not exist, the
    // first line is a type error (TS2322 / TS2353): `sh GRADE/s1/before.sh types` shows it.
    const scope: EvaluationScope = { origin: "rpc", method: "open", owner: "A" };
    // @ts-expect-error an origin that is not one of the four is not a scope
    const notAScope: EvaluationScope = { origin: "robot" };
    expect([scope.origin, scope.method, notAScope.origin]).toEqual(["rpc", "open", "robot"]);
  });
});
