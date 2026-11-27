/**
 * @file debug-snapshot.ts
 * @description Immutable, bounded failure snapshot of the T-Lisp call stack
 * (RFC-043, section 5.11 "The snapshot is data" and 6.4 item 3).
 *
 * The snapshot is taken when an error first appears, before the stack
 * unwinds. It copies every argument and binding into plain data that cannot
 * be evaluated and cannot change afterwards:
 *
 * - A scalar is copied. A list and a hashmap are copied recursively.
 * - A function, a macro, a promise and any value of an unknown shape become
 *   an opaque marker that holds only a short description.
 * - A list or hashmap reached a second time (shared, or a cycle) becomes a
 *   back-reference marker that carries the id it was first given.
 *
 * Everything is bounded by {@link CAPTURE_LIMITS}, with ONE budget of nodes
 * and of text for all frames, arguments and bindings together. A "node" is
 * one value visited, whether it is copied or replaced by a marker.
 *
 * The capture never throws and never loops forever. It does not recurse: an
 * explicit work queue and an identity table drive it. If anything goes
 * wrong, a minimal snapshot that holds only the error is returned.
 */

import type { TLispEnvironment, TLispValue } from "./types.ts";
import type { SourceSpan } from "./source.ts";
import {
  createBoolean,
  createHashmap,
  createList,
  createNil,
  createNumber,
  createString,
  createSymbol,
} from "./values.ts";

/** A position. `line` and `column` are 0-based, like SourcePosition in src/tlisp/source.ts. */
export interface SnapshotLocation {
  file?: string;
  line: number;
  column: number;
  /** The revision of the source of the position (RFC-043, Phase 1). It is plain data, so the snapshot shares it. */
  source?: import("./source-identity.ts").SourceRevision;
}

export type SnapshotPhase = "read" | "macro" | "run";
export type SnapshotLimit = "frames" | "nodes" | "text" | "depth";

/** What the caller knows about one frame of the stack. */
export interface DebugFrameSnapshotInput {
  name: string;
  native: boolean;                        // a TypeScript function (a builtin)
  definition: SnapshotLocation | null;    // where the function was defined
  call: SnapshotLocation | null;         // the call expression that entered the frame
  args: readonly TLispValue[];
  env: TLispEnvironment | null;           // the environment made for the call
  activeEnv: TLispEnvironment | null;     // the environment of the expression running in the frame now (a `let` child, or the call env)
}

/** One captured binding of a frame. */
export interface DebugBindingSnapshot {
  name: string;
  value: TLispValue;
}

/** The frame as captured. `args` and `bindings` hold captured values (see markers). */
export interface DebugFrameSnapshot {
  name: string;
  native: boolean;
  definition: SnapshotLocation | null;
  call: SnapshotLocation | null;
  args: TLispValue[];
  bindings: ReadonlyArray<DebugBindingSnapshot>;
  /** What could not be captured, one short sentence each (for example: "environment not available"). */
  unavailable: string[];
}

export interface FailureSnapshot {
  evaluationId: number;
  phase: SnapshotPhase;
  code: string | null;
  message: string;
  /** Where the error was made, when known. */
  failure: SnapshotLocation | null;
  /** In stack order: index 0 is the outermost frame, the last is the innermost. */
  frames: DebugFrameSnapshot[];
  /** Older frames that the frame limit left out. */
  omitted: number;
  /** The limits that were reached, each once. */
  limits: SnapshotLimit[];
  /** True when the capture itself failed and only the error could be kept. */
  minimal: boolean;
}

/** The bounds of one snapshot. When one is reached, a marker names it. */
export const CAPTURE_LIMITS: Readonly<{ frames: number; nodes: number; textBytes: number; depth: number }> = Object.freeze({
  frames: 256,
  nodes: 10_000,
  textBytes: 1_048_576,
  depth: 32,
});

export interface CaptureErrorInput {
  message: string;
  code?: string | null;
}

export interface CaptureContextInput {
  evaluationId: number;
  phase: SnapshotPhase;
  /** File of the failing expression, when known. */
  failureFile?: string | null;
  /** Span of the failing expression, when known. */
  failureSpan?: SourceSpan | null;
  /** Older frames that the stack limit dropped before the capture. */
  omitted?: number;
}

