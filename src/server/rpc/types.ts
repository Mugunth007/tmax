/**
 * @file rpc/types.ts
 * @description CHORE-44 Change 5 — typed JSON-RPC request/result map for the
 * tmax daemon (AC5.1/AC5.2/AC5.7). Every method the daemon accepts is declared
 * here with its EXACT params + result types; the router (rpc/router.ts)
 * dispatches against this map so handler params/results contain no `any`, no
 * `unknown` result placeholder, and no catch-all index signature.
 *
 * Param shapes are derived from the existing handler bodies (every field the
 * legacy untyped `params` ever read is named explicitly). Result shapes are
 * derived from the value each handler returns (AC5.7). Open/dynamic shapes
 * (render-state, query, status, …) use named interfaces with `JsonValue` for
 * the genuinely-open tail instead of a blanket `unknown`.
 *
 * Adding a method = add an entry here + a handler in the router. There is no
 * escape hatch (`any`/`unknown`/index signature) — every method declares its
 * exact contract.
 */

// Log types used by query params (re-exported from log-entry for precision).
import type { LogCategory, LogEntry, LogView } from "../../editor/log-entry.ts";
import type { LogLevel, MessageEntry } from "../../editor/message-log.ts";
import type {
  EditorConfig,
  EditorState,
  JsonValue,
  MinibufferRenderView,
  WhichKeyBinding,
  Window,
  Tab,
} from "../../core/contracts/editor.ts";
import type { Position, TerminalSize } from "../../core/contracts/primitives.ts";

export type { JsonValue } from "../../core/contracts/editor.ts";

/**
 * The daemon/client wire-protocol version (RFC-025 change #1 / SPEC-070).
 * Bump ONLY on a breaking wire-protocol change. Clients declare this on every
 * request envelope (`protocolVersion`); the daemon refuses a mismatch with a
 * machine-readable `protocol_mismatch` error (-32600) before dispatch.
 * Single source of truth — import this everywhere; never hardcode the number.
 *
 * v2 (issue #46): the serialized editor state carries `visibleLines` (the
 * viewport rows), `totalLines`, and a `bufferRevision` counter instead of the
 * full `bufferContent`. Windows/tabs no longer carry `bufferContent` either.
 * An old v1 client (expecting `bufferContent`) is refused so it can't silently
 * render a blank viewport against a v2 daemon.
 */
export const PROTOCOL_VERSION = 2;

/**
 * Transition gate (RFC-025 #1). While `false`, clients that OMIT
 * `protocolVersion` are tolerated (protects an old client binary against a
 * new daemon across a binary swap). A DECLARED-but-wrong version is ALWAYS
 * refused. Flip to `true` next release to enforce the field on all clients.
 */
export const ENFORCE_PROTOCOL_VERSION = false;

export interface DiagnosticResult {
  severity?: JsonValue;
  code?: JsonValue;
  message?: JsonValue;
  source?: JsonValue;
  primarySpan?: JsonValue;
  expected?: JsonValue;
  actual?: JsonValue;
  help?: JsonValue;
  stack?: JsonValue;
}

/**
 * Frame/client targeting prefix shared by many methods. AC5.7 forbids a
 * catch-all `[key: string]: unknown` index signature — every field a handler
 * actually reads is declared explicitly below (on this base or on the
 * per-method param interface).
 */
export interface FrameTarget {
  frameId?: string;
  workspaceId?: string;
  workspace?: string; // legacy alias used by some callers (treated as workspaceId)
  clientId?: string;
}

