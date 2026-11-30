/**
 * @file scheduler.ts
 * @description The scheduler of the debugger (SPEC-DBG-SCHEDULER-DESIGN).
 *
 *   Step 1 holds the words of part 3.1 of the design and the pure functions
 *   that give each entry of the daemon its owner, its class and its identity
 *   (part 3.4). The queue and the slice (step 2), the cooperative wait (step
 *   4) and the parking of an owner (phase 2) come here too: the scheduler
 *   lives in the editor, so that the daemon and the single-process editor use
 *   the same one.
 *
 *   TypeScript provides these facts and no decision that a user sees. What
 *   each class does is the design's (part 3.4 and 3.9).
 */

import { readClientKind } from "../../core/contracts/workspace.ts";
import type { ClientKind } from "../../core/contracts/workspace.ts";
import type { EvaluationOrigin } from "../../tlisp/evaluation-scope.ts";

// ── The words (design, part 3.1 and 3.4) ───────────────────────────────────

/** What a frame is to the scheduler. `Frame` in `core/contracts/workspace.ts` is one. */
export interface FrameFact {
  readonly id: string;
  /** The workspace of the frame. A frame without one is in the active workspace. */
  readonly workspaceId?: string;
  /** Who the connection that made the frame said it was (decision 17). A frame without a mark counts as an agent. */
  readonly clientKind?: ClientKind;
}

/**
 * An owner: the one whose state a piece of work holds. A frame, with its
 * workspace; or a workspace alone, when no frame is the owner: the request
 * names another workspace than the one of its frame, or no frame is found for
 * it. The local owner of the single-process editor comes with step 8.
 */
export type Owner =
  | {
    readonly kind: "frame";
    readonly frameId: string;
    readonly workspaceId: string;
    readonly clientKind: ClientKind;
  }
  | {
    readonly kind: "workspace";
    readonly workspaceId: string;
  };

/**
 * The class of an entry of the daemon. The first two classes take a slice for
 * their owner; the other two go on without one (design, part 3.4).
 */
export type EntryClass =
  /** It changes the editor for a frame. */
  | "editor"
  /** An operation on a workspace. */
  | "workspace"
  /** It reads a state that was published, or records a fact about a frame. */
  | "published"
  /** No editor. */
  | "none";

/** Who started a piece of work, and by which method when it is a request. */
export interface EntryIdentity {
  readonly origin: EvaluationOrigin;
  /** The name of the method of a request, or of an entry that is not a method. */
  readonly method: string;
}

/** What the scheduler needs to know about one entry of the daemon. */
export interface Entry {
  readonly owner: Owner;
  readonly entryClass: EntryClass;
  readonly identity: EntryIdentity;
  /** A human or an agent: the one who queued it (decision 3). */
  readonly queuedBy: ClientKind;
}

/** The two entries that are not methods (design, part 3.4). */
const HANDSHAKE = "connect-frame";
const CLEANUP = "disconnect";

/**
 * The class of each of the 25 methods the router knows
 * (`src/server/rpc/router.ts`, `HANDLES`). The design's part 3.4 has the same
 * table. A test reads the router's list against this one: a method that is
 * added there has to have its class here.
 */
export const REQUEST_CLASS: Readonly<Record<string, EntryClass>> = Object.freeze({
  // It changes the editor for a frame.
  keypress: "editor",
  eval: "editor",
  command: "editor",
  query: "editor",
  insert: "editor",
  open: "editor",
  "save-file": "editor",
  // An operation on a workspace.
  "workspace-list": "workspace",
  "workspace-new": "workspace",
  "workspace-switch": "workspace",
  "workspace-save": "workspace",
  "workspace-load": "workspace",
  "workspace-kill": "workspace",
  "workspace-rename": "workspace",
  "workspace-move-window": "workspace",
  // It reads a state that was published, or records a fact about a frame.
  "render-state": "published",
  capture: "published",
  status: "published",
  clients: "published",
  frames: "published",
  "client-event": "published",
  // No editor.
  ping: "none",
  "server-identity": "none",
  shutdown: "none",
  "confirmation/mediate": "none",
});

/** What the scheduler needs to know about the daemon to place one request. */
export interface EntryFacts {
  /** The frames the daemon knows. */
  readonly frames: ReadonlyMap<string, FrameFact>;
  /** The frame that is active, when there is one. */
  readonly activeFrameId: string | null;
  readonly activeWorkspaceId: string;
  /**
   * The frame the connection that sent the request made with `connect-frame`:
   * the last one it made. Nothing, for a connection that made no frame.
   */
  readonly connectionFrameId?: string | null;
}

/**
 * The parameters of a request, as they came. Three of their fields are read
 * here: `frameId`, `workspaceId` and `clientKind`. The others belong to the
 * method, and the router checks them.
 */
export type EntryParams = Readonly<Record<string, unknown>>;

/** A name that is not empty, or undefined. */
const named = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/**
 * The class of a method, or undefined for a name that is not one of the 25.
 * The lookup is by a property of the table itself, so that a name from the
 * prototype of an object (`toString`) is not taken for a method.
 */
const classOf = (method: string): EntryClass | undefined =>
  Object.prototype.hasOwnProperty.call(REQUEST_CLASS, method) ? REQUEST_CLASS[method] : undefined;