/** Where a copied value is written when its job runs. */
type Slot =
  /** The value is appended to a list (or the argument list). A cut string is followed by the text marker. */
  | { readonly kind: "append"; readonly target: TLispValue[] }
  /** The value replaces one slot of a hashmap or of the binding list. */
  | { readonly kind: "single"; readonly set: (result: TLispValue) => void };

/** One value waiting to be copied. `undefined` marks a hole of a sparse array. */
interface Job {
  readonly value: TLispValue | undefined;
  readonly depth: number;
  readonly slot: Slot;
}

/** The mutable state of one capture. Shared by all frames. */
interface CaptureState {
  /** Nodes visited so far. */
  nodes: number;
  /** Bytes of string text copied so far. */
  textBytes: number;
  /** Every list and hashmap reached so far, with the id it was given. */
  readonly ids: Map<TLispValue, number>;
  nextId: number;
  readonly limits: SnapshotLimit[];
  /** True once the node budget was reached; nothing more is copied. */
  stopped: boolean;
  readonly queue: Job[];
}

const ASCII_ONLY = /^[\x00-\x7f]*$/;
const ENCODER = new TextEncoder();

/**
 * Number of bytes of a string as UTF-8 text.
 * @param text - The string to measure
 * @returns The UTF-8 byte length
 */
const utf8ByteLength = (text: string): number =>
  ASCII_ONLY.test(text) ? text.length : ENCODER.encode(text).length;

/**
 * The longest prefix of a string that fits in a byte budget.
 * @param text - The string to cut
 * @param maxBytes - The bytes available
 * @returns The prefix (empty when nothing fits)
 */