// ── Editing methods ──────────────────────────────────────────────────────
export interface OpenParams extends FrameTarget { filepath: string; }
export interface EvalParams extends FrameTarget { code: string; }
export interface CommandParams extends FrameTarget {
  command: string;
  functionName?: string;
  variableName?: string;
  pattern?: string;
  bufferName?: string;
}
export interface QueryParams extends FrameTarget {
  query: string;
  category?: LogCategory;
  level?: LogLevel;
  last?: number;
  view?: LogView;
  functionName?: string;
}
export interface InsertParams extends FrameTarget { text: string; line?: number; column?: number; }
export interface KeypressParams extends FrameTarget { key: string; }
export interface RenderStateParams extends FrameTarget {}
export interface ClientEventParams extends FrameTarget {
  event: string;
  data?: JsonValue;
  terminalSize?: { width: number; height: number };
  clientType?: string;
  clientName?: string;
  pid?: number;
  message?: string;
}
export interface SaveFileParams extends FrameTarget { filename?: string; }
export interface CaptureParams extends FrameTarget {
  format?: "ansi" | "text" | "html";
  width?: number;
  height?: number;
  /** #411 piece 3 (`--tab-bar`): the explicit ask for the screen of the frame — the tab bar on
   *  row 0 as the terminal client draws it. That is what every capture renders (the frame's
   *  state, the bar by the client's own function under its rule of more than one tab), so the
   *  flag changes no row; it is carried so that the ask is on the wire. */
  tabBar?: boolean;
}

// ── Workspace methods (fields optional — handlers resolve id/name/target) ─
export interface WorkspaceNewParams extends FrameTarget { name?: string; projectRoot?: string; }
export interface WorkspaceSwitchParams extends FrameTarget { id?: string; name?: string; }
export interface WorkspaceSaveParams extends FrameTarget { id?: string; filename?: string; name?: string; }
export interface WorkspaceKillParams extends FrameTarget { id?: string; name?: string; confirm?: boolean; }
export interface WorkspaceRenameParams extends FrameTarget { id?: string; name?: string; oldName?: string; newName?: string; }
export interface WorkspaceLoadParams extends FrameTarget { filename?: string; name?: string; }
export interface WorkspaceMoveWindowParams extends FrameTarget { windowId?: string; targetId?: string; target?: string; sourceWorkspaceId?: string; }

/** Absent params (methods that take none) represented as `undefined`. */
export type NoParams = undefined;

// ── Exact result shapes (AC5.7) ──────────────────────────────────────────
// Every result is a named JSON-compatible interface — no `unknown` placeholder.

export interface OpenResult {
  buffer: string;
  line: number;
  column: number;
  opened: boolean;
}

/**
 * Eval result. Normally the JSON form of the T-Lisp value (`JsonValue`); on
 * the editor-quit signal the handler returns `{ quitSignal: true }` after
 * scheduling shutdown. Both shapes are JSON-compatible.
 */
export type EvalResult = JsonValue | { quitSignal: true };

/** Insert result is the JSON form of the `(buffer-insert …)` T-Lisp value. */
export type InsertResult = JsonValue;

/** Save-file acknowledgement. */
export interface SaveFileResult { success: true; saved: string; }

/** Capture result: ANSI/text lines OR an HTML document. */
export type CaptureResult =
  | { lines: string[]; width: number; height: number }
  | { html: string; width: number; height: number };

/** Ping acknowledgement. */
export interface PingResult { status: "running"; server: "tmax"; frames: number }

/** Shutdown acknowledgement (returned before the socket closes — AC5.6). */
/** #276: the identity RPC's answer — mode + pid (stop verification). */
export interface ServerIdentityResult {
  mode: "daemon" | "embedded";
  pid: number;
}

export interface ShutdownResult { ok: boolean; reason?: "embedded" }

/** Client-event acknowledgement. */
export interface ClientEventResult { ok: true }

/**
 * Window metadata only — the per-window buffer text is NOT on the wire
 * (issue #46). `Window.buffer` is dropped here; clients that need to render a
 * split window re-fetch its viewport separately. Carrying every window's full
 * text per keystroke was the O(file) bottleneck this protocol bump fixed.
 */
export type SerializedWindow = Omit<Window, "buffer">;

/** Tab metadata only — see {@link SerializedWindow}. */
export type SerializedTab = Omit<Tab, "buffer">;