/**
 * The frame a request is for, in the order of the design (part 3.4, step 1).
 * 1. The frame it names, when the daemon knows it. A frame that is named and
 *    not known is no frame, and nothing else is tried: so does
 *    `resolveFrameOptional` of the daemon (`src/server/server.ts`), and a test
 *    holds the two together.
 * 2. Else the frame of its connection, when the daemon knows it. The daemon
 *    gives that frame as a named frame to three methods (`keypress`,
 *    `render-state`, `client-event`); the design gives it to every request.
 * 3. Else the frame that is active, when there is one.
 * A frame of a connection that is no longer known counts as none: the request
 * goes to the frame that is active.
 */
const frameOf = (params: EntryParams | undefined, facts: EntryFacts): FrameFact | undefined => {
  if (params?.frameId) return facts.frames.get(params.frameId as string);
  if (facts.connectionFrameId) {
    const ofConnection = facts.frames.get(facts.connectionFrameId);
    if (ofConnection !== undefined) return ofConnection;
  }
  if (facts.activeFrameId) return facts.frames.get(facts.activeFrameId);
  return undefined;
};

/**
 * Give a request of the daemon its owner, its class, its identity and the one
 * who queued it (design, part 3.4). The owner is chosen in this order: the
 * frame of the request; a request that names another workspace than the one of
 * that frame; a request for which no frame is found; every other request.
 * @param method - The name of the method
 * @param params - The parameters of the request, as they came
 * @param facts - What the daemon knows now
 * @returns The entry, or undefined for a method the router does not know
 */
export const entryOfRequest = (method: string, params: EntryParams | undefined, facts: EntryFacts): Entry | undefined => {
  const entryClass = classOf(method);
  if (entryClass === undefined) return undefined;
  const frame = frameOf(params, facts);
  const workspaceOfFrame = frame?.workspaceId ?? facts.activeWorkspaceId;
  // A frame without a mark counts as an agent.
  const frameOwner = (known: FrameFact): Owner => ({
    kind: "frame",
    frameId: known.id,
    workspaceId: workspaceOfFrame,
    clientKind: known.clientKind ?? "agent",
  });
  const namesWorkspace = named(params?.workspaceId);
  // A workspace the request names, other than the one of the frame (or than
  // the active one, when no frame is found), is the owner, with no frame.
  const owner: Owner = namesWorkspace !== undefined && namesWorkspace !== workspaceOfFrame
    ? { kind: "workspace", workspaceId: namesWorkspace }
    : frame !== undefined
      ? frameOwner(frame)
      // No frame is found: the workspace it names, which here is the active one.
      : { kind: "workspace", workspaceId: workspaceOfFrame };
  return {
    owner,
    entryClass,
    identity: { origin: originOf(method), method },
    queuedBy: whoQueued(params, facts),
  };
};

/**
 * The origin of a request. A key press is a command and an `eval` request is an
 * evaluation; every other method is the daemon working for a client.
 */
const originOf = (method: string): EvaluationOrigin =>
  method === "keypress" ? "command" : method === "eval" ? "eval" : "rpc";

/**
 * Who queued a request (decisions 3 and 17): what the request itself says; else
 * the frame of the connection that sent it, whose mark the daemon keeps; else
 * an agent, because a connection that declares nothing counts as one.
 */
const whoQueued = (params: EntryParams | undefined, facts: EntryFacts): ClientKind =>
  readClientKind(params?.clientKind)
  ?? markOfConnection(facts)
  ?? "agent";

/** The mark of the frame of the connection, when there is one and it has a mark. */
const markOfConnection = (facts: EntryFacts): ClientKind | undefined =>
  facts.connectionFrameId !== undefined && facts.connectionFrameId !== null
    ? facts.frames.get(facts.connectionFrameId)?.clientKind
    : undefined;

/**
 * Give the handshake (`connect-frame`) its entry. It is not one of the 25
 * methods. The frame is made inside the job, so the owner is the workspace the
 * handshake asks for, with no frame. The class is that of an operation on a
 * workspace: the handshake changes the editor and the workspaces.
 * @param workspaceId - The workspace the handshake asks for
 * @param params - The parameters of the handshake, as they came
 * @returns The entry
 */
export const entryOfHandshake = (workspaceId: string, params: EntryParams | undefined): Entry => ({
  owner: { kind: "workspace", workspaceId },
  entryClass: "workspace",
  identity: { origin: "rpc", method: HANDSHAKE },
  queuedBy: readClientKind(params?.clientKind) ?? "agent",
});

/**
 * Give the cleanup of a connection that goes away its entry. It is not one of
 * the 25 methods. The owner is the frame that goes away: a job of an owner
 * that is gone is dropped and is not run (design, part 3.4).
 * @param frame - The frame that goes away
 * @param activeWorkspaceId - The workspace that is active
 * @returns The entry
 */
export const entryOfCleanup = (frame: FrameFact, activeWorkspaceId: string): Entry => {
  // A frame without a mark counts as an agent.
  const clientKind = frame.clientKind ?? "agent";
  return {
    owner: {
      kind: "frame",
      frameId: frame.id,
      workspaceId: frame.workspaceId ?? activeWorkspaceId,
      clientKind,
    },
    entryClass: "workspace",
    identity: { origin: "rpc", method: CLEANUP },
    queuedBy: clientKind,
  };
};