const cutToBytes = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0) return "";
  // The byte length of a prefix grows with its length, so a binary search finds the longest prefix that fits.
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (utf8ByteLength(text.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
};

/**
 * Make the marker of a limit that was reached.
 * @param limit - The limit
 * @returns The marker `{ "type": "truncated", "limit": ... }`
 */
const truncatedMarker = (limit: SnapshotLimit): TLispValue =>
  createHashmap([
    ["type", createString("truncated")],
    ["limit", createString(limit)],
  ]);

/**
 * Make the marker of a list or hashmap that was reached before.
 * @param id - The id the container was first given
 * @returns The marker `{ "type": "back-reference", "id": ... }`
 */
const backReferenceMarker = (id: number): TLispValue =>
  createHashmap([
    ["type", createString("back-reference")],
    ["id", createNumber(id)],
  ]);

/**
 * Make the marker of a value that is kept as an opaque description.
 * @param description - A short description, cut to 80 characters
 * @returns The marker `{ "type": "opaque", "description": ... }`
 */
const opaqueMarker = (description: string): TLispValue =>
  createHashmap([
    ["type", createString("opaque")],
    ["description", createString(description.slice(0, 80))],
  ]);

/**
 * Describe a value that is not copied, without keeping any live object.
 * @param value - The value to describe
 * @returns A short description
 */
const describeOpaque = (value: TLispValue): string => {
  const type = typeof value.type === "string" ? value.type : "unknown";
  switch (type) {
    case "function": {
      const name = (value as { name?: unknown }).name;
      return typeof name === "string" && name.length > 0 ? `#<function ${name}>` : "#<function>";
    }
    case "macro": {
      const name = (value as { name?: unknown }).name;
      return typeof name === "string" && name.length > 0 ? `#<macro ${name}>` : "#<macro>";
    }
    case "promise": {
      const resolved = (value as { resolved?: unknown }).resolved === true;
      return resolved ? "#<promise resolved>" : "#<promise pending>";
    }
    default:
      return `#<${type} value>`;
  }
};

/**
 * Write a copied value or a marker into its slot.
 * @param slot - Where the value belongs
 * @param result - The copied value or marker
 */
const put = (slot: Slot, result: TLispValue): void => {
  if (slot.kind === "append") slot.target.push(result);
  else slot.set(result);
};

/**
 * Record a limit that was reached, once.
 * @param state - The capture state
 * @param limit - The limit that was reached
 */
const noteLimit = (state: CaptureState, limit: SnapshotLimit): void => {
  if (!state.limits.includes(limit)) state.limits.push(limit);
};

/**
 * Stop the capture: the node budget is used up.
 * @param state - The capture state
 * @param slot - The slot of the value that did not fit
 */
const stopAtNodeLimit = (state: CaptureState, slot: Slot): void => {
  noteLimit(state, "nodes");
  put(slot, truncatedMarker("nodes"));
  state.stopped = true;
  state.queue.length = 0;
};

/**
 * Copy one string within the text budget. A string that does not fit is cut
 * and, in a list, followed by the text marker; in a single slot it is
 * represented by the marker.
 * @param state - The capture state
 * @param job - The job of the string
 */
const copyString = (state: CaptureState, job: Job): void => {
  const text = job.value?.value;
  if (typeof text !== "string") {
    put(job.slot, opaqueMarker("malformed string value"));
    return;
  }
  const bytes = utf8ByteLength(text);
  const remaining = CAPTURE_LIMITS.textBytes - state.textBytes;
  if (bytes <= remaining) {
    state.textBytes += bytes;
    put(job.slot, createString(text));
    return;
  }
  noteLimit(state, "text");
  const cut = cutToBytes(text, remaining);
  if (cut.length > 0 && job.slot.kind === "append") {
    state.textBytes += utf8ByteLength(cut);
    job.slot.target.push(createString(cut));
  }
  put(job.slot, truncatedMarker("text"));
};

/**
 * Queue the elements of a list for copying, in order (the queue is last-in first-out).
 * @param state - The capture state
 * @param items - The elements of the original list
 * @param depth - The depth of the elements
 * @param slotFor - The slot of the element at an index
 */
const queueElements = (
  state: CaptureState,
  items: readonly (TLispValue | undefined)[],
  depth: number,
  slotFor: (index: number) => Slot,
): void => {
  for (let index = items.length - 1; index >= 0; index--) {
    state.queue.push({ value: items[index], depth, slot: slotFor(index) });
  }
};

/**
 * Copy a list or a hashmap: a fresh container now, its children by jobs.
 * @param state - The capture state
 * @param job - The job of the container
 */
const copyContainer = (state: CaptureState, job: Job): void => {
  const value = job.value;
  if (value === undefined) {
    put(job.slot, opaqueMarker("missing element"));
    return;
  }
  const knownId = state.ids.get(value);
  if (knownId !== undefined) {
    put(job.slot, backReferenceMarker(knownId));
    return;
  }
  if (job.depth >= CAPTURE_LIMITS.depth) {
    noteLimit(state, "depth");
    put(job.slot, truncatedMarker("depth"));
    return;
  }
  const inner = value.value;
  if (value.type === "list") {
    if (!Array.isArray(inner)) {
      put(job.slot, opaqueMarker("malformed list"));
      return;
    }
    state.ids.set(value, state.nextId);
    state.nextId += 1;
    const copy = createList([]);
    put(job.slot, copy);
    queueElements(state, inner, job.depth + 1, () => ({ kind: "append", target: copy.value }));
    return;
  }
  if (!(inner instanceof Map)) {
    put(job.slot, opaqueMarker("malformed hashmap"));
    return;
  }
  state.ids.set(value, state.nextId);
  state.nextId += 1;
  const copy = createHashmap();
  const map = copy.value;
  put(job.slot, copy);
  const entries = Array.from(inner.entries(), ([key, child]) => ({
    key: typeof key === "string" ? key : String(key),
    child,
  }));
  queueElements(
    state,
    entries.map((entry) => entry.child),
    job.depth + 1,
    (index) => {
      const key = entries[index]?.key ?? "";
      return { kind: "single", set: (result: TLispValue) => map.set(key, result) };
    },
  );
};

/**
 * Visit one value: copy it, or put its marker in the slot.
 * @param state - The capture state
 * @param job - The value to visit
 */
const visit = (state: CaptureState, job: Job): void => {
  if (state.nodes >= CAPTURE_LIMITS.nodes) {
    stopAtNodeLimit(state, job.slot);
    return;
  }
  state.nodes += 1;
  const value = job.value;
  if (value === undefined || value === null || typeof value !== "object") {
    put(job.slot, opaqueMarker("missing element"));
    return;
  }
  const inner = value.value;
  switch (value.type) {
    case "nil":
      put(job.slot, createNil());
      return;
    case "boolean":
      put(job.slot, typeof inner === "boolean" ? createBoolean(inner) : opaqueMarker("malformed boolean value"));
      return;
    case "number":
      put(job.slot, typeof inner === "number" ? createNumber(inner) : opaqueMarker("malformed number value"));
      return;
    case "string":
      copyString(state, job);
      return;
    case "symbol":
      put(job.slot, typeof inner === "string" ? createSymbol(inner) : opaqueMarker("malformed symbol value"));
      return;
    case "list":
    case "hashmap":
      copyContainer(state, job);
      return;
    default:
      put(job.slot, opaqueMarker(describeOpaque(value)));
  }
};

/**
 * Run the queued jobs until the queue is empty or the capture stopped.
 * @param state - The capture state
 */
const drain = (state: CaptureState): void => {
  while (!state.stopped) {
    const job = state.queue.pop();
    if (job === undefined) return;
    visit(state, job);
  }
};

/**
 * Copy a location so that the snapshot shares no object with the caller.
 * @param location - The location, or null
 * @returns A fresh location, or null
 */
const copyLocation = (location: SnapshotLocation | null): SnapshotLocation | null => {
  if (location === null) return null;
  const copy: SnapshotLocation = { line: location.line, column: location.column };
  if (typeof location.file === "string") copy.file = location.file;
  if (location.source) copy.source = location.source;
  return copy;
};

/**
 * Collect the bindings to show for a frame: the own bindings of `start` and
 * of each parent up to and including `stop`. The innermost binding of a
 * name wins. When `stop` is null, only the own bindings of `start` are taken,
 * because the scopes that belong to the call cannot be told apart.
 * @param start - The environment of the expression running now
 * @param stop - The call environment of the frame, or null
 * @returns The bindings, sorted by name
 */
const collectBindings = (
  start: TLispEnvironment,
  stop: TLispEnvironment | null,
): Array<{ name: string; value: TLispValue }> => {
  const innermost = new Map<string, TLispValue>();
  const visited = new Set<TLispEnvironment>();
  let current: TLispEnvironment | undefined = start;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    for (const [name, bound] of current.bindings) {
      if (!innermost.has(name)) innermost.set(name, bound);
    }
    if (stop === null || current === stop) break;
    current = current.parent;
  }
  return Array.from(innermost.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => ({ name, value }));
};