/**
 * Exact renderer-facing editor state emitted by `editorStateToJson`.
 *
 * Issue #46 — viewport-only wire form. The full buffer text is NEVER
 * serialized. Instead the wire carries:
 *  - `visibleLines`: the rows currently in the viewport (`viewportTop ..
 *    viewportTop + renderHeight`), so a 2 MB file costs ~22 short strings per
 *    keystroke instead of ~2.5 MB.
 *  - `totalLines`: line count of the backing buffer (gutter width / scroll
 *    indicator) — one number, not the whole file.
 *  - `bufferRevision`: monotonic counter the client compares to its last value
 *    to detect change in O(1) (was: `JSON.stringify(current) !==
 *    JSON.stringify(lastState)`, which is O(file)).
 */
export interface SerializedEditorState {
  cursorPosition: Position;
  mode: EditorState["mode"];
  statusMessage: string;
  viewportTop: number;
  viewportLeft?: number;
  /** #231: transient goggles flash spans (TTL-cleared client-side rendering). */
  flashSpans?: EditorState["flashSpans"];
  /** SPEC-423: the spans of the ranges of the buffer marked with a face, by the number of their
   * line (the keys are strings on the wire, as every key of a JSON object is). */
  faceSpans?: EditorState["faceSpans"];
  /** SPEC-421: the selection of the visual mode (absent outside that mode). */
  visualSelection?: EditorState["visualSelection"];
  /** SPEC-422: the matches of the search, on the rows the wire carries only (absent when there is none). */
  searchMatches?: EditorState["searchMatches"];
  /** SPEC-423, piece 2: the ranges of lines of the buffer declared in a language. */
  bufferLanguages?: EditorState["bufferLanguages"];
  /** SPEC-423, piece 2: the tokens of the declared lines, made on the daemon (a client has the rows of its window only). */
  languageSpans?: EditorState["languageSpans"];
  config: EditorConfig;
  commandLine: string;
  mxCommand: string;
  currentFilename?: string;
  /** #253 wire: the named buffer the modeline should show (*Fikra*, *Help*). */
  currentBufferName?: string | null;
  /** RFC-029 §8.8 wire: the dim inline completion at the cursor. */
  ghostText?: string;
  ghostAnchor?: { line: number; column: number };
  currentMajorMode: string;
  activeMinorModes: string[];
  activeMinorModeLighters: string[];
  /** #334 audit wire: per-window wrap derivation (windowId → its buffer's
   *  visual-line/auto-fill state) so the client's split panes each wrap by
   *  the buffer they display. */
  windowWrap?: Record<string, boolean> | null;
  minibufferState?: JsonValue;
  minibufferView?: MinibufferRenderView;
  cursorFocus: "buffer" | "command";
  /** Viewport rows for the current buffer (issue #46). `""` for out-of-range. */
  visibleLines: string[];
  /** Total line count of the current buffer (gutter / scroll indicator). */
  totalLines: number;
  /** Monotonic per-response revision — clients diff this, not the text. */
  bufferRevision: number;
  /** #318: the transient (display-layer) revision — the client's second
   *  comparison (render on EITHER counter change). */
  transientRevision?: number;
  /** #318: the VIEWED thread's transient spinner segment. */
  transientSegment?: string;
  /** #201 (BUG-84): shell-mode PTY screen rows + cursor (terminal mode only). */
  terminalLines?: string[];
  terminalCursor?: { row: number; col: number };
  windows: SerializedWindow[];
  currentWindowIndex: number;
  tabs: SerializedTab[];
  currentTabIndex: number;
  whichKeyActive: boolean;
  whichKeyPrefix: string;
  whichKeyBindings: WhichKeyBinding[];
  whichKeyPopup: NonNullable<EditorState["whichKeyPopup"]> | null;
}

export interface BufferDetails {
  name: string;
  content: string;
  filename?: string;
  majorMode: string;
  modified: boolean;
  characters: number;
  lines: number;
  current: boolean;
  special: boolean;
  recency: number;
}