/**
 * Copy the bindings of a frame into its snapshot, one binding at a time.
 * When the node budget runs out, each binding that is left is marked. It is
 * not left out without a word.
 * @param state - The capture state
 * @param input - The frame as the caller describes it
 * @returns The captured bindings, in name order
 */
const captureBindings = (state: CaptureState, input: DebugFrameSnapshotInput): DebugBindingSnapshot[] => {
  const captured: DebugBindingSnapshot[] = [];
  const start = input.activeEnv !== null ? input.activeEnv : input.env;
  if (start === null) return captured;
  for (const pair of collectBindings(start, input.env)) {
    if (state.stopped) {
      captured.push({ name: pair.name, value: truncatedMarker("nodes") });
      continue;
    }
    let value: TLispValue | undefined;
    state.queue.push({
      value: pair.value,
      depth: 0,
      slot: { kind: "single", set: (result) => { value = result; } },
    });
    drain(state);
    captured.push({ name: pair.name, value: value ?? truncatedMarker("nodes") });
  }
  return captured;
};

/**
 * Capture one frame: its arguments, then its bindings.
 * @param state - The capture state
 * @param input - The frame as the caller describes it
 * @returns The captured frame
 */
const captureFrame = (state: CaptureState, input: DebugFrameSnapshotInput): DebugFrameSnapshot => {
  const args: TLispValue[] = [];
  const unavailable: string[] = [];
  if (!state.stopped) {
    queueElements(state, input.args, 0, () => ({ kind: "append", target: args }));
    drain(state);
  }
  const noEnvironment = input.activeEnv === null && input.env === null;
  const bindings = noEnvironment || state.stopped ? [] : captureBindings(state, input);
  if (noEnvironment) unavailable.push("environment not available");
  if (state.stopped) unavailable.push("capture stopped at the node limit");
  return {
    name: input.name,
    native: input.native,
    definition: copyLocation(input.definition),
    call: copyLocation(input.call),
    args,
    bindings,
    unavailable,
  };
};