export interface FunctionDocumentation {
  name: string;
  signature: string;
  documentation: string;
  file: string;
  line: number;
  examples: string[];
  relatedFunctions: string[];
}

export interface VariableDocumentation {
  name: string;
  value: JsonValue;
  type: string;
  documentation: string;
  file: string;
  line: number;
  customizable: boolean;
  defaultValue: JsonValue;
}

export interface AproposCommandResult {
  matches: Array<{ name: string; binding: string; documentation: string }>;
}

export interface FunctionUsagesResult {
  function: string;
  usages: Array<{ file: string; line: number; column: number }>;
}

export interface KillBufferResult {
  success: boolean;
  killed?: string;
  error?: string;
}

export type CommandResult =
  | string[]
  | KillBufferResult
  | SaveFileResult
  | StatusResult
  | FunctionDocumentation
  | VariableDocumentation
  | AproposCommandResult
  | FunctionUsagesResult;

/** Dynamic symbol/key names are the only open part of query results. */
export type NamedJsonValues = Record<string, JsonValue>;

export interface FullStateQueryResult {
  buffers: BufferDetails[];
  currentBuffer: string | null;
  mode: EditorState["mode"];
  variables: NamedJsonValues;
  keybindings: Record<string, string>;
  cursorPosition: Position;
  viewportTop: number;
  config: EditorConfig;
}

export type QueryResult =
  | BufferDetails[]
  | NamedJsonValues
  | Record<string, string>
  | FullStateQueryResult
  | string[]
  | { messages: Array<LogEntry | MessageEntry> }
  | { entries: LogEntry[] }
  | FunctionDocumentation;

/** Keypress result is the serialized editor state, optionally carrying quit. */
export type KeypressResult = SerializedEditorState & { quitSignal?: true };

/** Render-state result is the serialized frame/editor render view model. */
export type RenderStateResult = SerializedEditorState;

export interface FrameStatusResult {
  id: string;
  clientId?: string;
  clientType: string;
  ready: boolean;
  mode: EditorState["mode"];
  currentFilename: string | null;
  bufferName: string | null;
  workspaceId: string;
  cursorPosition: Position;
  statusMessage: string;
  currentMajorMode: string;
  activeMinorModes: string[];
  activeMinorModeLighters: string[];
  firstRenderAt: string | null;
  lastRenderAt: string | null;
  renderCount: number;
  rawModeReady: boolean;
  terminalSize: TerminalSize | null;
  lastSyncDirection: "frame-to-editor" | "editor-to-frame" | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface ClientStatusResult {
  id: string;
  clientType: string;
  clientName: string | null;
  connectedAt: string;
  lastRequestAt: string | null;
  requestCount: number;
  lastError: string | null;
  frameId: string | null;
  metadata: Record<string, JsonValue>;
}

export interface ObservabilityErrorResult {
  timestamp: string;
  source: string;
  message: string;
  clientId?: string;
  frameId?: string;
  requestId?: string | number | null;
  diagnostic?: DiagnosticResult;
}

export interface StatusResult {
  daemonReady: boolean;
  status: "running" | "starting";
  server: "tmax";
  /** Daemon wire-protocol version (RFC-025 #1 / SPEC-070). Clients/`--status`
   *  consumers read this to detect a daemon/client version skew. */
  protocolVersion: number;
  uptimeMs: number;
  startedAt: string;
  socketPath: string;
  clientCount: number;
  frameCount: number;
  activeFrameId: string | null;
  activeWorkspaceId: string;
  workspaceCount: number;
  editor: {
    mode: EditorState["mode"];
    currentFilename: string | null;
    bufferName: string | null;
    cursorPosition: Position;
    statusMessage: string;
    currentMajorMode: string;
    activeMinorModes: string[];
    activeMinorModeLighters: string[];
  };
  clients: ClientStatusResult[];
  frames: FrameStatusResult[];
  recentErrors: ObservabilityErrorResult[];
}

export type ClientsResult = ClientStatusResult[];
export type FramesResult = FrameStatusResult[];

/** Workspace-list result row. */
export interface WorkspaceListRow {
  name: string;
  id: string;
  active: boolean;
  loaded: boolean;
  lastAccessed: string;
  projectRoot: string | null;
  windowCount: number;
}
export type WorkspaceListResult = WorkspaceListRow[];

export interface WorkspaceNewResult { success: true; name: string; id: string; }
export interface WorkspaceSwitchResult { success: true; activeWorkspaceId: string; }
export interface WorkspaceSaveResult { success: true; name: string; }
export interface WorkspaceKillResult {
  success: boolean;
  name?: string;
  confirmationRequired?: boolean;
  dirtyBuffers?: string[];
  message?: string;
}
export interface WorkspaceRenameResult { success: true; oldName: string; newName: string; }
export interface WorkspaceLoadResult { success: true; name: string; id: string; }
export interface WorkspaceMoveWindowResult {
  success: boolean;
  source?: string;
  target?: string;
  moved?: string;
  noop?: boolean;
}

/**
 * The exhaustive map of daemon RPC methods → { params, result }. Adding a
 * method here is the single place a new route is declared (AC5.1). Every
 * result is an exact JSON-compatible type — no `unknown`, no catch-all.
 */

/** #210 (RFC-027 §D5 L2 Phase 0): generic deferred confirmation. */
export interface ConfirmationMediateParams {
  source: string;
  /** One-time token from (confirmation-token-mint "source" "scope"). */
  token: string;
  kind: string;
  detail: string;
  /** Auto-reject after this many ms. */
  timeoutMs?: number;
}

export interface ConfirmationMediateResult {
  decision: "allow" | "reject" | "always";
  /** The token's scope on a settled prompt; a rejection REASON on invalid
   *  tokens (unknown/stale/cross-source) — rejected before any prompt. */
  scope: string;
}

export interface RpcMethodMap {
  open: { params: OpenParams; result: OpenResult };
  eval: { params: EvalParams; result: EvalResult };
  command: { params: CommandParams; result: CommandResult };
  query: { params: QueryParams; result: QueryResult };
  insert: { params: InsertParams; result: InsertResult };
  keypress: { params: KeypressParams; result: KeypressResult };
  "render-state": { params: RenderStateParams; result: RenderStateResult };
  "client-event": { params: ClientEventParams; result: ClientEventResult };
  "save-file": { params: SaveFileParams; result: SaveFileResult };
  capture: { params: CaptureParams; result: CaptureResult };
  ping: { params: NoParams; result: PingResult };
  'server-identity': { params: NoParams; result: ServerIdentityResult };
  status: { params: NoParams; result: StatusResult };
  clients: { params: NoParams; result: ClientsResult };
  frames: { params: NoParams; result: FramesResult };
  shutdown: { params: NoParams; result: ShutdownResult };
  "workspace-list": { params: NoParams; result: WorkspaceListResult };
  "workspace-new": { params: WorkspaceNewParams; result: WorkspaceNewResult };
  "workspace-switch": { params: WorkspaceSwitchParams; result: WorkspaceSwitchResult };
  "workspace-save": { params: WorkspaceSaveParams; result: WorkspaceSaveResult };
  "workspace-kill": { params: WorkspaceKillParams; result: WorkspaceKillResult };
  "workspace-rename": { params: WorkspaceRenameParams; result: WorkspaceRenameResult };
  "workspace-load": { params: WorkspaceLoadParams; result: WorkspaceLoadResult };
  "workspace-move-window": { params: WorkspaceMoveWindowParams; result: WorkspaceMoveWindowResult };
  "confirmation/mediate": { params: ConfirmationMediateParams; result: ConfirmationMediateResult };
}

/** Every recognized method name (the authoritative route inventory). */
export type RpcMethodName = keyof RpcMethodMap;