/**
 * Where the error was made, when the caller knows it.
 * @param context - What the caller knows about the failure
 * @returns The location, or null
 */
const failureLocation = (context: CaptureContextInput): SnapshotLocation | null => {
  const span = context.failureSpan;
  if (span === null || span === undefined) return null;
  const file = context.failureFile;
  const location: SnapshotLocation = { line: span.start.line, column: span.start.column };
  if (typeof file === "string") location.file = file;
  if (span.source) location.source = span.source;
  return location;
};

/**
 * Read a value safely: when reading it throws, return the fallback.
 * @param read - The read to try
 * @param fallback - What to return when the read throws
 * @returns The value read, or the fallback
 */
const safeRead = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/**
 * Make the minimal snapshot: only the error, the failure location and no frames.
 * @param error - The error as the caller describes it
 * @param context - What the caller knows about the failure
 * @returns The minimal snapshot
 */
const minimalSnapshot = (error: CaptureErrorInput, context: CaptureContextInput): FailureSnapshot => {
  const evaluationId = safeRead(() => context.evaluationId, 0);
  const phase = safeRead(() => context.phase, "run");
  const code = safeRead(() => error.code, null);
  const message = safeRead(() => error.message, "");
  return {
    evaluationId: typeof evaluationId === "number" && Number.isFinite(evaluationId) ? evaluationId : 0,
    phase: phase === "read" || phase === "macro" || phase === "run" ? phase : "run",
    code: typeof code === "string" ? code : null,
    message: typeof message === "string" ? message : "",
    failure: safeRead(() => failureLocation(context), null),
    frames: [],
    omitted: safeRead(() => context.omitted ?? 0, 0),
    limits: [],
    minimal: true,
  };
};

/**
 * Capture the whole stack within the limits.
 * @param frames - The stack in stack order: index 0 is the outermost frame
 * @param error - The error as the caller describes it
 * @param context - What the caller knows about the failure
 * @returns The snapshot
 */
const capture = (
  frames: readonly DebugFrameSnapshotInput[],
  error: CaptureErrorInput,
  context: CaptureContextInput,
): FailureSnapshot => {
  const state: CaptureState = {
    nodes: 0,
    textBytes: 0,
    ids: new Map(),
    nextId: 1,
    limits: [],
    stopped: false,
    queue: [],
  };
  // The newest frames are kept when the stack is longer than the frame limit.
  const first = Math.max(0, frames.length - CAPTURE_LIMITS.frames);
  if (first > 0 || (context.omitted ?? 0) > 0) noteLimit(state, "frames");
  return {
    evaluationId: context.evaluationId,
    phase: context.phase,
    code: error.code ?? null,
    message: error.message,
    failure: failureLocation(context),
    // Captured from the frame nearest the error, so that frame and the
    // callers near it are complete when the node budget runs out. The
    // snapshot still lists the frames from the outermost one.
    frames: frames.slice(first).reverse().map((input) => captureFrame(state, input)).reverse(),
    // The stack keeps its newest 256 frames and counts the others; a longer
    // stack that is handed in here is cut above.
    omitted: first + (context.omitted ?? 0),
    limits: state.limits,
    minimal: false,
  };
};

/**
 * Take the failure snapshot of a call stack, before the stack unwinds.
 *
 * The result is plain data: no live list, hashmap, function or environment
 * is kept. One budget of nodes and of text is shared by all frames. The
 * frames are captured from the one nearest the error, so that frame and
 * the callers near it are complete when the node budget runs out.
 *
 * This function never throws and never replaces the original error. When
 * anything goes wrong inside the capture, it returns a minimal snapshot
 * (`minimal: true`) that holds only the error.
 *
 * @param frames - The stack in stack order: index 0 is the outermost frame, the last is the innermost
 * @param error - The error as the caller describes it
 * @param context - What the caller knows about the failure
 * @returns The snapshot
 */
export const captureFailureSnapshot = (
  frames: readonly DebugFrameSnapshotInput[],
  error: CaptureErrorInput,
  context: CaptureContextInput,
): FailureSnapshot => {
  try {
    return capture(frames, error, context);
  } catch {
    return minimalSnapshot(error, context);
  }
};
