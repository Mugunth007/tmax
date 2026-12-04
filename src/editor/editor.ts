/**
 * @file editor.ts
 * @description Core editor implementation with T-Lisp extensibility for React UI
 * This class manages the editor state and logic but delegates rendering to React components
 */

import * as fs from "fs";
import { normalize } from "node:path";
import { TLispInterpreterImpl } from "../tlisp/interpreter.ts";
import { FileSystemImpl } from "../core/filesystem.ts";
import { faceSpansOf } from "../syntax/faces.ts";
import { createEditorAPI } from "./tlisp-api.ts";
import type { EditorAPIContext } from "./runtime/editor-api-context.ts";
import type { TerminalManager } from "../core/terminal-manager.ts"; // #201: terminal-mode state injection
import { createEditorRuntimeCaches } from "./runtime/caches.ts";
import type { EditorRuntimeCaches } from "./runtime/caches.ts";
import type { EditorState, Window, HighlightSpan, MinibufferRenderView, JsonValue } from "../core/contracts/editor.ts";
import type { TextBuffer } from "../core/contracts/buffer.ts";
import { loneHalfCount, withoutLoneHalves } from "../core/character-units.ts";
import type { WorkspaceState, BufferMetadata } from "../core/contracts/workspace.ts";
import { createString, createList, createNil, createNumber, createBoolean, createHashmap, createPromise } from "../tlisp/values.ts";
import type { TerminalIO } from "../core/contracts/terminal.ts";
import type { FileSystem } from "../core/contracts/filesystem.ts";
import type { TLispEnvironment, TLispValue, TLispFunctionImpl } from "../tlisp/types.ts";
import type { TLispFunction } from "../tlisp/types.ts";
import { Either } from "../utils/task-either.ts";

/**
 * Fallback visible-line count used by {@link Editor.recomputeHighlights} when
 * computing daemon-side syntax spans. The daemon does not track the client's
 * terminal height (the TUI client computes its own spans), so this default is
 * used to bound the re-tokenization window.
 */
const HIGHLIGHT_RECOMPUTE_VIEWPORT_LINES = 50;

/**
 * #249 (SPEC-249): TS-defined editor primitives that are M-x commands.
 * T-Lisp defuns declare command-hood with `(interactive)`; these builtins
 * cannot carry a declaration form, so command-hood for them is decided by
 * this set (consulted wherever `fn.interactive` is). A set — not mutating
 * the registered values — because registration order varies (tab-ops lands
 * ~1,600 lines after the main API loop). Includes three names where a TS
 * builtin SHADOWS a `(interactive)`-declaring defun (apropos-documentation,
 * split-window-below/right): the table collects the visible global — the
 * builtin — so the defun's marker never reaches the entry.
 * Key dispatch is unaffected — this list only decides M-x membership.
 */
const TS_COMMAND_NAMES: ReadonlySet<string> = new Set([
  "apropos-documentation",
  "editor-quit",
  "line-first-non-blank",
  "line-last-column",
  "redo",
  "search-next",
  "search-previous",
  "split-window-below",
  "split-window-right",
  "tab-next",
  "tab-prev",
  "undo",
  "word-under-cursor-next",
  "word-under-cursor-previous",
  "yank-pop",
]);
import { renderDiagnostic } from "../tlisp/diagnostic-renderer.ts";
import { currentScope, runInScope, type EvaluationScope } from "../tlisp/evaluation-scope.ts";
import { ErrorReporter } from "./error-report.ts";
import type { EvalError } from "../error/types.ts";
import type { TLispDiagnostic } from "../tlisp/diagnostics.ts";
import { TextBufferImpl } from "../core/buffer.ts";
import { getVisibleViewportTop } from "../core/viewport.ts";
import { pruneTree, computeLayout } from "../core/window-layout.ts";
import { MessageLog, type LogLevel } from "./message-log.ts";
import { Log, ViewBoundLog } from "./log-store.ts";
import { LoggingRuntime } from "./runtime/logging-runtime.ts";
import { PluginRuntime, type PluginLoadResult } from "./runtime/plugin-runtime.ts";
import { BindingRuntime } from "./runtime/binding-runtime.ts";
import { WorkspaceRuntime } from "./runtime/workspace-runtime.ts";
import { CommandRuntime, type CommandOutcome } from "./runtime/command-runtime.ts";
import type { LogEntry, LogCategory } from "./log-entry.ts";
import { handleNormalMode } from "./handlers/normal-handler.ts";
import { handleInsertMode } from "./handlers/insert-handler.ts";
import { handleVisualMode } from "./handlers/visual-handler.ts";
import { handleTerminalMode } from "./handlers/terminal-handler.ts";
import { handleCommandMode } from "./handlers/command-handler.ts";
import { handleMxMode } from "./handlers/mx-handler.ts";
import { handleReplaceMode } from "./handlers/replace-handler.ts";
import { LSPClient } from "../lsp/client.ts";
import { createWindowOps } from "./api/window-ops.ts";
import { createTabOps } from "./api/tab-ops.ts";
import { createDescribeOps } from "./api/describe-ops.ts";
import { formatManPage } from "./man/manpage.ts";
import { log } from "../utils/logger.ts";
import { KeymapSync } from "./keymap-sync.ts";
import { createKeymapOps } from "./api/keymap-ops.ts";
import { createEditorSession, createEditorSessionState } from "./functional/domain-state.ts";
import type { EditorSession } from "./functional/domain-state.ts";
import {
  type BufferModeState,
  type MinorModeConfig,
  type AutoModeRule,
  getOrCreateModeState,
  applyGlobalMinorModes,
  normalizeExtension,
} from "./mode-state.ts";
import { wrapModesActive } from "../frontend/render/buffer-lines.ts";
import { cloneJsonValue, deserializeTlispValue, serializeTlispValue } from "../tlisp/serialization.ts";
import { createModuleLoader } from "../tlisp/module-loader.ts";
import type { ModuleExportRecord } from "../tlisp/module-registry.ts";
import { createWhichKeyState, DEFAULT_WHICH_KEY_TIMEOUT, type WhichKeyHandle } from "./utils/which-key-state.ts";
import type { EditorModel, Msg, Cmd, EditorRuntime } from "./functional/index.ts";
import { initialModel, modelToEditorState, editorStateToModelPatch, update, cursorOnCharacterBoundary } from "./functional/index.ts";
import type { AppError } from "../error/types.ts";
import { createValidationError } from "../error/types.ts";

/**
 * #244 (SPEC-244): bundled-asset roots, layout-aware. In the source tree the
 * core/doc files sit at the dev-relative paths; in a `bun build --compile`
 * binary the modules are bundled at the virtual root (import.meta.dir ===
 * "/$bunfs/root") and `--asset` embeds each path under its basename —
 * `--asset ./src/tlisp/core` lands the core tree at "/$bunfs/root/core", and
 * the two corpus texinfo files are embedded flat next to the bundle (a
 * directory embed of ./docs/tmax would collide with the entry point, whose
 * virtual name is the outfile basename). Probe the dev layout first so
 * behavior in the repo is byte-identical.
 */
export const TLISP_CORE_DIR = fs.existsSync(`${import.meta.dir}/../tlisp/core`)
  ? normalize(`${import.meta.dir}/../tlisp/core`)
  : `${import.meta.dir}/core`;
export const DOCS_TMAX_DIR = resolveDocsTmaxDir(import.meta.dir);

/**
 * #332: the docs corpus directory. The COMPILED binary short-circuits
 * its /$bunfs virtual root (the --asset files embed at the basename
 * level — ADR-0271) BEFORE any normalize()d walk, which would
 * collapse `../../..` to a HOST path; the dev checkout walks
 * `../../docs/tmax`. Exposed as a function for unit tests.
 */
export function resolveDocsTmaxDir(fromDir: string): string {
  // The compiled-binary layout FIRST and exclusively: $bunfs never
  // normalizes '..' (ADR-0271) and a normalize()d ../../ walk would
  // collapse to a HOST path (/$bunfs/root/../.. → /docs/tmax — the
  // gate's host-FS escape). The embedded assets sit at the root.
  if (fromDir.startsWith("/$bunfs")) return fromDir;
  const devPath = normalize(`${fromDir}/../../docs/tmax`);
  if (fs.existsSync(`${devPath}/tmax.texinfo`)) return devPath;
  return fromDir;
}

/**
 * Key mapping for editor commands
 */
// CHORE-44 Change 6: KeyMapping + resolveMapping moved to key-resolution.ts (AC6.1).
export type { KeyMapping } from "./key-resolution.ts";
export { resolveMapping } from "./key-resolution.ts";
import type { KeyMapping } from "./key-resolution.ts";
import { indentRulesByBuffer } from "./api/indent-ops.ts";

/**
 * The owner of the commands of an editor that has no frames of clients
 * (RFC-043, Phase 1): the single-process editor, or a command that was
 * started without a scope.
 */
const SINGLE_OWNER = "editor";

/**
 * Core editor implementation
 */
/**
 * SPEC-421: the selection of the visual mode as a frame carries it — a copy, or nothing when the
 * editor holds none. The state never hands out the selection the editor keeps: a reader could move it.
 */
function selectionForFrame(
  selection: { mode: "char" | "line" | "block"; start: { line: number; column: number }; end: { line: number; column: number } } | null,
): EditorState["visualSelection"] {
  return selection ? { mode: selection.mode, start: { ...selection.start }, end: { ...selection.end } } : undefined;
}

export class Editor {
  private model: EditorModel;
  // #201 (BUG-84): the EditorAPIContext this editor created — getEditorState
  // reaches the per-editor TerminalManager the shell-ops factory caches on it.
  private apiContext: EditorAPIContext | undefined;

  /** #201: the shell-mode TerminalManager, if the shell API was ever loaded. */
  private shellTerminals(): TerminalManager | undefined {
    return this.apiContext?.terminalManager;
  }

  /** #201: memo of the active shell-mode terminal id — getEditorState runs
   * every 100ms in terminal mode and the interpreter round-trip would
   * dominate the tick (verify-gate #201). Validated against the live lookup
   * when the mode ENTERS terminal; cleared on shell-exit (mode leaves). */
  private cachedTerminalId: string | undefined;

  /** #201: the active shell-mode terminal id (shell.tlisp's exported getter —
   *  boundp is not a builtin, so the defvar can't be read inline from TS). */
  private activeTerminalId(): string | undefined {
    if (this.model.mode !== "terminal") {
      this.cachedTerminalId = undefined;
      return undefined;
    }
    if (this.cachedTerminalId && this.shellTerminals()?.get(this.cachedTerminalId)) {
      return this.cachedTerminalId;
    }
    const r = this.interpreter.execute("(shell-active-terminal-id)") as unknown as
      { _tag?: string; right?: { type?: string; value?: unknown } };
    const id = r?._tag === "Right" && r.right?.type === "string" ? (r.right.value as string) : undefined;
    this.cachedTerminalId = id;
    return id;
  }
  // CHORE-44 Change 1: per-editor session accessors (kill ring, registers,
  // visual, macros, …) bound over `this.model.session`. Set in the constructor
  // immediately after `this.model` is assigned so concurrent editors are
  // independent and `EditorModel` is the single state container.
  private session!: EditorSession;
  // CHORE-44 Change 1: per-editor AST/parse caches (not shared, not serialized).
  private caches: EditorRuntimeCaches = createEditorRuntimeCaches();
  private buffers: Map<string, TextBufferImpl> = new Map();
  private interpreter: TLispInterpreterImpl;
  /** Reports an error that T-Lisp did not handle (RFC-043, Phase 1, item 9). */
  private readonly errorReporter = new ErrorReporter({
    getDebugState: () => this.interpreter.getDebugState(),
    callDebuggerHook: (report) => this.callDebuggerHook(report),
    logMessage: (message) => this.logMessage(message, 'error'),
  });

  /** #318 (verify-gate final): the TYPED reach the RPC wire stamp uses.
   *  The old `as unknown as { interpreter }` casts at the handler call
   *  sites defeated typecheck — an Editor refactor moving/renaming the
   *  field would have silently no-stamped the transient revision with
   *  zero compile-time signal. */
  get tlispInterpreter(): TLispInterpreterImpl {
    return this.interpreter;
  }
  private keyMappings: Map<string, KeyMapping[]>;
  private running: boolean = false;
  private coreBindingsLoaded: boolean = false;
  // Notified after handleKey mutates editor state (e.g. socket-driven
  // `tmaxclient --keys`), so attached frontends that don't see the local stdin
  // key can still re-render. See main.ts subscription.
  private stateChangeListeners: Array<() => void> = [];
  private terminal: TerminalIO;
  private filesystem: FileSystem;
  // CHORE-44 Change 3: logging (unified Log store + log path + message ring +
  // log→buffer rendering) is delegated to the LoggingRuntime collaborator.
  private logging: LoggingRuntime;
  // CHORE-44 Change 3: plugin parsing/loading + macro persistence delegated.
  private pluginRuntime: PluginRuntime = new PluginRuntime();
  // CHORE-44 Change 3: binding-file loading + core/fallback/init-file policy
  // delegated. Constructed in the constructor (needs `this` for the
  // core-bindings-loaded flag and the line-numbers post-load hook).
  private bindingRuntime!: BindingRuntime;
  // CHORE-44 Change 3: workspace serialization/reconciliation delegated.
  private workspaceRuntime: WorkspaceRuntime = new WorkspaceRuntime();
  // CHORE-44 Change 3: command queue / effect drain delegated. Constructed in
  // the constructor (needs `this.getRuntime` + `this.applyUpdate`).
  private commandRuntime!: CommandRuntime;
  spacePressed: boolean = false;  // Track space key for SPC ; sequence (US-1.10.1)
  // #298: the connected client's launch directory (set by the daemon on
  // connect-frame; undefined for embedded editors with no client). Transient
  // runtime input state, NOT deterministic model state — the spacePressed
  // pattern. Read by T-Lisp via the `client-launch-dir` primitive for
  // client-context root resolution (fikra threads).
  private clientLaunchDir: string | undefined;
  private lspClient: LSPClient;  // LSP client for language server integration (US-3.1.1)
  keymapSync: KeymapSync;  // Bridge layer for T-Lisp keymap integration (US-0.4.1)
  private currentInitFile: string = '';  // Path to current init file (SPEC-025)
  // Buffer-local mode state (SPEC-003)
  private bufferModeStates: Map<string, BufferModeState> = new Map();
  private minorModeRegistry: Map<string, MinorModeConfig> = new Map();
  private globalizedMinorModes: Set<string> = new Set();
  // CHORE-44 Change 1: auto-mode rules now live on `this.model.session.majorMode.autoModeRules`
  // (per-editor, killing the prior module-global leak). The getter below delegates.
  // loadPaths now lives on this.model (CHORE-39 Phase 4).
  // currentModuleName now lives on this.model (CHORE-39 Phase 4).
  private bufferMetadata: Map<string, { filename?: string; modified: boolean; recency: number }> = new Map();
  private bufferRecency: number = 0;
  // #263: window-ID sequence — monotonic per editor; applyWorkspace advances
  // it past restored IDs so a post-restore split cannot mint a duplicate
  // (the render path keys panes by ID).
  private windowIdSeq: number = 0;
  private whichKeyHandle: import("./utils/which-key-state.ts").WhichKeyHandle;
  private currentWorkspace?: WorkspaceState;

  /**
   * Create a new editor instance
   * @param terminal - Terminal interface (may be unused in React UI)
   * @param filesystem - File system interface
   * @param initFilePath - Optional path to custom init file (SPEC-025)
   */
  constructor(terminal: TerminalIO, filesystem: FileSystem, initFilePath?: string) {
    const editorLog = log.module('editor').fn('constructor');
    const initId = editorLog.startOperation('editor-construction');

    editorLog.info('Initializing editor instance', { correlationId: initId });

    this.terminal = terminal;
    this.filesystem = filesystem;

    // Store init file path for later use (SPEC-025)
    if (initFilePath) {
      this.currentInitFile = initFilePath;
    }

    this.model = {
      cursorPosition: { line: 0, column: 0 },
      mode: "normal",
      statusMessage: "Welcome to tmax",
      viewportTop: 0,
      viewportLeft: 0,
      config: {
        theme: 'default',
        tabSize: 4,
        autoSave: false,
        keyBindings: {},
        maxUndoLevels: 100,
        showLineNumbers: true,
        relativeLineNumbers: false,
        wordWrap: false
      },
      commandLine: "",
      mxCommand: "",
      currentFilename: undefined,
      buffers: this.buffers,
      cursorFocus: 'buffer',
      // Which-key popup state (US-1.10.3)
      whichKeyActive: false,
      whichKeyPrefix: "",
      whichKeyBindings: [],
      whichKeyTimeout: 1000,
      // LSP diagnostics state (US-3.1.2)
      lspDiagnostics: [],
      // Window management (US-3.2.1)
      windows: [],
      currentWindowIndex: 0,
      tabs: [],
      currentTabIndex: 0,
      minibufferState: undefined,
      minibufferView: undefined,
      countPrefix: 0,
      loadPaths: [TLISP_CORE_DIR],
      currentModuleName: undefined,
      // CHORE-44 Change 1: per-editor session state — construct first so the
      // session field is initialized before any API factory reads it. The model
      // is the single state container; the session layer is a thin accessor.
      session: createEditorSessionState(),
    };

    // CHORE-44 Change 1: bind the session accessors over the model-held state.
    // Must happen after `this.model` is assigned (above) and before
    // `initializeAPI()` (below) so the API factories close over the live
    // model-held session object.
    this.session = createEditorSession(this.model.session);

    this.whichKeyHandle = createWhichKeyState(this.model.whichKeyTimeout ?? DEFAULT_WHICH_KEY_TIMEOUT);

    editorLog.debug('Editor state initialized', {
      correlationId: initId,
      data: {
        mode: this.model.mode,
        theme: this.model.config.theme,
        tabSize: this.model.config.tabSize
      }
    });

    // Create interpreter
    editorLog.info('Creating T-Lisp interpreter', { correlationId: initId });
    this.interpreter = new TLispInterpreterImpl();
    editorLog.debug('T-Lisp interpreter created', { correlationId: initId });

    this.interpreter.setModuleLoader(createModuleLoader(this.interpreter, {
      coreRoot: TLISP_CORE_DIR,
    }));

    this.keyMappings = new Map();
    this.lspClient = new LSPClient(this.terminal, this.filesystem);

    // Create *Messages* buffer
    this.buffers.set('*Messages*', TextBufferImpl.create(''));
    this.bufferMetadata.set('*Messages*', { modified: false, recency: this.bufferRecency++ });

    // Create *daemon* buffer — daemon lifecycle event log (SPEC-047). Quiet by
    // default; observable via (switch-to-buffer "*daemon*").
    this.buffers.set('*daemon*', TextBufferImpl.create(''));
    this.bufferMetadata.set('*daemon*', { modified: false, recency: this.bufferRecency++ });

    // Create program-run observability buffers (SPEC-055). Each is a filtered
    // view over the unified Log store; populated lazily by logProgram().
    for (const name of ['*Shell Output*', '*Async Output*', '*Tests*']) {
      this.buffers.set(name, TextBufferImpl.create(''));
      this.bufferMetadata.set(name, { modified: false, recency: this.bufferRecency++ });
    }

    // Initialize KeymapSync for T-Lisp keymap integration (US-0.4.1)
    editorLog.info('Initializing KeymapSync', { correlationId: initId });
    this.keymapSync = new KeymapSync(this.interpreter);
    editorLog.debug('KeymapSync initialized', { correlationId: initId });

    // Initialize API
    editorLog.info('Initializing T-Lisp API', { correlationId: initId });
    this.initializeAPI();
    // CHORE-44 Change 1: register/undo state is per-editor (fresh per session),
    // so the former module-global resets at construction are no longer needed.

    // CHORE-44 Change 3: construct the logging collaborator (owns the unified
    // Log store, log path, and log→buffer rendering). Buffer side-effects come
    // back through these callbacks so buffer management stays with the Editor.
    this.logging = new LoggingRuntime({
      setBuffer: (name, text) => { this.buffers.set(name, TextBufferImpl.create(text)); },
      updateBufferMetadata: (name, meta) => { this.updateBufferMetadata(name, meta); },
    });

    // CHORE-44 Change 3: construct the command-runtime collaborator (owns the
    // Cmd queue, drain loop, ownership waiters). commitMsg = applyUpdate, so
    // each follow-up Msg / CmdFailed commits through the reducer and fires
    // notifyStateChange exactly once (AC3.5: notification-once preserved).
    this.commandRuntime = new CommandRuntime({
      getRuntime: () => this.getRuntime(),
      commitMsg: (m) => this.applyUpdate(m),
    });

    // CHORE-44 Change 3: construct the binding-runtime collaborator with the
    // core-bindings-loaded flag + post-load hook + status callback. The
    // binding file/dir paths (computed from import.meta.dir) are passed to
    // each load call so the path computation stays with the Editor.
    this.bindingRuntime = new BindingRuntime({
      filesystem: this.filesystem,
      evalCode: (code) => this.interpreter.execute(code),
      setCoreBindingsLoaded: (v) => { this.coreBindingsLoaded = v; },
      getCoreBindingsLoaded: () => this.coreBindingsLoaded,
      onCoreBindingsLoaded: () => { this.executeCommand("(editor/modes/line-numbers/global-line-numbers-mode t)"); },
      setStatusMessage: (message) => { this.applyUpdate({ type: "SetStatusMessage", message }); },
    });

    // SPEC-055: tail-load prior-session entries from the persisted JSONL log
    // so a fresh daemon shows prior context. A corrupt/missing log never
    // blocks startup (guard). Loaded BEFORE the welcome message so the welcome
    // line is the most-recent entry.
    try {
      this.logging.loadPrior();
    } catch { /* persistence is best-effort */ }

    this.logMessage('Welcome to tmax', 'info');

    this.loadFallbackBindings();

    // Note: Key bindings are loaded lazily on first key press via ensureCoreBindingsLoaded()
    editorLog.debug('Key bindings will be loaded on first key press', {
      correlationId: initId
    });

    editorLog.completeOperation('editor-construction', initId, {
      data: {
        mode: this.model.mode,
        apiInitialized: true
      }
    });
  }

  /**
   * Initialize the T-Lisp API functions
   */
  private initializeAPI(): void {
    // Create a tlisp-api compatible state object
    const editor = this;
    const tlispState: EditorAPIContext = {
      get terminal() { return editor.terminal; },
      get filesystem() { return editor.filesystem; },
      // CHORE-44 Change 2 (AC2.6): NO mutable deterministic bridge properties.
      // Every simple-field write goes through `applyUpdate(msg)`; the four
      // side-effectful methods below preserve editor-specific invariants the
      // reducer alone cannot cover (tab/window/metadata/cursor-window sync).
      applyUpdate: (msg: Msg) => { editor.applyUpdate(msg); },
      setCurrentBuffer: (v: TextBuffer | null) => {
        // #151: TextBuffer is immutable, so every mutation (insert/replace/…)
        // swaps model.currentBuffer to a NEW object. indentRulesByBuffer is keyed
        // by that object reference (set once at mode activation), so without
        // migration the rules are orphaned on the first edit — electric-indent on
        // Enter silently died (post-newline-hook ran insert-newline, which swapped
        // the buffer, BEFORE indent-apply-line). Migrate the rules old→new here so
        // any buffer swap preserves them. (Single chokepoint: every
        // setCurrentBuffer callback in tlisp-api routes through this one closure.)
        const oldBufForRules = editor.model.currentBuffer;
        if (v && oldBufForRules && v !== oldBufForRules) {
          const rules = indentRulesByBuffer.get(oldBufForRules as TextBuffer);
          if (rules) indentRulesByBuffer.set(v, rules);
        }
        const previousName = editor.findBufferName(editor.model.currentBuffer);
        const existingName = editor.findBufferName(v ?? undefined);
        const bufferName = existingName ?? previousName;
        if (v && bufferName) editor.buffers.set(bufferName, v as TextBufferImpl);
        // A buffer SWITCH swaps the file context: the modeline (and :w)
        // must follow the TARGET buffer's metadata — switching to a named
        // non-file buffer (e.g. *Fikra*) clears the stale filename instead
        // of showing the previously opened file (fikra modeline, codex
        // r25-r31). Content swaps (same buffer, immutable rebuild) keep it.
        if (v && bufferName && bufferName !== previousName) {
          // SPEC-420: another buffer is in the window now (observability-buffer and
          // buffer-switch come through here): its view starts at its first line and
          // its first column. A content swap keeps its scroll. The cursor is not
          // touched.
          editor.viewToOrigin();
          const targetFilename = editor.bufferMetadata.get(bufferName)?.filename;
          if ((targetFilename ?? undefined) !== (editor.model.currentFilename ?? undefined)) {
            editor.applyUpdate({ type: "SetCurrentFilename", filename: targetFilename });
          }
        }
        if (v && editor.model.tabs && editor.model.tabs.length > 0) {
          const currentTabIndex = editor.model.currentTabIndex ?? 0;
          const currentTab = editor.model.tabs[currentTabIndex];
          if (currentTab && currentTab.label === editor.model.currentFilename) {
            editor.applyUpdate({
              type: "SetTabs",
              tabs: editor.model.tabs.map((tab, index) =>
                index === currentTabIndex ? { ...tab, buffer: v, bufferName } : tab
              ),
            });
          }
        }
        // R4-3: update current window buffer and bufferName
        if (v && bufferName) {
          const windows = editor.model.windows;
          if (windows && windows.length > 0) {
            const currentWindow = windows[editor.model.currentWindowIndex ?? 0];
            if (currentWindow) {
              currentWindow.buffer = v as TextBufferImpl;
              currentWindow.bufferName = bufferName;
            }
          }
        }
        editor.applyUpdate({ type: "SetCurrentBuffer", buffer: v ?? undefined });
        if (bufferName) {
          editor.touchBuffer(bufferName);
          editor.applyUpdate({ type: "SetCurrentFilename", filename: editor.bufferMetadata.get(bufferName)?.filename });
        }
      },
      setCursorLine: (v: number) => {
        // Update both global and current window cursor position (US-3.2.1)
        // #381: the column the cursor keeps may fall inside a unit on the
        // new line — it lands on a character boundary.
        const snapped = cursorOnCharacterBoundary(editor.model, { ...editor.model.cursorPosition, line: v });
        editor.model.cursorPosition.line = snapped.line;
        editor.model.cursorPosition.column = snapped.column;
        const windows = editor.model.windows;
        if (windows && windows.length > 0) {
          const currentWindow = windows[editor.model.currentWindowIndex ?? 0];
          if (currentWindow) {
            currentWindow.cursorLine = v;
          }
        }
      },
      setCursorColumn: (v: number) => {
        // Update both global and current window cursor position (US-3.2.1)
        // #381: a column inside a character unit is that unit's start.
        const column = cursorOnCharacterBoundary(editor.model, { ...editor.model.cursorPosition, column: v }).column;
        editor.model.cursorPosition.column = column;
        const windows = editor.model.windows;
        if (windows && windows.length > 0) {
          const currentWindow = windows[editor.model.currentWindowIndex ?? 0];
          if (currentWindow) {
            currentWindow.cursorColumn = column;
          }
        }
      },
      setCurrentFilename: (v: string | undefined) => {
        // #334 audit r3: the mode-state key derives from the filename —
        // when the CURRENT buffer's key changes, its mode entry follows
        // (save-as from a special buffer keeps its enabled minors). The old
        // key comes from the buffer's METADATA (filename ?? name), never
        // the model's currentFilename — that field may still name a
        // previous buffer and must not donate its state.
        const name = editor.findBufferName(editor.model.currentBuffer);
        const previousKey = name !== undefined
          ? (editor.bufferMetadata.get(name)?.filename ?? name)
          : undefined;
        editor.applyUpdate({ type: "SetCurrentFilename", filename: v });
        if (name) editor.updateBufferMetadata(name, { filename: v });
        if (previousKey !== undefined) editor.migrateModeState(previousKey, v ?? name);
      },
      // spacePressed is transient leader-key input state, NOT deterministic
      // EditorModel state. Exposed as a runtime-service accessor pair so it
      // does not appear as a duplicated model bridge property (AC2.6).
      getSpacePressed: () => editor.spacePressed,
      setSpacePressed: (pressed: boolean) => { editor.spacePressed = pressed; },
      // #298: the connected client's launch dir — same transient-runtime-
      // state rationale as spacePressed (read via `client-launch-dir`).
      getClientLaunchDir: () => editor.getClientLaunchDir(),
      get operations() {
        return {
          saveFile: (filename?: string) => editor.saveFile(filename),
          openFile: (filename: string) => editor.openFile(filename),
        };
      },
      // Mode state callbacks for SPEC-003 buffer-local mode state
      // RFC-043, Phase 1: a callback keeps the owner of the code that started
      // it, and has the origin of a callback.
      reportCallbackError: (error) => editor.reportError(error, { origin: "callback", owner: currentScope()?.owner }),
      evalTlisp: (expr: string) => {
        try {
          return editor.interpreter.execute(expr);
        } catch (e) {
          return Either.left({
            message: e instanceof Error ? e.message : String(e),
            type: "EvalError",
            variant: "RuntimeError",
          });
        }
      },
      getCurrentMajorMode: () => editor.getCurrentMajorMode(),
      setCurrentMajorMode: (mode: string) => editor.setCurrentMajorMode(mode),
      getMinorModeRegistry: () => editor.getMinorModeRegistry(),
      getBufferModeStates: () => editor.getBufferModeStates(),
      getCurrentBufferKey: () => editor.getCurrentBufferKey(),
      getGlobalizedMinorModes: () => editor.getGlobalizedMinorModes(),
      getLoadPaths: () => editor.getLoadPaths(),
      getModuleRegistry: () => editor.interpreter.moduleRegistry,
      getCurrentModuleName: () => editor.getCurrentModuleName(),
      getBufferModified: () => editor.getCurrentBufferModified(),
      setBufferModified: (modified: boolean) => editor.setCurrentBufferModified(modified),
      killBuffer: (name: string) => editor.killBuffer(name),
      renameBuffer: (newName: string) => editor.renameBuffer(newName),
      buryBuffer: (name: string) => editor.buryBuffer(name),
      // SPEC-105 (#172): persist filename in bufferMetadata so the T-Lisp
      // save path's set-buffer-filename survives buffer-insert (BUG-58).
      associateBufferFilename: (fn: string) => editor.associateBufferFilename(fn),
      switchBufferSilent: (name: string) => editor.switchBufferSilent(name),
      getMessageLog: () => editor.logging.getMessageLog(),
      getUnifiedLog: () => editor.logging.getUnifiedLog(),
      logMessage: (msg: string, level?: string, command?: string, frameId?: string) => editor.logMessage(msg, (level as LogLevel) ?? 'info', command, frameId),
      setEchoOnly: (text: string) => editor.setEchoOnly(text),
      logProgram: (category: 'shell' | 'process' | 'test' | 'autosave', entry: any) => editor.logProgram(category, entry),
      access: {
        getModel: () => editor.model,
        applyModel: (m) => { editor.model = m; },
      },
      session: editor.session,
      caches: editor.caches,
    };

    // #201: getEditorState reads the per-editor TerminalManager that the
    // shell-ops factory lazily caches on this context object.
    this.apiContext = tlispState;
    const api = createEditorAPI(tlispState);

    for (const [name, fn] of api) {
      // fn already returns Either<AppError, TLispValue> (TLispFunctionImpl)
      this.interpreter.defineBuiltin(name, fn);
    }

    // Helper to define builtins that return raw TLispValues (wrapped in Either.right)
    const defineRaw = (name: string, fn: (args: TLispValue[]) => TLispValue) => {
      this.interpreter.defineBuiltin(name, (args) => {
        try {
          return Either.right(fn(args));
        } catch (e) {
          return Either.left({
            type: 'EvalError' as const,
            variant: 'RuntimeError' as const,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      });
    };

    // Add key mapping functions
    // Wall-clock ms (the sys-ops builtin is standalone-profile-only; trt
    // and the fikra thread list need it in the EDITOR too — it was
    // UndefinedSymbol in every editor context; 8.5 live catch).
    defineRaw("current-time", (args) => {
      if (args.length !== 0) throw new Error("current-time requires no arguments");
      return createNumber(Date.now());
    });

    defineRaw("key-bind", (args) => {
      if (args.length < 2 || args.length > 4) {
        throw new Error("key-bind requires 2-4 arguments: key, command, optional mode, optional major-mode");
      }

      const keyArg = args[0];
      const commandArg = args[1];
      const modeArg = args[2];
      const majorModeArg = args[3];

      if (!keyArg || keyArg.type !== "string") {
        throw new Error("key-bind requires a string key");
      }

      if (!commandArg || commandArg.type !== "string") {
        throw new Error("key-bind requires a string command");
      }

      const key = keyArg.value as string;
      const command = commandArg.value as string;
      let mode: "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal" | undefined;

      if (modeArg) {
        if (modeArg.type !== "string") {
          throw new Error("key-bind mode must be a string");
        }
        const modeStr = modeArg.value as string;
        if (!["normal", "insert", "visual", "command", "mx", "terminal"].includes(modeStr)) {
          throw new Error(`Invalid mode: ${modeStr}`);
        }
        mode = modeStr as "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal";
      }

      let majorMode: string | undefined;
      if (majorModeArg) {
        if (majorModeArg.type !== "string") {
          throw new Error("key-bind major-mode must be a string");
        }
        majorMode = majorModeArg.value as string;
      }

      const mapping: KeyMapping = { key, command, mode, majorMode };

      if (!this.keyMappings.has(key)) {
        this.keyMappings.set(key, []);
      }

      // Remove any existing mappings for the same key, mode, and majorMode to handle conflicts
      const existingMappings = this.keyMappings.get(key)!;
      const filteredMappings = existingMappings.filter(existing => !(existing.mode === mode && existing.majorMode === majorMode));

      // Add the new mapping
      filteredMappings.push(mapping);
      this.keyMappings.set(key, filteredMappings);

      // Store in T-Lisp keymap only for global (non-major-mode-scoped) bindings.
      // Major-mode bindings (e.g. markdown) use a separate dispatch path since
      // the T-Lisp keymap has no major-mode filtering — registering them would
      // pollute prefix tables for all buffers.
      if (!majorMode) {
        const modeKey = mode || "normal";
        try {
          this.interpreter.execute(`(keymap-set-key ${modeKey}-keymap "${this.escapeKeyForTLisp(key)}" "${this.escapeKeyForTLisp(command)}")`);
        } catch {}
      }

      return createString(key);
    });

    // Add key unbind function
    defineRaw("key-unbind", (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new Error("key-unbind requires 1 or 2 arguments: key, optional mode");
      }

      const keyArg = args[0];
      const modeArg = args[1];

      if (!keyArg || keyArg.type !== "string") {
        throw new Error("key-unbind requires a string key");
      }

      const key = keyArg.value as string;
      let mode: "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal" | undefined;

      if (modeArg) {
        if (modeArg.type !== "string") {
          throw new Error("key-unbind mode must be a string");
        }
        const modeStr = modeArg.value as string;
        if (!["normal", "insert", "visual", "command", "mx", "terminal"].includes(modeStr)) {
          throw new Error(`Invalid mode: ${modeStr}`);
        }
        mode = modeStr as "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal";
      }

      if (this.keyMappings.has(key)) {
        const existingMappings = this.keyMappings.get(key)!;

        if (mode) {
          // Remove only mappings for the specific mode
          const filteredMappings = existingMappings.filter(existing => existing.mode !== mode);
          if (filteredMappings.length === 0) {
            this.keyMappings.delete(key);
          } else {
            this.keyMappings.set(key, filteredMappings);
          }
        } else {
          // Remove all mappings for the key
          this.keyMappings.delete(key);
        }
      }

      return createString(key);
    });

    // Add function to list all active bindings
    defineRaw("key-bindings", (args) => {
      if (args.length !== 0) {
        throw new Error("key-bindings takes no arguments");
      }

      // Create a list of all key mappings
      const allBindings: TLispValue[] = [];
      for (const [key, mappings] of this.keyMappings) {
        for (const mapping of mappings) {
          // Create a list representing this binding: [key, command, mode?]
          const bindingInfo: TLispValue[] = [
            createString(mapping.key),
            createString(mapping.command)
          ];

          if (mapping.mode) {
            bindingInfo.push(createString(mapping.mode));
          }

          allBindings.push(createList(bindingInfo));
        }
      }

      return createList(allBindings);
    });

    // Add function to get specific binding info
    defineRaw("key-binding", (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new Error("key-binding requires 1 or 2 arguments: key, optional mode");
      }

      const keyArg = args[0];
      const modeArg = args[1];

      if (!keyArg || keyArg.type !== "string") {
        throw new Error("key-binding requires a string key");
      }

      const key = keyArg.value as string;
      let mode: "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal" | undefined;

      if (modeArg) {
        if (modeArg.type !== "string") {
          throw new Error("key-binding mode must be a string");
        }
        const modeStr = modeArg.value as string;
        if (!["normal", "insert", "visual", "command", "mx", "terminal"].includes(modeStr)) {
          throw new Error(`Invalid mode: ${modeStr}`);
        }
        mode = modeStr as "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal";
      }

      const mappings = this.keyMappings.get(key);
      if (!mappings || mappings.length === 0) {
        return createNil(); // No bindings found
      }

      // If mode is specified, find the specific mode binding
      if (mode) {
        const specificMapping = mappings.find(m => m.mode === mode);
        if (specificMapping) {
          return createList([
            createString(specificMapping.command),
            createString("source"), // Could be extended to show source file
            createString(mode)
          ]);
        }
        return createNil(); // No binding found for specific mode
      } else {
        // Return the first mapping (or the one without mode if available)
        const mapping = mappings[0]!; // Return first available mapping
        return createList([
          createString(mapping.command),
          createString("source"), // Could be extended to show source file
          createString(mapping.mode || "all")
        ]);
      }
    });

    // Add command execution function
    defineRaw("execute-command", (args) => {
      if (args.length !== 1) {
        throw new Error("execute-command requires exactly 1 argument: command");
      }

      const commandArg = args[0]!;
      if (!commandArg || commandArg.type !== "string") {
        throw new Error("execute-command requires a string command");
      }

      const command = commandArg.value as string;
      return this.executeCommand(command) as TLispValue;
    });

    // Add describe-key function (US-1.11.1)
    defineRaw("describe-key", (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new Error("describe-key requires 1 or 2 arguments: key, optional mode");
      }

      const keyArg = args[0]!;
      const modeArg = args[1];

      if (!keyArg || keyArg.type !== "string") {
        throw new Error("describe-key requires a string key");
      }

      const key = keyArg.value as string;
      let mode: "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal" | undefined;

      if (modeArg) {
        if (modeArg.type !== "string") {
          throw new Error("describe-key mode must be a string");
        }
        const modeStr = modeArg.value as string;
        if (!["normal", "insert", "visual", "command", "mx", "terminal"].includes(modeStr)) {
          throw new Error(`Invalid mode: ${modeStr}`);
        }
        mode = modeStr as "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal";
      } else {
        // Use current mode if not specified
        mode = this.getMode() as "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal";
      }

      const mappings = this.keyMappings.get(key);
      if (!mappings || mappings.length === 0) {
        return createNil(); // Key is unbound
      }

      // Find the specific mode binding
      let mapping = mappings.find(m => m.mode === mode);
      if (!mapping && mode) {
        // Try to find a binding without a mode (global binding)
        mapping = mappings.find(m => !m.mode);
      }
      if (!mapping) {
        mapping = mappings[0]!; // Fall back to first binding
      }

      // Return structured information: [command, key, mode, documentation]
      return createList([
        createString(mapping.command),
        createString(key),
        createString(mapping.mode || mode || "all"),
        createString("No documentation available") // TODO: Implement function documentation lookup
      ]);
    });

    // Add describe-key-prompt function (US-1.11.1)
    // Interactive version that prompts user to press a key
    defineRaw("describe-key-prompt", (args) => {
      if (args.length !== 0) {
        throw new Error("describe-key-prompt requires no arguments");
      }

      // Set a flag to indicate we're waiting for a key to describe
      this.applyUpdate({ type: "SetDescribeKeyPending", pending: true });
      this.applyUpdate({ type: "SetStatusMessage", message: "Describe key: press a key" });

      return createString("waiting for key");
    });

    // Register keymap-ops API functions (US-0.4.1)
    const keymapOps = createKeymapOps(this.interpreter, this.keymapSync);
    for (const [name, fn] of keymapOps) {
      // Wrap fn that returns Either<string, TLispValue> to Either<AppError, TLispValue>
      this.interpreter.defineBuiltin(name, (args) => {
        const result = fn(args);
        if (Either.isLeft(result)) {
          return Either.left({ type: 'EvalError', variant: 'RuntimeError', message: result.left });
        }
        return result;
      });
    }

    // SPEC-110 (#177): renamed from "describe-function" to unshadow the T-Lisp
    // describe-function (describe.tlisp) which calls describe-to-help → *Help*.
    defineRaw("describe-function-info", (args) => {
      if (args.length !== 1) {
        throw new Error("describe-function requires exactly 1 argument: function-name");
      }

      const nameArg = args[0];
      if (!nameArg || nameArg.type !== "string") {
        throw new Error("describe-function requires a string function name");
      }

      const functionName = nameArg.value as string;

      const resolved = this.resolveCallable(functionName);
      const func = resolved?.value;
      const moduleOrigin = resolved?.moduleName;

      if (!func) {
        return createNil(); // Function not found
      }

      if (func.type !== "function") {
        return createNil(); // Not a function
      }

      const fn = func as TLispFunction;

      // Extract function information
      const name = fn.name || functionName;
      const docstring = fn.docstring || "No documentation available";
      const parameters = fn.parameters || [];

      // Build signature
      let signature: string;
      if (moduleOrigin) {
        signature = `${name} (${parameters.join(" ")}) — from module ${moduleOrigin}`;
      } else if (parameters.length > 0) {
        signature = `${name} (${parameters.join(" ")})`;
      } else {
        signature = `${name} ()`;
      }

      // Return structured information: [name, signature, docstring, file?]
      const result: TLispValue[] = [
        createString(name),
        createString(signature),
        createString(docstring)
      ];

      if (fn.source) {
        result.push(createString(fn.source));
      }

      return createList(result);
    });

    // Add describe-function-prompt function (US-1.11.2)
    // Interactive version that prompts user for function name
    defineRaw("describe-function-prompt", (args) => {
      if (args.length !== 0) {
        throw new Error("describe-function-prompt requires no arguments");
      }

      // Set a flag to indicate we're waiting for a function name to describe
      this.applyUpdate({ type: "SetDescribeFunctionPending", pending: true });
      this.applyUpdate({ type: "SetStatusMessage", message: "Describe function: " });

      return createString("waiting for function name");
    });

    // Add describe-function-complete function (US-1.11.2)
    // Returns list of function names matching a pattern
    defineRaw("describe-function-complete", (args) => {
      if (args.length !== 1) {
        throw new Error("describe-function-complete requires exactly 1 argument: pattern");
      }

      const patternArg = args[0];
      if (!patternArg || patternArg.type !== "string") {
        throw new Error("describe-function-complete requires a string pattern");
      }

      const pattern = (patternArg.value as string).toLowerCase();

      const matchingFunctions: TLispValue[] = [];
      const seen = new Set<string>();

      for (const [name, value] of this.collectVisibleGlobalBindings()) {
        if (value.type === "function" && name.toLowerCase().includes(pattern)) {
          seen.add(name);
          matchingFunctions.push(createString(name));
        }
      }

      const moduleExports = this.interpreter.moduleRegistry.allExports();
      for (const [name, entry] of moduleExports) {
        if (!seen.has(name) && entry.value.type === "function" && (
          name.toLowerCase().includes(pattern) ||
          entry.exportName.toLowerCase().includes(pattern)
        )) {
          matchingFunctions.push(createString(name));
        }
      }

      return createList(matchingFunctions);
    });

    // Add apropos-command function (US-1.11.3)
    // Search for commands by pattern, returning name, binding, and documentation
    defineRaw("apropos-command", (args) => {
      if (args.length !== 1) {
        throw new Error("apropos-command requires exactly 1 argument: pattern");
      }

      const patternArg = args[0];
      if (!patternArg || patternArg.type !== "string") {
        throw new Error("apropos-command requires a string pattern");
      }

      const pattern = (patternArg.value as string).toLowerCase();
      // ReDoS hygiene: cap pattern length (user-typed regex in a single-user
      // local editor; the matched strings — symbol names — are short, so
      // catastrophic backtracking is low-risk, but a giant pattern is pointless).
      if (pattern.length > 500) throw new Error("apropos pattern too long (max 500 chars)");

      // Find all matching commands
      const matchingCommands: TLispValue[] = [];
      const seen = new Set<string>();

      // Helper to check if pattern matches and build result
      const checkMatch = (name: string, value: TLispValue): void => {
        if (seen.has(name)) return;

        const lowerName = name.toLowerCase();
        let matches = false;
        try {
          const regex = new RegExp(pattern, "i");
          matches = regex.test(lowerName);
        } catch {
          matches = lowerName.includes(pattern);
        }

        if (matches) {
          seen.add(name);
          const isFunction = value.type === "function";

          // Key bindings only apply to functions (commands).
          const bindings: string[] = [];
          if (isFunction) {
            for (const [key, mappings] of this.keyMappings) {
              for (const mapping of mappings) {
                if (mapping.command === name) {
                  const modeStr = mapping.mode ? ` (${mapping.mode})` : "";
                  bindings.push(`${key}${modeStr}`);
                }
              }
            }
          }

          const docstring = isFunction
            ? (value as TLispFunction).docstring || "No documentation available"
            : "(variable)";

          const result: TLispValue[] = [
            createString(name),
            bindings.length > 0 ? createString(bindings.join(", ")) : createString(""),
            createString(docstring)
          ];

          matchingCommands.push(createList(result));
        }
      };

      for (const [name, value] of this.collectVisibleGlobalBindings()) {
        checkMatch(name, value);
      }

      const moduleExports = this.interpreter.moduleRegistry.allExports();
      for (const [name, entry] of moduleExports) {
        checkMatch(name, entry.value);
      }

      return createList(matchingCommands);
    });

    // Add apropos-command-prompt function (US-1.11.3)
    // Interactive version that prompts user for search pattern
    defineRaw("apropos-command-prompt", (args) => {
      if (args.length !== 0) {
        throw new Error("apropos-command-prompt requires no arguments");
      }

      // Set a flag to indicate we're waiting for a search pattern
      this.applyUpdate({ type: "SetAproposCommandPending", pending: true });
      this.applyUpdate({ type: "SetStatusMessage", message: "Apropos command: " });

      return createString("waiting for search pattern");
    });

    // SPEC-107 (#174): apropos-documentation — search the BODIES of docstrings
    // (not names) for a regex; the "I think there's a command that does X" tool.
    // Returns (name type docstring) for each function whose docstring matches.
    // Mirrors apropos-command's enumeration; variables lack docstrings in tmax
    // today, so only function docstrings are searched.
    defineRaw("apropos-documentation", (args) => {
      if (args.length !== 1) {
        throw new Error("apropos-documentation requires exactly 1 argument: pattern");
      }
      const patternArg = args[0];
      if (!patternArg || patternArg.type !== "string") {
        throw new Error("apropos-documentation requires a string pattern");
      }
      const pattern = (patternArg.value as string);
      // ReDoS hygiene: cap pattern length (same rationale as apropos-command).
      if (pattern.length > 500) throw new Error("apropos-documentation pattern too long (max 500 chars)");

      const matching: TLispValue[] = [];
      const seen = new Set<string>();

      const checkMatch = (name: string, value: TLispValue): void => {
        if (seen.has(name)) return;
        const type = value.type === "function" ? "function" : "variable";
        const doc = value.type === "function" ? ((value as TLispFunction).docstring || "") : "";
        if (!doc) return;
        let matches = false;
        try {
          matches = new RegExp(pattern, "i").test(doc);
        } catch {
          matches = doc.toLowerCase().includes(pattern.toLowerCase());
        }
        if (matches) {
          seen.add(name);
          matching.push(createList([createString(name), createString(type), createString(doc)]));
        }
      };

      for (const [name, value] of this.collectVisibleGlobalBindings()) {
        checkMatch(name, value);
      }
      const moduleExports = this.interpreter.moduleRegistry.allExports();
      for (const [name, entry] of moduleExports) {
        checkMatch(name, entry.value);
      }

      // SPEC-108 (#175): also search major-mode descriptions so mode docs feed
      // apropos-documentation.
      const modeRegistry = this.model.session.majorMode.registry;
      for (const [modeName, config] of modeRegistry) {
        if (seen.has(modeName)) continue;
        const modeDoc = config.description ?? "";
        if (!modeDoc) continue;
        let docMatches = false;
        try {
          docMatches = new RegExp(pattern, "i").test(modeDoc);
        } catch {
          docMatches = modeDoc.toLowerCase().includes(pattern.toLowerCase());
        }
        if (docMatches) {
          seen.add(modeName);
          matching.push(createList([createString(modeName), createString("major-mode"), createString(modeDoc)]));
        }
      }

      return createList(matching);
    });

    // SPEC-111 (#178): helpgrep-search — full-text search over the Texinfo
    // manual corpus. Returns ((file line text) ...) for each match.
    defineRaw("helpgrep-search", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("helpgrep-search requires 1 string argument: pattern");
      }
      const pattern = args[0]!.value as string;
      if (pattern.length > 500) throw new Error("helpgrep pattern too long (max 500 chars)");

      const docsDir = DOCS_TMAX_DIR;
      const corpus = [`${docsDir}/tmax.texinfo`, `${docsDir}/tlisp.texinfo`];
      let re: RegExp;
      try { re = new RegExp(pattern, "i"); }
      catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }

      const results: TLispValue[] = [];
      for (const file of corpus) {
        let content: string;
        try { content = fs.readFileSync(file, "utf-8"); } catch { continue; }
        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i]!)) {
            results.push(createList([
              createString(file.split("/").pop()!),
              { type: "number", value: i + 1 } as TLispValue,
              createString(lines[i]!.trim().substring(0, 120)),
            ]));
          }
        }
      }
      return createList(results);
    });

    // SPEC-111 (#178): helpgrep-docs-dir — resolve the docs corpus directory.
    defineRaw("helpgrep-docs-dir", () => {
      return createString(DOCS_TMAX_DIR);
    });

    // SPEC-110 (#177): symbol-at-point — extract the word at the cursor.
    defineRaw("symbol-at-point", (args) => {
      if (args.length !== 0) throw new Error("symbol-at-point requires no arguments");
      const buf = this.model.currentBuffer;
      const cursor = this.model.cursorPosition;
      if (!buf || !cursor) return createString("");
      const lineResult = buf.getLine(cursor.line);
      if (!lineResult || (lineResult as any)._tag !== "Right") return createString("");
      const line = (lineResult as any).right as string;
      const col = Math.min(cursor.column, line.length);
      let start = col;
      while (start > 0 && /[-a-zA-Z0-9]/.test(line[start - 1]!)) start--;
      let end = col;
      while (end < line.length && /[-a-zA-Z0-9]/.test(line[end]!)) end++;
      return createString(line.substring(start, end));
    });

    // SPEC-110 (#177): help-scan-references — scan buffer for [name] patterns.
    defineRaw("help-scan-references", (args) => {
      if (args.length !== 0) throw new Error("help-scan-references requires no arguments");
      const buf = this.model.currentBuffer;
      if (!buf) return createList([]);
      const lcResult = buf.getLineCount();
      if (!lcResult || (lcResult as any)._tag !== "Right") return createList([]);
      const lc = (lcResult as any).right as number;
      const refs: TLispValue[] = [];
      for (let i = 0; i < lc; i++) {
        const lineResult = buf.getLine(i);
        if (!lineResult || (lineResult as any)._tag !== "Right") continue;
        const line = (lineResult as any).right as string;
        const re = /\[([a-zA-Z][-a-zA-Z0-9]*)\]/g;
        let m;
        while ((m = re.exec(line)) !== null) {
          refs.push(createList([
            { type: "number", value: i } as TLispValue,
            createString(m[1]!),
          ]));
        }
      }
      return createList(refs);
    });

    // SPEC-110 (#177): S-TAB (Shift-TAB) normalization. Terminal sends \x1b[Z.
    // Register it as a recognized key so key-bind works for help-prev-ref.
    const origNormalizeKey = this.normalizeKey.bind(this);
    this.normalizeKey = (key: string): string => {
      if (key === "\x1b[Z" || key === "[Z") return "S-TAB";
      return origNormalizeKey(key);
    };

    // SPEC-110 (#177): help-linkify — scan TEXT for known callable names and
    // wrap them in [name] markers so help-scan-references detects them.
    defineRaw("help-linkify", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("help-linkify requires 1 string argument: text");
      }
      const text = args[0]!.value as string;
      const names = new Set<string>();
      for (const [n, value] of this.collectVisibleGlobalBindings()) {
        if (value.type === "function" && n.length >= 3 && n.includes("-")) names.add(n);
      }
      for (const [n, entry] of this.interpreter.moduleRegistry.allExports()) {
        if (entry.value.type === "function" && n.length >= 3 && n.includes("-")) names.add(n);
      }
      let result = text;
      for (const name of names) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`\\b${escaped}\\b(?!\\])`, "g");
        result = result.replace(re, `[${name}]`);
      }
      return createString(result);
    });

    // SPEC-112 (#179): info-parse — parse a .info file into a hashmap of nodes.
    // Each node: { name, next, prev, up, text }. Splits on \x1f; extracts
    // Node:/Next:/Prev:/Up: from the header line (requires BOTH File: AND Node:).
    defineRaw("info-parse", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("info-parse requires 1 string argument: file-path");
      }
      const filePath = args[0]!.value as string;
      let content: string;
      try { content = fs.readFileSync(filePath, "utf-8"); }
      catch (e) { return createHashmap([]); }
      const segments = content.split("\x1f");
      const entries: [string, TLispValue][] = [];
      for (let i = 1; i < segments.length; i++) {
        const seg = segments[i]!;
        const lines = seg.split("\n");
        const headerLine = lines.find((l) => l.includes("File:") && l.includes("Node:"));
        if (!headerLine) continue;
        const extract = (field: string): string => {
          const m = headerLine.match(new RegExp(field + ":\\s*([^,]+)"));
          return m ? m[1]!.trim() : "";
        };
        const name = extract("Node");
        const next = extract("Next");
        const prev = extract("Prev");
        const up = extract("Up");
        const headerIdx = lines.indexOf(headerLine);
        const text = lines.slice(headerIdx + 1).join("\n").replace(/^\n+/, "").trimEnd();
        entries.push([name, createHashmap([
          ["name", createString(name)],
          ["next", createString(next)],
          ["prev", createString(prev)],
          ["up", createString(up)],
          ["text", createString(text)],
        ])]);
      }
      return createHashmap(entries);
    });

    // SPEC-112 (#179): info-parse-links — extract menu items and *Note
    // cross-references from node text. Returns ((type display target) ...).
    defineRaw("info-parse-links", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("info-parse-links requires 1 string argument: text");
      }
      const text = args[0]!.value as string;
      const links: TLispValue[] = [];
      // Menu items: * Name::  or  * Name: Node.  or  * Name: (file)Node.
      // The target stays on the item's own line: with `\s*` here the "* Menu:"
      // heading swallowed the first item as its "target" (FIX ORDER 2, item 5).
      const menuRe = /^\*\s+([^:]+)(?:::|:[ \t]*([^\.\n]+))/gm;
      let m;
      while ((m = menuRe.exec(text)) !== null) {
        const displayName = m[1]!.replace(/::$/, "").replace(/:\s*.*/, "").trim();
        const target = m[2] ? m[2]!.trim() : displayName;
        links.push(createList([createString("menu"), createString(displayName), createString(target)]));
      }
      // *Note cross-refs: *Note name::  or  *Note name: node.
      const noteRe = /\*Note\s+([^:]+)(?:::|:\s*([^\.\n,]+))/g;
      while ((m = noteRe.exec(text)) !== null) {
        const displayName = m[1]!.replace(/::$/, "").replace(/:\s*.*/, "").trim();
        const target = m[2] ? m[2]!.trim() : displayName;
        links.push(createList([createString("note"), createString(displayName), createString(target)]));
      }
      return createList(links);
    });

    // Add count prefix API functions (US-1.3.1)
    defineRaw("count-get", (args) => {
      if (args.length !== 0) {
        throw new Error("count-get requires no arguments");
      }
      return { type: "number", value: this.getCount() };
    });

    defineRaw("count-set", (args) => {
      if (args.length !== 1) {
        throw new Error("count-set requires exactly 1 argument: count");
      }
      const countArg = args[0];
      if (!countArg || countArg.type !== "number") {
        throw new Error("count-set requires a number");
      }
      const count = countArg.value as number;
      if (count < 0) {
        throw new Error("count must be >= 0");
      }
      this.setCount(count);
      return createNil();
    });

    defineRaw("count-reset", (args) => {
      if (args.length !== 0) {
        throw new Error("count-reset requires no arguments");
      }
      this.resetCount();
      return createNil();
    });

    defineRaw("count-active", (args) => {
      if (args.length !== 0) {
        throw new Error("count-active requires no arguments");
      }
      return { type: "boolean", value: this.isCountActive() };
    });

    // Emacs-compatible prefix aliases that delegate to the count system
    defineRaw("set-prefix", (args) => {
      if (args.length !== 1) throw new Error("set-prefix requires exactly 1 argument: n");
      if (args[0]?.type !== "number") throw new Error("set-prefix requires a number");
      this.setCount(Number(args[0].value));
      return createNumber(Number(args[0].value));
    });

    defineRaw("prefix-numeric-value", (_args) => {
      const count = this.getCount();
      // Return nil when no prefix is active, otherwise the count value
      return count > 0 ? createNumber(count) : createNil();
    });

    // Add file operations
    defineRaw("file-save", (args) => {
      if (args.length !== 0) {
        throw new Error("file-save requires no arguments");
      }
      
      // Use async saveFile but return synchronously for T-Lisp
      this.saveFile().catch((error) => {
        const msg = `Save failed: ${error instanceof Error ? error.message : String(error)}`;
        this.applyUpdate({ type: "SetStatusMessage", message: msg });
        // SPEC-055: route save errors through the log so they don't vanish.
        this.logMessage(msg, 'error');
      });
      
      return createString("saving...");
    });

    // Add minibuffer API functions (US-1.10.1)
    defineRaw("minibuffer-active", (args) => {
      if (args.length !== 0) {
        throw new Error("minibuffer-active requires no arguments");
      }
      return { type: "boolean", value: this.model.mode === "mx" };
    });

    defineRaw("minibuffer-get", (args) => {
      if (args.length !== 0) {
        throw new Error("minibuffer-get requires no arguments");
      }
      return createString(this.model.mxCommand);
    });

    defineRaw("minibuffer-set", (args) => {
      if (args.length !== 1) {
        throw new Error("minibuffer-set requires exactly 1 argument: text");
      }
      const textArg = args[0];
      if (!textArg || textArg.type !== "string") {
        throw new Error("minibuffer-set requires a string");
      }
      this.applyUpdate({ type: "SetMxCommand", value: textArg.value as string });
      return createString(textArg.value as string);
    });

    defineRaw("minibuffer-clear", (args) => {
      if (args.length !== 0) {
        throw new Error("minibuffer-clear requires no arguments");
      }
      this.applyUpdate({ type: "ClearMxCommand" });
      return createNil();
    });

    // BUG-80 (#187): the serialized session is replaced wholesale by every
    // SetMinibufferState, so its object identity is a sound cache key — the
    // deep deserialize (all matched candidates) was ~1.7ms × ~4 calls per
    // minibuffer keystroke.
    let memoizedStateSrc: JsonValue | undefined;
    let memoizedStateVal: TLispValue = createNil();
    defineRaw("minibuffer-state-get", (args) => {
      if (args.length !== 0) throw new Error("minibuffer-state-get requires no arguments");
      const src = this.model.minibufferState;
      if (src !== memoizedStateSrc) {
        memoizedStateSrc = src;
        memoizedStateVal = deserializeTlispValue(src);
      }
      return memoizedStateVal;
    });

    defineRaw("minibuffer-state-set", (args) => {
      if (args.length !== 1) throw new Error("minibuffer-state-set requires one argument");
      this.applyUpdate({ type: "SetMinibufferState", state: serializeTlispValue(args[0]!) });
      return args[0]!;
    });

    defineRaw("minibuffer-state-clear", (args) => {
      if (args.length !== 0) throw new Error("minibuffer-state-clear requires no arguments");
      this.applyUpdate({ type: "SetMinibufferState", state: undefined });
      return createNil();
    });

    defineRaw("minibuffer-view-publish", (args) => {
      if (args.length !== 1) throw new Error("minibuffer-view-publish requires one view");
      this.applyUpdate({ type: "SetMinibufferView", view: this.minibufferViewFromTlisp(args[0]!) });
      return args[0]!;
    });

    defineRaw("minibuffer-view-clear", (args) => {
      if (args.length !== 0) throw new Error("minibuffer-view-clear requires no arguments");
      this.applyUpdate({ type: "SetMinibufferView", view: undefined });
      return createNil();
    });

    defineRaw("editor-cursor-focus", (args) => {
      if (args.length !== 0) throw new Error("editor-cursor-focus requires no arguments");
      return createString(this.model.cursorFocus ?? "buffer");
    });

    defineRaw("editor-set-cursor-focus", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("editor-set-cursor-focus requires a string");
      }
      const focus = args[0].value as string;
      if (focus !== "buffer" && focus !== "command") throw new Error("Invalid cursor focus");
      this.applyUpdate({ type: "SetCursorFocus", focus: focus });
      return createString(focus);
    });

    defineRaw("terminal-size", (args) => {
      if (args.length !== 0) throw new Error("terminal-size requires no arguments");
      const size = this.terminal.getSize();
      return createHashmap([
        ["width", createNumber(size.width)],
        ["height", createNumber(size.height)],
      ]);
    });

    defineRaw("buffer-list-details", (args) => {
      if (args.length !== 0) throw new Error("buffer-list-details requires no arguments");
      return createList(this.getBufferDetails().map(details => {
        return createHashmap([
          ["name", createString(details.name)],
          ["filename", details.filename ? createString(details.filename) : createNil()],
          ["major-mode", createString(details.majorMode)],
          ["modified", createBoolean(details.modified)],
          ["characters", createNumber(details.characters)],
          ["lines", createNumber(details.lines)],
          ["current", createBoolean(details.current)],
          ["special", createBoolean(details.special)],
          ["recency", createNumber(details.recency)],
        ]);
      }));
    });

    defineRaw("callable-command-details", (args) => {
      if (args.length > 1) throw new Error("callable-command-details accepts 0 or 1 arguments");
      // SPEC-115: when INTERACTIVE-ONLY is truthy, restrict the table to M-x
      // command candidates — a function is a command iff it declared
      // `(interactive)` (#249: the OR key-bound arm is GONE; being bound does
      // not make a function a command — Emacs parity). Genuine key-bound
      // commands were migrated to declare (interactive) (T-Lisp defuns) or
      // are marked in TS_COMMAND_NAMES (TS primitives, which cannot carry a
      // declaration form). This excludes stdlib helpers, internal key
      // plumbing, and TS primitives that are not user-callable. With no
      // argument the full table is returned (used by describe-function,
      // which must show all).
      const interactiveOnly = args.length === 1 && args[0]?.type === "boolean" && (args[0].value as boolean);
      const bindingsByCommand = new Map<string, string[]>();
      for (const [key, mappings] of this.keyMappings) {
        for (const mapping of mappings) {
          const match = mapping.command.match(/^\(([^\s()]+)\)$/);
          if (!match?.[1]) continue;
          bindingsByCommand.set(match[1], [...(bindingsByCommand.get(match[1]) ?? []), key]);
        }
      }
      // A callable is an M-x command candidate iff it declared interactive
      // (defun `(interactive)` form) or is one of the TS-declared commands.
      const isCommand = (name: string, fn: TLispFunction): boolean =>
        fn.interactive === true || TS_COMMAND_NAMES.has(name);

      const seen = new Set<string>();
      const all: TLispValue[] = [];
      const commandNames = new Set<string>();
      const pushEntry = (name: string, fn: TLispFunction, module?: string): void => {
        if (isCommand(name, fn)) commandNames.add(name);
        const entry: [string, TLispValue][] = [
          ["name", createString(name)],
          ["documentation", createString((fn.docstring ?? "").split("\n")[0] ?? "")],
          ["bindings", createList((bindingsByCommand.get(name) ?? []).map(key => createString(key)))],
          // #249: expose the declaration so the T-Lisp side can filter or
          // annotate without re-deriving identity.
          ["interactive", createBoolean(isCommand(name, fn))],
        ];
        if (module) entry.push(["module", createString(module)]);
        all.push(createHashmap(entry));
      };

      for (const [name, value] of this.collectVisibleGlobalBindings().entries()) {
        if (value.type === "function") {
          seen.add(name);
          pushEntry(name, value as TLispFunction);
        }
      }

      const moduleExports = this.interpreter.moduleRegistry.allExports();
      for (const [name, entry] of moduleExports) {
        if (!seen.has(name) && entry.value.type === "function") {
          pushEntry(name, entry.value as TLispFunction, entry.moduleName);
        }
      }

      // #254: alphabetical by name for every consumer (M-x candidates,
      // describe-function) — Emacs parity; registration order reads as random.
      const byName = (a: TLispValue, b: TLispValue): number => {
        const an = ((a.value as Map<string, TLispValue>).get("name")?.value as string) ?? "";
        const bn = ((b.value as Map<string, TLispValue>).get("name")?.value as string) ?? "";
        return an < bn ? -1 : an > bn ? 1 : 0;
      };
      all.sort(byName);

      if (!interactiveOnly) return createList(all);

      // Filter to command candidates; fall back to the full table if the filter
      // excluded everything (graceful migration — M-x is never empty).
      const commands = all.filter(entry => {
        const nameVal = (entry.value as Map<string, TLispValue>).get("name");
        return nameVal?.type === "string" && commandNames.has(nameVal.value as string);
      });
      return createList(commands.length > 0 ? commands : all);
    });

    defineRaw("module-registry-generation", (args) => {
      if (args.length !== 0) throw new Error("module-registry-generation requires no arguments");
      // BUG-78: cheap cache-invalidation token for the M-x candidate-build.
      // Bumps whenever a module is registered/loaded, so the candidate cache can
      // recompute only when the command set could have changed.
      return createNumber(this.interpreter.moduleRegistry.getGeneration());
    });

    defineRaw("help-source-location", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("help-source-location requires a name string");
      }
      // SPEC-113 (#180) helpful-style "Source" section: scan every loaded
      // module's source for the `(def\w* NAME` form (defun/defmacro/defvar/...)
      // and return file:line + an excerpt. Scanning all modules (not just the
      // exporting one) covers variables and non-exported helpers too. Returns
      // nil when no defining form is found.
      const name = args[0].value as string;
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("\\(def\\w*\\s+" + esc + "\\b");
      for (const mod of this.interpreter.moduleRegistry.listModules()) {
        if (mod.state !== "loaded" || !mod.sourcePath) continue;
        let src: string;
        try { src = fs.readFileSync(mod.sourcePath, "utf8"); } catch { continue; }
        const lines = src.split("\n");
        const idx = lines.findIndex(l => re.test(l));
        if (idx >= 0) {
          const excerpt = lines.slice(idx, Math.min(idx + 6, lines.length)).join("\n");
          return createHashmap([
            ["file", createString(mod.sourcePath)],
            ["line", createNumber(idx + 1)],
            ["excerpt", createString(excerpt)],
          ]);
        }
      }
      return createNil();
    });

    defineRaw("help-symbol-references", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("help-symbol-references requires a name string");
      }
      // SPEC-113 (#180) helpful-style "References" — a lightweight on-demand
      // xref: the modules whose source mentions NAME as a word. Text scan, not
      // AST (cheap, approximate), per the spec's "build on demand" guidance.
      const name = args[0].value as string;
      const re = new RegExp("\\b" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b");
      const refs: TLispValue[] = [];
      const seen = new Set<string>();
      for (const mod of this.interpreter.moduleRegistry.listModules()) {
        if (mod.state !== "loaded" || !mod.sourcePath) continue;
        let src: string;
        try { src = fs.readFileSync(mod.sourcePath, "utf8"); } catch { continue; }
        if (re.test(src) && !seen.has(mod.name)) {
          refs.push(createString(mod.name));
          seen.add(mod.name);
        }
      }
      return createList(refs);
    });

    defineRaw("man-format", (args) => {
      // SPEC-114 (#181) man-page viewer: render TOPIC [SECTION] via the
      // auto-selected backend (man binary if present, else the zero-dep woman
      // roff renderer). Returns a hashmap {text, section, title, seeAlso} or
      // nil if the page can't be found.
      if (args.length < 1 || args.length > 2 || args[0]?.type !== "string") {
        throw new Error("man-format requires a topic string and optional section");
      }
      const topic = args[0].value as string;
      const section = args[1]?.type === "string" ? args[1].value as string : undefined;
      const page = formatManPage(topic, section);
      if (!page) return createNil();
      return createHashmap([
        ["text", createString(page.text)],
        ["section", createString(page.section)],
        ["title", createString(page.title)],
        ["seeAlso", createList(page.seeAlso.map(s => createString(s)))],
      ]);
    });

    defineRaw("invoke-command", (args) => {
      if (args.length !== 1 || args[0]?.type !== "string") {
        throw new Error("invoke-command requires a command name string");
      }
      const name = args[0].value as string;
      if (!/^[A-Za-z0-9_+*/<>=!?$%&~.^:-]+$/.test(name)) {
        throw new Error("Invalid command name");
      }
      const result = this.executeCommand(`(${name})`);
      if (!result || typeof result !== "object" || !("_tag" in result)) {
        return createNil();
      }
      const eitherResult = result as Either<{ message: string }, TLispValue>;
      if (Either.isLeft(eitherResult)) throw new Error(eitherResult.left.message);
      return eitherResult.right;
    });

    defineRaw("editor-space-prefix-active-p", (args) => {
      if (args.length !== 0) throw new Error("editor-space-prefix-active-p requires no arguments");
      return createBoolean(this.spacePressed);
    });

    defineRaw("editor-reset-space-prefix", (args) => {
      if (args.length !== 0) throw new Error("editor-reset-space-prefix requires no arguments");
      this.spacePressed = false;
      return createNil();
    });

    // Which-key API functions (US-1.10.3)
    defineRaw("which-key-enable", (args) => {
      if (args.length !== 0) {
        throw new Error("which-key-enable requires no arguments");
      }
      const enableTimeout = this.model.whichKeyTimeout || 1000;
      this.applyUpdate({ type: "SetWhichKeyTimeout", timeout: enableTimeout });
      this.whichKeyHandle.reset(enableTimeout);
      return createNil();
    });

    defineRaw("which-key-disable", (args) => {
      if (args.length !== 0) {
        throw new Error("which-key-disable requires no arguments");
      }
      this.applyUpdate({ type: "SetWhichKeyTimeout", timeout: 0 });
      this.whichKeyHandle.deactivate();
      this.applyUpdate({ type: "SetWhichKeyActive", active: false });
      this.applyUpdate({ type: "SetWhichKeyPrefix", prefix: "" });
      this.applyUpdate({ type: "SetWhichKeyBindings", bindings: [] });
      return createNil();
    });

    defineRaw("which-key-timeout", (args) => {
      if (args.length !== 1) {
        throw new Error("which-key-timeout requires exactly 1 argument: milliseconds");
      }
      const timeoutArg = args[0];
      if (!timeoutArg || timeoutArg.type !== "number") {
        throw new Error("which-key-timeout requires a number");
      }
      const timeout = timeoutArg.value as number;
      if (timeout < 0) {
        throw new Error("which-key-timeout must be a positive number");
      }
      this.applyUpdate({ type: "SetWhichKeyTimeout", timeout });
      this.whichKeyHandle.reset(timeout);
      return createNumber(timeout);
    });

    defineRaw("which-key-active", (args) => {
      if (args.length !== 0) {
        throw new Error("which-key-active requires no arguments");
      }
      return { type: "boolean", value: this.model.whichKeyActive || false };
    });

    defineRaw("which-key-prefix", (args) => {
      if (args.length !== 0) {
        throw new Error("which-key-prefix requires no arguments");
      }
      return createString(this.model.whichKeyPrefix || "");
    });

    defineRaw("which-key-bindings", (args) => {
      if (args.length !== 0) {
        throw new Error("which-key-bindings requires no arguments");
      }
      const bindings = this.model.whichKeyBindings || [];
      const bindingValues = bindings.map((binding: any) => {
        const result = [
          createString(binding.key),
          createString(binding.command),
        ];

        // Include documentation if available (US-1.10.4)
        if (binding.documentation) {
          result.push(createString(binding.documentation));
        }

        return createList(result);
      });
      return createList(bindingValues);
    });

    // ============================================================================
    // COMMAND DOCUMENTATION PREVIEW FUNCTIONS (US-1.10.4)
    // ============================================================================

    // Get documentation for a command
    defineRaw("get-command-documentation", (args) => {
      if (args.length !== 1) {
        throw new Error("get-command-documentation requires exactly 1 argument: command-name");
      }

      const nameArg = args[0];
      if (!nameArg || nameArg.type !== "string") {
        throw new Error("get-command-documentation requires a string command name");
      }

      const commandName = nameArg.value as string;

      const func = this.resolveCallable(commandName)?.value;

      if (!func || func.type !== "function") {
        return createString("No documentation available");
      }

      const fnDoc = func as TLispFunction;

      // Return docstring if available
      if (fnDoc.docstring) {
        return createString(fnDoc.docstring);
      }

      return createString("No documentation available");
    });

    // Get truncated documentation for preview pane
    defineRaw("get-command-documentation-truncated", (args) => {
      if (args.length !== 2) {
        throw new Error("get-command-documentation-truncated requires exactly 2 arguments: command-name and max-length");
      }

      const nameArg = args[0];
      if (!nameArg || nameArg.type !== "string") {
        throw new Error("get-command-documentation-truncated requires a string command name");
      }

      const lengthArg = args[1];
      if (!lengthArg || lengthArg.type !== "number") {
        throw new Error("get-command-documentation-truncated requires a number for max-length");
      }

      const commandName = nameArg.value as string;
      const maxLength = lengthArg.value as number;

      const func = this.resolveCallable(commandName)?.value;

      if (!func || func.type !== "function") {
        return createString("No documentation available");
      }

      const fnTrunc = func as TLispFunction;

      // Get documentation
      const doc = fnTrunc.docstring || "No documentation available";

      // Truncate if needed
      if (doc.length <= maxLength) {
        return createString(doc);
      }

      // Truncate and add ellipsis
      return createString(doc.substring(0, maxLength - 3) + "...");
    });

    // ============================================================================
    // MACRO RECORDING FUNCTIONS (US-2.4.1)
    // ============================================================================

    // CHORE-44 Change 1: per-editor macro state (was module-global). Bind the
    // session's macro ops to the legacy local names so the wrappers below are
    // unchanged.
    const {
      start: startRecording,
      stop: stopRecording,
      record: recordKey,
      isActive: isRecording,
      currentRegister: getCurrentRegister,
      all: getMacros,
      execute: executeMacro,
      executeLast: executeLastMacro,
      lastExecuted: getLastExecutedMacro,
      clearAll: clearAllMacros,
      clear: clearMacro,
      reset: resetMacroRecordingState,
    } = this.session.macros;

    // macro-record-start: Start recording to a register
    defineRaw("macro-record-start", (args) => {
      if (args.length !== 1) {
        throw new Error("macro-record-start requires exactly 1 argument: register");
      }
      const registerArg = args[0];
      if (!registerArg || registerArg.type !== "string") {
        throw new Error("macro-record-start requires a string register");
      }
      const register = registerArg.value as string;

      const result = startRecording(register);
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }
      return createString(result.right);
    });

    // macro-record-stop: Stop recording and save macro
    defineRaw("macro-record-stop", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-record-stop requires no arguments");
      }

      const result = stopRecording();
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }

      // Save macros to disk after recording stops (US-2.4.2)
      // Fire-and-forget: save in background without blocking
      editor.saveMacros().catch(error => {
        console.warn("Failed to save macros:", error);
      });

      return createString(result.right);
    });

    // macro-record-key: Record a key during recording
    defineRaw("macro-record-key", (args) => {
      if (args.length !== 1) {
        throw new Error("macro-record-key requires exactly 1 argument: key");
      }
      const keyArg = args[0];
      if (!keyArg || keyArg.type !== "string") {
        throw new Error("macro-record-key requires a string key");
      }
      const key = keyArg.value as string;

      const result = recordKey(key);
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }
      return createString(result.right);
    });

    // macro-record-active: Check if currently recording
    defineRaw("macro-record-active", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-record-active requires no arguments");
      }
      return { type: "boolean", value: isRecording() };
    });

    // macro-record-register: Get current recording register
    defineRaw("macro-record-register", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-record-register requires no arguments");
      }
      const register = getCurrentRegister();
      if (register === null) {
        return createNil();
      }
      return createString(register);
    });

    // macro-list: Get all recorded macros
    defineRaw("macro-list", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-list requires no arguments");
      }
      const macros = getMacros();
      const macroList: TLispValue[] = [];
      for (const [register, keys] of macros) {
        const keyValues = keys.map(k => createString(k));
        macroList.push(createList([
          createString(register),
          createList(keyValues),
        ]));
      }
      return createList(macroList);
    });

    // macro-execute: Execute a recorded macro
    // SPEC-044 Phase 1.H — returns a TLispPromise so the async evaluator
    // (used by the handler's executeCommandAsync path) awaits each inner
    // handleKey in order. The previous fire-and-forget loop raced key dispatch
    // and made @a/@@ no-ops in practice.
    defineRaw("macro-execute", (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new Error("macro-execute requires 1 or 2 arguments: register, optional count");
      }
      const registerArg = args[0];
      if (!registerArg || registerArg.type !== "string") {
        throw new Error("macro-execute requires a string register");
      }
      const register = registerArg.value as string;

      // Handle optional count parameter
      let count = 1;
      if (args.length === 2) {
        const countArg = args[1];
        if (!countArg || countArg.type !== "number") {
          throw new Error("macro-execute count must be a number");
        }
        count = countArg.value as number;
        if (count < 1) {
          throw new Error("macro-execute count must be >= 1");
        }
      }

      const result = executeMacro(register);
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }

      // Get the macro keys
      const macros = getMacros();
      const keys = macros.get(register);
      if (!keys) {
        throw new Error(`No macro in register ${register}`);
      }

      // Build a sequential chain that awaits each handleKey in turn. Returning
      // a TLispPromise lets executeCommandAsync await the full playback before
      // the handler returns control to the test/user.
      const promise = (async (): Promise<TLispValue> => {
        for (let i = 0; i < count; i++) {
          for (const key of keys) {
            try {
              await this.handleKey(key);
            } catch (error) {
              this.applyUpdate({ type: "SetStatusMessage", message: `Macro error: ${error instanceof Error ? error.message : String(error)}` });
            }
          }
        }
        return createString(register);
      })();

      return createPromise(promise);
    });

    // macro-execute-last: Execute the last executed macro (@@)
    defineRaw("macro-execute-last", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-execute-last requires no arguments");
      }

      const result = executeLastMacro();
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }

      const register = result.right;

      // Get the macro keys
      const macros = getMacros();
      const keys = macros.get(register);
      if (!keys) {
        throw new Error(`No macro in register ${register}`);
      }

      const promise = (async (): Promise<TLispValue> => {
        for (const key of keys) {
          try {
            await this.handleKey(key);
          } catch (error) {
            this.applyUpdate({ type: "SetStatusMessage", message: `Macro error: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        return createString(register);
      })();

      return createPromise(promise);
    });

    // macro-last-executed: Get the last executed macro register
    defineRaw("macro-last-executed", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-last-executed requires no arguments");
      }
      const register = getLastExecutedMacro();
      if (register === null) {
        return createNil();
      }
      return createString(register);
    });

    // macro-clear: Clear all macros
    defineRaw("macro-clear", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-clear requires no arguments");
      }
      clearAllMacros();
      return createNil();
    });

    // macro-clear-register: Clear a specific macro
    defineRaw("macro-clear-register", (args) => {
      if (args.length !== 1) {
        throw new Error("macro-clear-register requires exactly 1 argument: register");
      }
      const registerArg = args[0];
      if (!registerArg || registerArg.type !== "string") {
        throw new Error("macro-clear-register requires a string register");
      }
      const register = registerArg.value as string;

      const result = clearMacro(register);
      if (Either.isLeft(result)) {
        throw new Error(result.left);
      }
      return createString(result.right);
    });

    // macro-record-reset: Reset macro recording state (for testing)
    defineRaw("macro-record-reset", (args) => {
      if (args.length !== 0) {
        throw new Error("macro-record-reset requires no arguments");
      }
      resetMacroRecordingState();
      return createNil();
    });

    // Add window management operations (US-3.2.1)
    const windowOps = createWindowOps(
      { getModel: () => this.model, applyModel: (m) => { this.applyModel(m); } },
      (windows) => { this.applyUpdate({ type: "SetWindows", windows }); },
      (index) => { this.switchWindow(index); },
      () => this.terminal.getSize(),
      () => `window-${++this.windowIdSeq}`,
      // #260: layout-tree accessors (mixed-axis geometry).
      () => this.model.windowLayout,
      (layout) => { this.applyUpdate({ type: "SetWindowLayout", layout }); },
    );

    for (const [name, fn] of windowOps) {
      this.interpreter.defineBuiltin(name, fn);
    }

    // Add SPEC-083 describe-* introspection primitives (describe-function-data,
    // describe-mode-data, describe-variable-data, describe-variables-list,
    // describe-key-data). These need Editor-private accessors (keyMappings,
    // resolveCallable, collectVisibleGlobalBindings, globalEnv) that are not on
    // EditorAPIContext, so they are wired here beside windowOps/tabOps rather
    // than via the registry. The user-facing describe-function/mode/variable/key
    // defuns in src/tlisp/core/commands/describe.tlisp compose these `-data`
    // primitives and render into *Help*.
    const describeOps = createDescribeOps({
      getKeyMappings: () => this.keyMappings,
      resolveCallable: (n) => {
        const r = this.resolveCallable(n);
        return r ? { value: r.value, moduleName: r.moduleName } : undefined;
      },
      collectVisibleGlobalBindings: () => this.collectVisibleGlobalBindings(),
      globalEnv: this.interpreter.globalEnv,
      getMode: () => this.model.mode,
      getCurrentMajorMode: () => this.getCurrentMajorMode(),
    });
    for (const [name, fn] of describeOps) {
      this.interpreter.defineBuiltin(name, fn);
    }

    // Add tab management operations (SPEC-004)
    const tabOps = createTabOps(
      { getModel: () => this.model, applyModel: (m) => { this.applyModel(m); } },
      (tabs) => { this.applyUpdate({ type: "SetTabs", tabs }); },
      (index) => { this.applyUpdate({ type: "SetCurrentTabIndex", index }); },
      (name, content) => {
        this.createBuffer(name, content);
        return this.model.currentBuffer;
      },
      (tab) => {
        // SPEC-420: the buffer in the window before the switch, by name; the
        // tab's buffer is named by its record (its instance can be stale).
        const shownBefore = this.findBufferName(this.model.currentBuffer);
        this.applyUpdate({ type: "SetCurrentBuffer", buffer: tab.buffer });
        // SPEC-420: the buffer of another tab is another buffer in the
        // window: its view starts at its first line. A tab that holds the
        // buffer already in the window keeps its scroll.
        if (shownBefore !== (tab.bufferName ?? tab.label)) this.viewToOrigin();
        this.applyUpdate({ type: "SetCurrentFilename", filename: tab.label });
        // Keep the focused window record bound to the tab's buffer (#262
        // record-sync invariant) — a later focus round-trip would otherwise
        // silently undo the tab switch.
        this.rebindFocusedWindowRecord(tab.buffer, tab.bufferName ?? tab.label);
      },
    );

    for (const [name, fn] of tabOps) {
      this.interpreter.defineBuiltin(name, fn);
    }

    // Init file operations (SPEC-025)
    this.interpreter.defineBuiltin("eval-init-file", (args) => {
      this.evalInitFile();
      return Either.right(createNil());
    });

    defineRaw("init-file-path", (args) => {
      return createString(this.currentInitFile || "");
    });

    // Buffer evaluation: the user-facing `eval-buffer` command is the T-Lisp
    // defun in src/tlisp/core/commands/eval.tlisp (SPEC-076), which composes
    // the `editor-eval-tlisp` primitive and logs a summary line to *Messages*.
    // The earlier SPEC-025 `defineRaw("eval-buffer", …)` shadowed that defun
    // (defineBuiltin runs after the T-Lisp modules load, so the legacy builtin
    // won name lookup). It is intentionally NOT registered here now so the
    // SPEC-076 defun is the canonical implementation; the private evalBuffer()
    // method is retained for any direct callers but no longer shadows the
    // command name.
  }

  /**
   * Load bindings from file
   * @param path - Path to the bindings file
   * @returns true if loaded successfully, false otherwise
   */
  private async loadBindingsFromFile(path: string, silent = false): Promise<boolean> {
    return this.bindingRuntime.loadBindingsFromFile(path, silent);
  }

  /**
   * Load core key bindings from T-Lisp files. CHORE-44 Change 3: the load
   * order, required-file list, fallback policy, and post-load line-numbers
   * toggle live in the binding-runtime collaborator; this is a one-line facade.
   */
  private async loadCoreBindings(): Promise<void> {
    await this.bindingRuntime.loadCoreBindings(
      `${TLISP_CORE_DIR}/bindings`,
      `${TLISP_CORE_DIR}/keymaps.tlisp`,
    );
  }

  /**
   * Ensure core bindings are loaded (lazy loading)
   */
  private async ensureCoreBindingsLoaded(): Promise<void> {
    await this.bindingRuntime.ensureCoreBindingsLoaded(
      `${TLISP_CORE_DIR}/bindings`,
      `${TLISP_CORE_DIR}/keymaps.tlisp`,
    );
  }

  /**
   * Load saved macros from ~/.config/tmax/macros.tlisp (US-2.4.2)
   */
  private async loadSavedMacros(): Promise<void> {
    try {
      const loaded = await this.pluginRuntime.loadMacros(this.filesystem, this.session.macros);
      if (loaded) {
        this.applyUpdate({ type: "SetStatusMessage", message: "Macros loaded from ~/.config/tmax/macros.tlisp" });
      }
      // If file doesn't exist, that's fine - it's the first run
    } catch (error) {
      console.warn("Failed to load macros:", error);
    }
  }

  /**
   * Save recorded macros to ~/.config/tmax/macros.tlisp (US-2.4.2)
   */
  async saveMacros(): Promise<void> {
    try {
      const saved = await this.pluginRuntime.saveMacros(this.filesystem, this.session.macros);
      if (saved) {
        this.applyUpdate({ type: "SetStatusMessage", message: "Macros saved to ~/.config/tmax/macros.tlisp" });
      }
    } catch (error) {
      console.warn("Failed to save macros:", error);
    }
  }

  /**
   * Load plugins from a directory (US-2.1.1). Delegates parsing + loading to
   * the PluginRuntime collaborator (CHORE-44 Change 3: no plugin file parsing
   * in Editor).
   */
  async loadPluginsFromDirectory(pluginDir: string): Promise<PluginLoadResult> {
    return this.pluginRuntime.loadPluginsFromDirectory(pluginDir, this.filesystem, (code) => this.interpreter.execute(code));
  }

  /**
   * Load minimal fallback key bindings when core-bindings.tlisp fails.
   * CHORE-44 Change 3: the fallback keymap string + critical-failure status
   * commit live in the binding-runtime collaborator; this is a one-line facade.
   */
  private loadFallbackBindings(): void {
    this.bindingRuntime.loadFallbackBindings();
  }

  /**
   * Load initialization file (SPEC-025)
   *
   * Loads and executes the user's init.tlisp configuration file.
   * This file can contain:
   * - Custom keymap definitions using defkeymap
   * - Keymap registrations using keymap-set
   * - Any other T-Lisp initialization code
   *
   * The file is loaded from ~/.config/tmax/init.tlisp (XDG config directory)
   * @param initFilePath - Optional custom init file path
   *
   * CHORE-44 Change 3: the discovery algorithm (config-dir creation, default
   * path, `~/.config/tmax/init.tlisp` fallback, silent "use defaults") lives
   * in the binding-runtime collaborator; this facade supplies the registered
   * keymap list (read from keymapSync) and stores the resolved path.
   */
  private async loadInitFile(initFilePath?: string): Promise<void> {
    const registeredKeymaps = ["normal", "insert", "visual", "command", "mx", "terminal"].filter(mode =>
      this.keymapSync.hasKeymap(mode)
    );
    const resolved = await this.bindingRuntime.loadInitFile(initFilePath, registeredKeymaps);
    this.currentInitFile = resolved;
  }

  /**
   * Reload init file without restarting editor (SPEC-025)
   * Useful for testing configuration changes
   */
  async evalInitFile(): Promise<void> {
    const initLog = log.module('editor').fn('evalInitFile');
    initLog.info('Reloading init file', { data: { path: this.currentInitFile } });

    // Reload using stored init file path
    await this.loadInitFile(this.currentInitFile || undefined);

    initLog.info('Init file reloaded successfully');
  }

  /**
   * Evaluate current buffer as T-Lisp code (SPEC-025)
   * Useful for testing T-Lisp code without saving to file
   * @returns The result of the last expression evaluated
   */
  evalBuffer(): TLispValue {
    const evalLog = log.module('editor').fn('evalBuffer');
    
    if (!this.model.currentBuffer) {
      evalLog.warn('No buffer to evaluate');
      return createNil();
    }

    const bufferContentResult = this.model.currentBuffer.getContent();
    if (Either.isLeft(bufferContentResult)) {
      evalLog.error('Failed to get buffer content');
      return createNil();
    }
    const bufferContent = bufferContentResult.right;
    evalLog.debug('Evaluating buffer content', {
      data: {
        length: bufferContent.length
      }
    });

    try {
      const result = this.interpreter.execute(bufferContent);
      evalLog.info('Buffer evaluated successfully');
      if (Either.isLeft(result)) {
        return createNil();
      }
      return result.right;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      evalLog.error('Error evaluating buffer', error instanceof Error ? error : new Error(errorMsg));
      throw error;
    }
  }

  /**
   * Execute a T-Lisp command
   * @param command - Command to execute
   * @returns Result of command execution
   */
  private collectVisibleGlobalBindings(): Map<string, TLispValue> {
    const result = new Map<string, TLispValue>();
    let env: TLispEnvironment | undefined = this.interpreter.globalEnv;

    while (env) {
      for (const [name, value] of env.bindings) {
        if (!result.has(name)) result.set(name, value);
      }
      env = env.parent;
    }

    return result;
  }

  private resolveCallable(name: string): { value: TLispValue; moduleName?: string; env?: ModuleExportRecord["env"] } | undefined {
    const globalValue = this.interpreter.globalEnv.lookup(name);
    if (globalValue) {
      return { value: globalValue };
    }

    const publicExport = this.interpreter.moduleRegistry.resolvePublicName(name);
    if (publicExport) {
      return {
        value: publicExport.value,
        moduleName: publicExport.moduleName,
        env: publicExport.env,
      };
    }

    if (!name.includes("/")) {
      const exported = this.interpreter.moduleRegistry.resolveUniqueExport(name);
      if (exported && exported !== "ambiguous") {
        return {
          value: exported.value,
          moduleName: exported.moduleName,
          env: exported.env,
        };
      }
    }

    return undefined;
  }

  private commandHead(command: string): string | undefined {
    const source = command.trim().startsWith("(") ? command : `(${command})`;
    try {
      const expr = this.interpreter.parse(source);
      if (expr.type !== "list") return undefined;
      const elements = expr.value as TLispValue[];
      const head = elements[0];
      return head?.type === "symbol" ? head.value as string : undefined;
    } catch {
      return undefined;
    }
  }

  executeCommand(command: string): unknown {
    try {
      this.applyUpdate({ type: "SetLastCommand", command });
      const result = this.interpreter.execute(command, undefined, undefined, this.commandScope());
      if (Either.isRight(result)) {
        return result;
      }

      // Handle eval error with diagnostic rendering
      const err = result.left;
      if (err.message === 'EDITOR_QUIT_SIGNAL') {
        throw new Error('EDITOR_QUIT_SIGNAL');
      }
      this.reportCommandError(err);

      // BUG-83 (#226), sync twin: the module-env retry is BARE-NAME-ONLY
      // here too — re-evaluating a failed parenthesized FORM re-runs its
      // side effects (the async path's swallow, same class).
      if (command.trim().startsWith("(")) return result;
      const source = `(${command.trim()})`;
      const head = this.commandHead(source);
      if (!head) return result;

      const callable = this.resolveCallable(head);
      if (!callable?.env || callable.value.type !== "function") {
        return result;
      }

      const expr = this.interpreter.parse(source);
      const retried = this.interpreter.eval(expr, callable.env);
      if (Either.isRight(retried)) return retried;
      if ((retried.left as { message: string }).message === 'EDITOR_QUIT_SIGNAL') {
        throw new Error('EDITOR_QUIT_SIGNAL');
      }
      this.reportCommandError(retried.left);
      return retried;
    } catch (error) {
      if (error instanceof Error && (error.message === "EDITOR_QUIT_SIGNAL" || error.message.includes("EDITOR_QUIT_SIGNAL"))) {
        throw new Error("EDITOR_QUIT_SIGNAL"); // Re-throw clean quit signal
      }
      this.applyUpdate({ type: "SetStatusMessage", message: `Error: ${error instanceof Error ? error.message : String(error)}` });
      this.logMessage(this.model.statusMessage, 'error', this.model.lastCommand);
      throw error;
    }
  }

  async executeCommandAsync(command: string): Promise<unknown> {
    try {
      this.applyUpdate({ type: "SetLastCommand", command });
      const result = await this.interpreter.executeAsync!(command, undefined, undefined, this.commandScope());
      if (Either.isRight(result)) {
        return result;
      }

      const err = result.left;
      // BUG-83 (#226): the module-env RETRY is only for BARE command names
      // (executeAsync evaluates in the global env; a module-scoped symbol
      // needs the callable's own env). Re-evaluating an already-parenthesized
      // FORM whose eval FAILED silently swallowed the failure: the M-x
      // accept chain ran once (closing the minibuffer + signaling), the
      // retry re-ran dispatch on the CLEARED session, returned a harmless
      // nil, and the quit signal/error died with no status, no log.
      if (!command.trim().startsWith("(")) {
        const source = `(${command.trim()})`;
        const head = this.commandHead(source);
        const callable = head ? this.resolveCallable(head) : undefined;
        if (callable?.env && callable.value.type === "function") {
          const expr = this.interpreter.parse(source);
          const retried = await this.interpreter.evalAsync!(expr, callable.env);
          if (Either.isRight(retried)) {
            return retried;
          }
          // Gate catch: a retried command can signal quit too — the signal
          // must CONVERT to a throw (the quit path propagates, never logs),
          // exactly like the direct path below.
          if ((retried.left as { message: string }).message === 'EDITOR_QUIT_SIGNAL') {
            throw new Error('EDITOR_QUIT_SIGNAL');
          }
          // The retry failed too — surface IT (it carries the module-env
          // context) through the shared error path.
          return this.reportCommandError(retried.left);
        }
      }

      if (err.message === 'EDITOR_QUIT_SIGNAL') {
        throw new Error('EDITOR_QUIT_SIGNAL');
      }
      this.reportCommandError(err);
      return result;
    } catch (error) {
      if (error instanceof Error && (error.message === "EDITOR_QUIT_SIGNAL" || error.message.includes("EDITOR_QUIT_SIGNAL"))) {
        throw new Error("EDITOR_QUIT_SIGNAL");
      }
      this.applyUpdate({ type: "SetStatusMessage", message: `Error: ${error instanceof Error ? error.message : String(error)}` });
      this.logMessage(this.model.statusMessage, 'error', this.model.lastCommand);
      throw error;
    }
  }

  /**
   * BUG-83 (#226): surface a failed command's error on the status line and
   * in *Messages* (diagnostic-aware). Previously the M-x accept chain could
   * swallow failures entirely.
   */
  private reportCommandError(err: EvalError): void {
    if (err.diagnostic) {
      this.applyUpdate({ type: "SetStatusMessage", message: `[${err.diagnostic.code}] ${err.message}` });
      this.logMessage(renderDiagnostic(err.diagnostic), 'error', this.model.lastCommand);
    } else {
      this.applyUpdate({ type: "SetStatusMessage", message: err.message });
      this.logMessage(err.message, 'error', this.model.lastCommand);
    }
    // RFC-043, Phase 1: each place reports an uncaught error once, after its
    // own handling. For a command with an owner this calls `debugger-on-error`.
    // An evaluation that TypeScript started on its own has no owner: its
    // error is the status line and `*Messages*` above, as they were.
    if (this.commandScope().origin === "command") this.reportError(err);
  }

  /**
   * The scope a command runs in (RFC-043, Phase 1, item 9): the scope of the
   * code that runs now. An evaluation that starts outside every scope was
   * started by TypeScript on its own (the highlighting of a line, a mode
   * hook, a command of the startup): it has no owner, and its errors are
   * reported as those of a callback.
   * @returns The scope
   */
  private commandScope(): EvaluationScope {
    return currentScope() ?? { origin: "callback" };
  }

  /**
   * The scope of a key press that reached the editor with no scope
   * (RFC-043, Phase 1): the single owner of the editor. The daemon gives
   * each key press the scope of its frame before this.
   * @returns The scope
   */
  private keyScope(): EvaluationScope {
    return currentScope() ?? { origin: "command", owner: SINGLE_OWNER };
  }

  /**
   * Report an error that T-Lisp did not handle.
   * @param error - The error, with its snapshot
   * @param scope - The scope the evaluation ran in (defaults to the scope of the code that runs now)
   */
  reportError(error: EvalError, scope: EvaluationScope = this.commandScope()): void {
    if (error.message === 'EDITOR_QUIT_SIGNAL') return;
    this.errorReporter.report(error, scope);
  }

  /**
   * Run the hook `debugger-on-error` with a report. The hook is not run as a
   * command. An error of the hook is written to `*Messages*`, and the hook
   * is not called again for that error.
   * @param report - The report as T-Lisp data
   */
  private callDebuggerHook(report: TLispValue): void {
    const hook = this.interpreter.globalEnv.lookup("debugger-on-error");
    if (!hook || hook.type !== "function") return;
    try {
      const result = (hook.value as TLispFunctionImpl)([report]) as Either<{ message: string }, unknown> | undefined;
      if (result && Either.isLeft(result)) {
        this.logMessage(`debugger-on-error failed: ${result.left.message}`, 'error');
      }
    } catch (error) {
      this.logMessage(`debugger-on-error failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }

  /**
   * Normalize key input for consistent mapping
   * @param key - Raw key input
   * @returns Normalized key string
   */
  private normalizeKey(key: string): string {
    // Handle Alt/Meta key sequences (ESC + char)
    if (key.startsWith("\x1b") && key.length > 1) {
      const char = key.slice(1);
      return `M-${char}`;
    }

    // Convert common escape sequences to readable names
    switch (key) {
      case "\x01": return "C-a";
      case "\x02": return "C-b";
      case "\x03": return "C-c";
      case "\x04": return "C-d";
      case "\x05": return "C-e";
      case "\x06": return "C-f";
      case "\x07": return "C-g";
      case "\x08": return "Backspace";
      case "\x09": return "Tab";
      case "\x0a": return "Enter";
      case "\x0b": return "C-k";
      case "\x0c": return "C-l";
      case "\x0d": return "Enter";
      case "\x0e": return "C-n";
      case "\x0f": return "C-o";
      case "\x10": return "C-p";
      case "\x11": return "C-q";
      case "\x12": return "C-r";
      case "\x13": return "C-s";
      case "\x14": return "C-t";
      case "\x15": return "C-u";
      case "\x16": return "C-v";
      case "\x17": return "C-w";
      case "\x18": return "C-x";
      case "\x19": return "C-y";
      case "\x1a": return "C-z";
      case "\x1b": return "Escape";
      case "\x1c": return "C-\\"; // #164: Ctrl-backslash — terminal-mode escape hatch
      case "\x1d": return "C-]";
      case "\x7f": return "Backspace";
      case "\r": return "Enter";
      case "\n": return "Enter";
      case "\t": return "Tab";
      default: return key;
    }
  }

  /**
   * Escape special characters for safe inclusion in T-Lisp string literals
   */
  escapeKeyForTLisp(key: string): string {
    // Escape special characters for T-Lisp string literals
    return key
      .replace(/\\/g, "\\\\")  // Escape backslashes first
      .replace(/"/g, '\\"')    // Escape double quotes
      .replace(/\n/g, "\\n")   // Escape newlines
      .replace(/\t/g, "\\t")   // Escape tabs
      .replace(/\r/g, "\\r");  // Escape carriage returns
  }

  /**
   * Handle key input
   * @param key - Key pressed
   */
  async handleKey(key: string): Promise<void> {
    // RFC-043, Phase 1: a key press is a command of an owner. In the daemon
    // the handler of the key press gives it the scope of its frame. A key
    // that reaches this method with no scope (the single-process editor, a
    // key press without a frame) gets the scope of the single owner here.
    // An evaluation that TypeScript starts on its own does not pass here, so
    // it is not taken for a command.
    if (!currentScope()) return runInScope(this.keyScope(), () => this.handleKey(key));
    const keyLog = log.module('editor').fn('handleKey');

    // Log key press in DEBUG mode (can be very verbose)
    const previousMode = this.model.mode;
    keyLog.debug(`Key pressed: ${key}`, {
      data: {
        key,
        normalizedKey: this.normalizeKey(key),
        currentMode: previousMode,
        cursorPosition: this.model.cursorPosition
      }
    });

    // Ensure core bindings are loaded before processing keys
    await this.ensureCoreBindingsLoaded();

    const normalizedKey = this.normalizeKey(key);

    // Dispatch to mode-specific handlers
    switch (this.model.mode) {
      case "normal":
        await handleNormalMode(this, key, normalizedKey);
        break;
      case "insert":
        await handleInsertMode(this, key, normalizedKey);
        break;
      case "visual":
        await handleVisualMode(this, key, normalizedKey);
        break;
      case "command":
        await handleCommandMode(this, key, normalizedKey);
        break;
      case "mx":
        await handleMxMode(this, key, normalizedKey);
        break;
      case "replace":
        await handleReplaceMode(this, key, normalizedKey);
        break;
      case "terminal":
        await handleTerminalMode(this, key, normalizedKey);
        break;
      default:
        // Handle unknown mode as normal mode
        await handleNormalMode(this, key, normalizedKey);
        break;
    }

    // Log mode changes (INFO level)
    if (previousMode !== this.model.mode) {
      keyLog.info(`Mode changed: ${previousMode} → ${this.model.mode}`, {
        data: {
          previousMode,
          newMode: this.model.mode,
          triggerKey: key
        }
      });
    }

    // Log errors
    if (this.model.statusMessage?.includes('Error')) {
      keyLog.error('Editor error occurred', undefined, {
        operation: 'handleKeyPress',
        data: { statusMessage: this.model.statusMessage, key }
      });
    }

    // Notify attached frontends (e.g. embedded SteepFrontend) so that input
    // arriving over the socket (tmaxclient --keys), which bypasses the local
    // stdin render path, still triggers a re-render.
    this.notifyStateChange();
  }

  /**
   * Log a message to the *Messages* buffer
   */
  logMessage(msg: string, level: LogLevel = 'info', command?: string, frameId?: string): void {
    this.logging.logMessage(msg, level, command, frameId);
  }

  /**
   * Set the transient status-line message WITHOUT logging it (SPEC-055 two-tier
   * split). Use for deliberately-ephemeral messages: which-key hints, prompts,
   * prefixes. Contrast with logMessage, which logs + echoes.
   */
  setEchoOnly(text: string): void {
    this.applyUpdate({ type: "SetStatusMessage", message: text });
  }

  /**
   * Log a daemon lifecycle event to the *daemon* buffer (SPEC-047). Records
   * the event in the unified store under category='daemon' and refreshes the
   * *daemon* virtual buffer. Connection events are info level, so they never
   * mirror into *Messages* (the SPEC-047 anti-pollution guarantee holds).
   */
  logDaemonEvent(event: string, detail?: string): void {
    this.logging.logDaemonEvent(event, detail);
  }

  /**
   * Log a program-run event (shell/process/test/autosave) to its category
   * buffer (SPEC-055). The mirror rule automatically surfaces warn/error
   * entries into *Messages*, so callers do not mirror by hand.
   */
  logProgram(category: 'shell' | 'process' | 'test' | 'autosave', entry: Omit<LogEntry, 'ts' | 'category'> & { ts?: number }): void {
    this.logging.logProgram(category, entry);
  }

  /**
   * Flush the log to disk (SPEC-055). Append-per-write already persists every
   * entry, so this is belt-and-suspenders for graceful shutdown — currently a
   * no-op kept as the documented hook for a future periodic-flush strategy.
   */
  flushLog(): void {
    this.logging.flushLog();
  }

  /** Accessor for the daemon log (view-bound to *daemon*). Used by tests + future introspection. */
  getDaemonLog(): ViewBoundLog {
    return this.logging.getDaemonLog();
  }

  /**
   * Replace editor-local buffers/layout with the given workspace while keeping
   * daemon-global interpreter, keymaps, and message log intact.
   */
  applyWorkspace(workspace: WorkspaceState): void {
    this.currentWorkspace = workspace;

    // R3-1: Build reverse index from OLD workspace buffers before deep-copy.
    // After deep-copy, identity checks fail because new instances are created.
    const oldBufferNames = new Map<TextBuffer, string>();
    for (const [name, buf] of workspace.buffers.entries()) {
      oldBufferNames.set(buf, name);
    }

    // CHORE-44 Change 3: the reconcile algorithm (deep-copy buffers + rebuild
    // metadata/mode-state maps) lives in WorkspaceRuntime (AC3.4). Mutate the
    // existing buffers/bufferMetadata maps in place (other refs hold them).
    const reconciled = this.workspaceRuntime.reconcileWorkspace(
      workspace,
      this.bufferRecency,
      this.logging.log.render('messages', { fullDate: true }),
    );
    this.buffers.clear();
    for (const [name, buf] of reconciled.buffers) this.buffers.set(name, buf);
    this.bufferMetadata.clear();
    for (const [name, meta] of reconciled.bufferMetadata) this.bufferMetadata.set(name, meta);
    this.bufferModeStates = reconciled.bufferModeStates;
    this.bufferRecency = reconciled.nextRecency;

    const bufferName = workspace.currentBufferName ?? '*scratch*';
    const buffer = this.buffers.get(bufferName) ?? this.buffers.get('*scratch*') ?? TextBufferImpl.create('');
    if (!this.buffers.has(bufferName)) {
      this.buffers.set(bufferName, buffer);
      this.updateBufferMetadata(bufferName, { modified: false });
    }

    this.applyUpdate({ type: "SetCurrentBuffer", buffer });
    this.applyUpdate({ type: "SetCurrentFilename", filename: workspace.currentFilename ?? this.bufferMetadata.get(bufferName)?.filename });
    this.applyUpdate({ type: "SetCursorPosition", position: { ...workspace.cursorState } });
    this.applyUpdate({ type: "SetViewportTop", top: workspace.viewportState.top });
    this.applyUpdate({ type: "SetViewportLeft", left: workspace.viewportState.left ?? 0 });
    // #263: deterministic window IDs — advance the minting sequence past any
    // restored IDs, so a post-restore split cannot mint a duplicate (the
    // restored IDs live in this editor now; the render path keys panes by ID).
    for (const restored of workspace.windows) {
      const seqMatch = /^window-(\d+)$/.exec(restored.id);
      if (seqMatch) {
        this.windowIdSeq = Math.max(this.windowIdSeq, Number(seqMatch[1]));
      }
    }
    // R3-1: use oldBufferNames reverse index to resolve buffer names,
    // then look up the new deep-copied instance from this.buffers
	    const defaultWindow: Window = {
	      id: 'window-main',
	      buffer,
	      bufferName,
	      cursorLine: this.model.cursorPosition.line,
	      cursorColumn: this.model.cursorPosition.column,
	      viewportTop: this.model.viewportTop,
	      viewportLeft: this.model.viewportLeft ?? 0,
	      height: this.terminal.getSize().height - 2,
	      width: this.terminal.getSize().width,
	    };
	    const windows = workspace.windows.length > 0
	      ? workspace.windows.map(w => {
	        const resolvedName = oldBufferNames.get(w.buffer) ?? '*scratch*';
	        return { ...w, buffer: this.buffers.get(resolvedName) ?? buffer, bufferName: resolvedName };
	      })
	      : [defaultWindow];
	    const tabs = workspace.tabs?.length > 0
	      ? workspace.tabs.map(t => {
	        const resolvedName = oldBufferNames.get(t.buffer) ?? '*scratch*';
	        return { ...t, buffer: this.buffers.get(resolvedName) ?? buffer, bufferName: resolvedName };
	      })
	      : [];

	    this.applyUpdate({ type: "SetWindows", windows });
	    // #260: restore the split tree, pruned of windows that did not
	    // resolve (absent tree → flat fallback in the layout).
	    if (workspace.windowLayout) {
	      const liveIds = new Set(windows.map((w) => w.id));
	      this.applyUpdate({ type: "SetWindowLayout", layout: pruneTree(workspace.windowLayout, liveIds) });
	    } else {
	      this.applyUpdate({ type: "SetWindowLayout", layout: undefined });
	    }
	    this.applyUpdate({ type: "SetCurrentWindowIndex", index: 0 });
	    this.applyUpdate({ type: "SetTabs", tabs });
	    this.applyUpdate({ type: "SetCurrentTabIndex", index: 0 });
    // Sync-back bridge: model.buffers must keep the SAME Map reference as
    // this.buffers so subsequent this.buffers.set/delete stay visible to the
    // model. SetBuffers copies (new Map), which would desync the two.
    this.model = { ...this.model, buffers: this.buffers };
    this.applyUpdate({ type: "SetMode", mode: 'normal' }); // I10: reset mode on workspace switch

    // I4: re-detect major mode for the active buffer
    if (this.model.currentFilename) {
      this.activateMajorModeForFile(this.model.currentFilename);
    }
  }

  /**
   * Snapshot the editor-local buffers/layout back into workspace-owned state.
   * N8: returned buffers are live references — consumers that need isolation
   * must deep-copy (applyWorkspace does this on the receiving end).
   */
  exportWorkspace(base?: WorkspaceState): WorkspaceState {
    // CHORE-44 Change 3: the workspace serialization algorithm lives in the
    // WorkspaceRuntime collaborator (AC3.4); Editor supplies a state snapshot.
    const currentBufferName = this.findBufferName(this.model.currentBuffer) ?? base?.currentBufferName ?? '*scratch*';
    const activeMinorModes = this.getCurrentModeState().activeMinorModes;
    return this.workspaceRuntime.serializeWorkspace({
      buffers: this.buffers,
      bufferMetadata: this.bufferMetadata,
      bufferModeStates: this.bufferModeStates,
      minorModeRegistry: this.minorModeRegistry,
      model: this.model,
      currentBufferName,
      currentMajorMode: this.getCurrentMajorMode(),
      activeMinorModes,
      base,
    });
  }

  /**
   * Switch focus to the window at `index`.
   * Persists the leaving window's editing context (buffer, cursor, and
   * effective viewport) into its record and rebinds the model to the
   * target window's record: buffer + filename metadata, cursor, focus,
   * viewport (#262; viewport sync per #258). A same-index re-switch of the
   * same window is a no-op (see the guard inside); a same-index call after
   * window-close (a different window in the slot) still rebinds.
   */
  private switchWindow(index: number): void {
    const windows = this.model.windows;
    const target = windows?.[index];
    if (!target) return;

    const currentIndex = this.model.currentWindowIndex ?? 0;
    const targetName = target.bufferName ?? this.findBufferName(target.buffer);
    const currentName = this.findBufferName(this.model.currentBuffer);
    // No-op only when the model already edits the target window's buffer
    // (compared by NAME — records can hold stale TextBuffer instances after
    // immutable inserts, and name comparison is instance-staleness-proof):
    // a same-index re-switch of one pane (single-window window-next) must
    // not disturb the model's live scroll/cursor, but after window-close
    // removes the focused pane a DIFFERENT window occupies the same index —
    // and that must still rebind (#262).
    if (index === currentIndex && currentName === targetName) return;
    const leaving = windows?.[currentIndex];
    // Persist the model's context into the leaving record only when it
    // belongs to that record (name-compared, staleness-proof). After
    // window-close removed the focused pane, the occupant of currentIndex
    // is a different pane whose record must keep its own context.
    if (leaving && leaving !== target && leaving.bufferName === currentName) {
      // #260: the CELL height is authoritative for the viewport clamp
      // (stored dims are advisory under the split tree).
      const termSize = this.terminal.getSize();
      const leavingCell = computeLayout([...(windows ?? [])], termSize.width, termSize.height, this.model.windowLayout)
        .find((c) => c.windowId === leaving.id);
      const paneHeight = leavingCell?.height ?? leaving.height ?? (termSize.height - 2);
      const updated = [...(windows ?? [])];
      updated[currentIndex] = {
        ...leaving,
        buffer: this.model.currentBuffer ?? leaving.buffer,
        bufferName: this.findBufferName(this.model.currentBuffer) ?? leaving.bufferName,
        cursorLine: this.model.cursorPosition.line,
        cursorColumn: this.model.cursorPosition.column,
        viewportTop: getVisibleViewportTop(this.model, paneHeight),
        viewportLeft: this.model.viewportLeft ?? 0,
      };
      this.applyUpdate({ type: "SetWindows", windows: updated });
    }

    // Rebind the model to the target window's editing context. Buffer
    // semantics match buffer-switch (buffer + filename metadata; no mode
    // re-derivation, no recency touch), except the cursor is restored from
    // the window record instead of resetting to (0,0) — per-window cursor
    // memory, like emacs window-point.
    this.applyUpdate({ type: "SetCurrentWindowIndex", index });
    // Prefer the registry's live instance for the record's name: a record
    // can hold a stale TextBuffer instance (immutable inserts swap the
    // instance in the registry + the FOCUSED record; unfocused copies keep
    // the old reference — e.g. a split copy).
    const targetBuffer = targetName !== undefined
      ? (this.buffers.get(targetName) ?? target.buffer)
      : target.buffer;
    this.applyUpdate({ type: "SetCurrentBuffer", buffer: targetBuffer });
    if (targetName) {
      this.applyUpdate({
        type: "SetCurrentFilename",
        filename: this.bufferMetadata.get(targetName)?.filename,
      });
    }
    const lineCount = targetBuffer.getLineCount();
    const maxLine = (lineCount && Either.isRight(lineCount) ? lineCount.right : 1) - 1;
    this.applyUpdate({
      type: "SetCursorPosition",
      position: {
        line: Math.min(Math.max(0, target.cursorLine), Math.max(0, maxLine)),
        column: Math.max(0, target.cursorColumn),
      },
    });
    this.applyUpdate({ type: "SetViewportTop", top: target.viewportTop });
    this.applyUpdate({ type: "SetViewportLeft", left: target.viewportLeft });
  }

  /**
   * Create a new buffer
   * @param name - Buffer name
   * @param content - Initial content
   */
  createBuffer(name: string, content: string = ""): void {
    const buffer = TextBufferImpl.create(content);
    this.buffers.set(name, buffer);
    this.updateBufferMetadata(name, { modified: false, recency: this.bufferRecency++ });

    // Always set currentBuffer to the newly created buffer
    this.applyUpdate({ type: "SetCurrentBuffer", buffer });

    // Initialize first window if this is the first buffer (US-3.2.1)
    if (!this.model.windows || this.model.windows.length === 0) {
      // Get terminal size for window dimensions (US-3.2.2)
      const terminalSize = this.terminal.getSize();
      const initialWindow: Window = {
        id: "window-main",
        buffer: buffer,
        bufferName: this.findBufferName(buffer),
        cursorLine: this.model.cursorPosition.line,
        cursorColumn: this.model.cursorPosition.column,
        viewportTop: this.model.viewportTop,
        viewportLeft: this.model.viewportLeft ?? 0,
        height: terminalSize.height - 2, // Reserve space for status line and minibuffer
        width: terminalSize.width,
      };
      this.applyUpdate({ type: "SetWindows", windows: [initialWindow] });
      this.applyUpdate({ type: "SetCurrentWindowIndex", index: 0 });
      // #260: the layout tree starts as the single leaf.
      this.applyUpdate({ type: "SetWindowLayout", layout: { kind: "leaf", windowId: "window-main" } });
    } else {
      // SPEC-420: another buffer is in the window (a buffer made anew is
      // another buffer under a name already in use too). Its view starts at
      // its first line and its first column; the record of the window takes it.
      this.viewToOrigin();
      // Update current window's buffer
      const currentWindow = this.model.windows[this.model.currentWindowIndex ?? 0];
      if (currentWindow) {
        currentWindow.buffer = buffer;
        currentWindow.bufferName = this.findBufferName(buffer);
        // Sync window cursor with global cursor position
        currentWindow.cursorLine = this.model.cursorPosition.line;
        currentWindow.cursorColumn = this.model.cursorPosition.column;
        currentWindow.viewportTop = this.model.viewportTop;
      }
    }
  }

  /**
   * Associate the current buffer with a filename in `bufferMetadata`. The
   * bootstrap path (main.ts) creates a file buffer via `createBuffer`, which
   * only seeds `{ modified, recency }` — it does NOT record the filename. As a
   * result the first `buffer-insert` re-derives `currentFilename` from the
   * (absent) metadata and wipes it, so `:w` finds no file to save. Mirrors the
   * metadata set `openFile` performs. BUG-58.
   */
  associateBufferFilename(filename: string): void {
    const name = this.findBufferName(this.model.currentBuffer);
    if (name) {
      const previousFilename = this.bufferMetadata.get(name)?.filename;
      this.updateBufferMetadata(name, { filename, modified: false });
      // #334 audit r3: the mode-state key (filename ?? buffer name) changes
      // with the filename — the buffer's modes follow it (save-as from a
      // special buffer keeps its enabled minors).
      this.migrateModeState(previousFilename ?? name, filename);
    }
  }

  /**
   * #334 audit r3: mode-state lifecycle. The state key (filename ?? buffer
   * name) changes when a buffer is killed, renamed, or given a filename —
   * the entry must follow or the buffer silently loses (or shares stale)
   * mode state. Moves the entry when both keys are known; deletes it when
   * TO is undefined (kill). Never invents state.
   */
  private migrateModeState(fromKey: string, toKey: string | undefined): void {
    if (fromKey === toKey) return;
    const state = this.bufferModeStates.get(fromKey);
    if (!state) return;
    this.bufferModeStates.delete(fromKey);
    if (toKey !== undefined) this.bufferModeStates.set(toKey, state);
  }

  /**
   * The SINGLE shared post-read setup for a file buffer: create the buffer,
   * bind the filename on the model, and record it in `bufferMetadata` (so
   * `buffer-insert`'s `currentFilename` re-derivation and `save-buffer` /
   * `(buffer-filename)` all resolve). Both `openFile` (daemon RPC) and
   * `openOrCreateFile` (CLI bootstrap) route through here, so the
   * filename→buffer association has ONE definition, not two (CHORE-69 / #80 —
   * the "two truths" that let BUG-58 drift). Does NOT activate the major mode
   * — callers do that once core bindings are loaded. BUG-58.
   */
  private attachFileBuffer(filename: string, content: string): void {
    this.createBuffer(filename, content);
    this.applyUpdate({ type: "SetCurrentFilename", filename });
    this.associateBufferFilename(filename);
  }

  /**
   * Open-or-create a file for the CLI bootstrap (`tmax file.md`): read the
   * file; on success load its content, on ENOENT create an empty "new file"
   * buffer. Either way the buffer is attached via the shared `attachFileBuffer`
   * (so the filename is recorded in metadata and `:w` works). Unlike
   * `openFile`, a missing file is NOT an error — CLI startup creates a buffer
   * for it. Returns the resolved content and whether the file was new.
   * Major-mode activation is the caller's responsibility (core bindings may not
   * be loaded yet at bootstrap). CHORE-69 / #80.
   */
  async openOrCreateFile(filename: string): Promise<{ content: string; isNew: boolean }> {
    let content = "";
    let isNew = false;
    try {
      content = await this.filesystem.readFile(filename);
    } catch {
      // ENOENT (or unreadable) — treat as a new file the user is creating.
      isNew = true;
      content = "";
    }
    this.attachFileBuffer(filename, content);
    return { content, isNew };
  }

  /**
   * Open a file (CHORE-42: the read is dispatched as an owner-`'openFile'`
   * `OpenFile` Cmd through the live effect layer; the public contract is
   * unchanged — a failed read updates status/logs, leaves the previous buffer
   * intact, and resolves rather than rejects).
   * @param filename - File to open
   */
  async openFile(filename: string): Promise<void> {
    const commandId = globalThis.crypto.randomUUID();
    const completion = this.trackCommand(commandId);
    this.applyUpdate({ type: "OpenFile", commandId, owner: "openFile", filename });
    const outcome = await completion;
    if (outcome.status === "failed") {
      // OpenFileFailed reducer already recorded the failure status; mirror the
      // prior log behavior (impure) and leave the previous buffer intact.
      this.logMessage(`Failed to open ${filename}: ${outcome.error.message}`, 'error');
      return;
    }
    const content = outcome.content ?? "";
    // Shared buffer+filename setup (CHORE-69 / #80 — single source of truth).
    this.attachFileBuffer(filename, content);

    // Notify LSP client about file open (US-3.1.1)
    await this.lspClient.onFileOpen(filename, content);

    // Simulate diagnostics from language server (US-3.1.2)
    await this.lspClient.simulateDiagnostics(filename, content);

    // Update editor state with diagnostics (US-3.1.2)
    this.applyUpdate({ type: "SetLspDiagnostics", diagnostics: this.lspClient.getDiagnostics() });

    // Update status message with LSP connection status (US-3.1.1)
    const lspStatus = this.lspClient.getStatusMessage();
    this.applyUpdate({ type: "SetStatusMessage", message: lspStatus ? `Opened ${filename} - ${lspStatus}` : `Opened ${filename}` });
    this.logMessage(`Opened ${filename}`, 'info');

    // SPEC-035: Auto-detect and activate major mode
    this.activateMajorModeForFile(filename);

    // SPEC-013: Parse AST for code awareness
    try {
      this.executeCommand("(ast-parse-buffer)");
    } catch (_) {
      // Non-critical: AST features unavailable if parse fails
    }

    this.recomputeHighlights();
  }

  /**
   * Save current buffer (CHORE-42: the write is dispatched as an
   * owner-`'saveFile'` `SaveFile` Cmd through the live effect layer; the
   * public contract is unchanged — non-write early returns stay non-write, and
   * a failed write updates status/logs, keeps the modified flag set, and
   * resolves rather than rejects).
   * @param filename - Optional filename to save to (overrides current filename)
   */
  async saveFile(filename?: string): Promise<void> {
    if (!this.model.currentBuffer) {
      this.applyUpdate({ type: "SetStatusMessage", message: "No buffer to save" });
      return;
    }

    // Use provided filename or fall back to tracked filename
    const saveFilename = filename || this.model.currentFilename;
    if (!saveFilename) {
      this.applyUpdate({ type: "SetStatusMessage", message: "Buffer has no associated file" });
      return;
    }

    // Capture content before dispatch — the SaveFile Cmd requires it, and the
    // buffer must not change between read and write.
    const contentResult = this.model.currentBuffer.getContent();
    if (Either.isLeft(contentResult)) {
      const gfMsg = `Failed to get content: ${contentResult.left}`;
      this.applyUpdate({ type: "SetStatusMessage", message: gfMsg });
      // SPEC-055: route save errors through the log so they don't vanish.
      this.logMessage(gfMsg, 'error');
      return;
    }

    // #381: a file never receives half a character. The buffer holds none
    // (TextBufferImpl), so this is the door's own guard: a lone surrogate
    // half in the text becomes U+FFFD, the visible replacement character,
    // and the save says so — where the runtime's encoder did the same by
    // accident and said nothing.
    const content = withoutLoneHalves(contentResult.right);
    const brokenHalves = loneHalfCount(contentResult.right);
    if (brokenHalves > 0) {
      const brokenMsg = `${brokenHalves} broken character${brokenHalves === 1 ? "" : "s"} (a lone surrogate half) written as U+FFFD`;
      this.logMessage(brokenMsg, 'warn');
    }

    const commandId = globalThis.crypto.randomUUID();
    const completion = this.trackCommand(commandId);
    this.applyUpdate({ type: "SaveFile", commandId, owner: "saveFile", filename: saveFilename, content });
    const outcome = await completion;
    if (outcome.status === "failed") {
      // SaveFileFailed reducer already recorded the failure status; mirror the
      // prior log behavior and keep the modified flag set.
      this.logMessage(`Failed to save ${saveFilename}: ${outcome.error.message}`, 'error');
      return;
    }
    // Success: SaveFileSucceeded reducer set status "Saved X" + cleared the
    // model modified flag. Reconcile Editor-side tracking + metadata.
    if (filename) {
      // Save-as (`:w <file>` / SPC f w): re-associate the buffer with the new
      // file and re-detect the major mode from its name. Emacs `write-file`
      // runs `normal-mode`, so `:w notes.md` activates markdown-mode. Without
      // this, save-as kept whatever mode the buffer had at open time (e.g.
      // *scratch*'s fundamental-mode). BUG-77.
      this.activateMajorModeForFile(filename);
      // BUG-58: persist the filename in bufferMetadata so a subsequent
      // buffer-insert (which re-derives currentFilename from metadata) doesn't
      // wipe it — otherwise save-as :w loses its filename on the first
      // keystroke and the just-detected mode resets to fundamental. Mirrors
      // attachFileBuffer / openOrCreateFile.
      this.associateBufferFilename(filename);
    }
    this.setCurrentBufferModified(false);
    this.logMessage(`Saved ${saveFilename}`, 'info');
  }

  /**
   * Get the current buffer key for mode state lookup
   */
  getCurrentBufferKey(): string {
    // #334 audit r2: filename-less buffers key mode state by their NAME.
    // The old `?? "*scratch*"` fallback made every special buffer (*Fikra*,
    // *Help*, …) SHARE one mode state — a minor mode enabled in one
    // filename-less buffer activated in all of them. Named buffers keep
    // filename keying (aliases of the same file share mode state); *scratch*
    // itself is unaffected (its name IS "*scratch*").
    if (this.model.currentFilename) return this.model.currentFilename;
    return this.findBufferName(this.model.currentBuffer) ?? "*scratch*";
  }

  /**
   * #298: the connected client's launch directory (undefined for embedded
   * editors with no client). Set by the daemon's connect-frame handler.
   */
  getClientLaunchDir(): string | undefined {
    return this.clientLaunchDir;
  }

  /** #298: record the connecting client's launch directory. */
  setClientLaunchDir(dir: string | undefined): void {
    this.clientLaunchDir = dir;
  }

  /**
   * Get buffer-local mode state for the current buffer
   */
  getCurrentModeState(): BufferModeState {
    const state = getOrCreateModeState(this.bufferModeStates, this.getCurrentBufferKey());
    const withGlobals = applyGlobalMinorModes(state, this.globalizedMinorModes);
    if (withGlobals !== state) Object.assign(state, withGlobals);
    return state;
  }

  /**
   * Set the current buffer's major mode
   */
  setCurrentMajorMode(modeName: string): void {
    const key = this.getCurrentBufferKey();
    const state = getOrCreateModeState(this.bufferModeStates, key);
    state.majorMode = modeName;
  }

  /**
   * Get the current buffer's major mode
   */
  getCurrentMajorMode(): string {
    return this.getCurrentModeState().majorMode;
  }

  /**
   * Register a minor mode configuration
   */
  registerMinorMode(config: MinorModeConfig): void {
    this.minorModeRegistry.set(config.name, config);
  }

  /**
   * Get the minor mode registry
   */
  getMinorModeRegistry(): Map<string, MinorModeConfig> {
    return this.minorModeRegistry;
  }

  /**
   * Get buffer mode states map
   */
  getBufferModeStates(): Map<string, BufferModeState> {
    return this.bufferModeStates;
  }

  /**
   * Get globalized minor modes
   */
  getGlobalizedMinorModes(): Set<string> {
    return this.globalizedMinorModes;
  }

  /**
   * Get auto-mode rules. CHORE-44 Change 1: delegates to the model-held
   * per-editor auto-mode rules (`model.session.majorMode.autoModeRules`),
   * which `major-mode-register`/`auto-mode-add` mutate in place.
   */
  getAutoModeRules(): AutoModeRule[] {
    return this.model.session.majorMode.autoModeRules;
  }

  /**
   * Get load paths
   */
  getLoadPaths(): string[] {
    return [...this.model.loadPaths];
  }

  /**
   * Get current module name (for module introspection)
   */
  getCurrentModuleName(): string | undefined {
    return this.model.currentModuleName;
  }

  /**
   * Update viewport to ensure cursor is visible
   * This method is now used by React components to manage viewport
   */
  updateViewport(): void {
    // This method is kept for compatibility with React components
    // The actual viewport management is now handled by BufferView component
  }

  /**
   * Subscribe to editor state changes. The listener is invoked after
   * handleKey mutates state, so an attached frontend (e.g. the embedded
   * SteepFrontend in main.ts) can re-render in response to socket-driven
   * input (`tmaxclient --keys`) that bypasses its own stdin. Returns an
   * unsubscribe function.
   */
  onStateChange(listener: () => void): () => void {
    this.stateChangeListeners.push(listener);
    return () => {
      this.stateChangeListeners = this.stateChangeListeners.filter(l => l !== listener);
    };
  }

  /** Notify subscribers that editor state changed (called at end of handleKey). */
  private notifyStateChange(): void {
    for (const listener of this.stateChangeListeners) {
      try { listener(); } catch { /* a frontend listener must not break input */ }
    }
  }

  // ── Functional core bridge (CHORE-39) ───────────────────────────────
  // The editor's deterministic state lives in `this.model` (EditorModel).
  // `applyUpdate` dispatches a Msg through the pure `update` reducer, commits
  // the result, enqueues any returned Cmds (via the command-runtime
  // collaborator), and fires state-change listeners exactly once for that
  // committed change. The drain runs queued Cmds asynchronously and feeds
  // follow-up Msgs back through `applyUpdate` (CHORE-44 Change 3: the queue,
  // drain loop, ownership waiters, and outcome classification live in
  // `command-runtime.ts`; the methods below are one-line facades so the
  // public/private prototype inventory is unchanged).

  /** Canonical typed read access to the editor model. */
  getModel(): EditorModel {
    return this.model;
  }

  /**
   * Commit a fresh model produced by a State-monad computation (CHORE-39
   * Phase 4). Used by API primitives that run `State<EditorModel, A>` against
   * the live model via `runModel`.
   */
  applyModel(model: EditorModel): void {
    this.model = model;
  }

  /** Typed access to the terminal (used by handlers). */
  getTerminal(): TerminalIO {
    return this.terminal;
  }

  /**
   * Dispatch a Msg through the pure reducer, commit the resulting model,
   * enqueue any returned Cmds (via {@link enqueueCmd}, so the live effect
   * layer is the single ingress to the drain), and fire state-change
   * listeners once. Returns the committed model synchronously.
   */
  applyUpdate(msg: Msg): EditorModel {
    const result = update(this.model, msg);
    this.model = result.model;
    for (const cmd of result.cmds) this.enqueueCmd(cmd);
    this.notifyStateChange();
    return this.model;
  }

  /** Enqueue a Cmd directly (e.g. from a handler) and kick the drain. */
  enqueueCmd(cmd: Cmd): void {
    this.commandRuntime.enqueueCmd(cmd);
  }

  /**
   * Register an ownership waiter so a public method can `await` the drain's
   * settlement for `commandId`. Must be called BEFORE dispatching the
   * initiating Msg so the waiter is present when the drain settles it.
   */
  private trackCommand(commandId: string): Promise<CommandOutcome> {
    return this.commandRuntime.trackCommand(commandId);
  }

  /**
   * Map a settled Cmd's `runCmd` result to the outcome the awaiting owner
   * sees. CHORE-44 Change 3: the classification algorithm lives in the
   * command-runtime collaborator; this is a one-line facade.
   */
  private classifyCommand(result: Either<AppError, readonly Msg[]>): CommandOutcome {
    return this.commandRuntime.classifyCommand(result);
  }

  /** Drain queued Cmds sequentially; follow-up Msgs commit via applyUpdate. */
  private async drainCommands(): Promise<void> {
    await this.commandRuntime.drainCommands();
  }

  /** The EditorRuntime capability surface used by Cmd runners. */
  getRuntime(): EditorRuntime {
    const self = this;
    return {
      evalTlisp: (expr: string): Either<AppError, TLispValue> => {
        try {
          return Either.right<TLispValue, AppError>(self.executeCommand(expr) as TLispValue);
        } catch (error) {
          return Either.left<AppError, TLispValue>(self.toAppError(error));
        }
      },
      evalTlispAsync: async (expr: string): Promise<Either<AppError, TLispValue>> => {
        try {
          const value = await self.executeCommandAsync(expr);
          return Either.right<TLispValue, AppError>(value as TLispValue);
        } catch (error) {
          return Either.left<AppError, TLispValue>(self.toAppError(error));
        }
      },
      readFile: async (path: string): Promise<Either<AppError, string>> => {
        try {
          const content = await self.filesystem.readFile(path);
          return Either.right<string, AppError>(content);
        } catch (error) {
          return Either.left<AppError, string>(self.toAppError(error));
        }
      },
      writeFile: async (path: string, content: string): Promise<Either<AppError, void>> => {
        try {
          await self.filesystem.writeFile(path, content);
          return Either.right<void, AppError>(undefined);
        } catch (error) {
          return Either.left<AppError, void>(self.toAppError(error));
        }
      },
      logMessage: (message, level) => { self.logMessage(message, level); },
      logProgram: (_category, entry) => { self.logMessage(entry.text); },
      toAppError: (error: unknown) => self.toAppError(error),
    };
  }

  /** Coerce a thrown value into a typed AppError. */
  private toAppError(error: unknown): AppError {
    if (error && typeof error === "object" && "type" in error && typeof (error as { type?: unknown }).type === "string") {
      return error as AppError;
    }
    return createValidationError("ConstraintViolation", error instanceof Error ? error.message : String(error));
  }

  /**
   * Get editor state for React components
   */
  getEditorState(): EditorState {
    const modeState = this.getCurrentModeState();
    // modelToEditorState clones mutable collections so callers cannot mutate
    // internal model state through retained references.
    const base = modelToEditorState(this.model);
    // #201 (BUG-84): in terminal mode the frame renders the PTY's screen, not
    // the buffer — attach the active terminal's lines + cursor (the
    // render wiring captureTerminalFrame always expected but nothing fed).
    if (base.mode === "terminal") {
      const tm = this.shellTerminals();
      const id = this.activeTerminalId();
      const term = tm && id ? tm.get(id) : undefined;
      if (tm && id && term) {
        // #202: styled lines — colors flow to every render path.
        (base as unknown as { terminalLines?: string[] }).terminalLines = tm.getVisibleStyledLines(id);
        (base as unknown as { terminalCursor?: { row: number; col: number } }).terminalCursor =
          { row: term.screen.cursor.row, col: term.screen.cursor.col };
      }
    }
    return {
      ...base,
      cursorFocus: this.model.cursorFocus ?? 'buffer',
      // SPEC-423: the ranges of the buffer marked with a face, as spans for a frame.
      faceSpans: faceSpansOf(base.currentBuffer),
      // SPEC-421: the selection of the visual mode, for a frame: only while the mode is visual,
      // and as a copy (the state must not hand out the live selection).
      visualSelection: base.mode === "visual" ? selectionForFrame(this.getSelection()) : undefined,
      currentMajorMode: modeState.majorMode,
      activeMinorModes: [...modeState.activeMinorModes],
      activeMinorModeLighters: modeState.activeMinorModes
        .map((m) => this.minorModeRegistry.get(m)?.lighter ?? "")
        .filter((l) => l !== ""),
      // #334 audit: each split pane wraps according to the buffer IT
      // displays — snapshot the per-window derivation (mode state of the
      // window's buffer, globalized modes merged) so the render layer never
      // applies the focused buffer's wrap to other panes.
      windowWrap: this.computeWindowWrap(),
      minibufferState: cloneJsonValue(this.model.minibufferState),
      minibufferView: this.model.minibufferView ? structuredClone(this.model.minibufferView) : undefined,
    };
  }

  /** #334 audit: windowId → wrap derivation for THAT window's buffer. */
  private computeWindowWrap(): Record<string, boolean> | undefined {
    const windows = this.model.windows;
    if (!windows || windows.length <= 1) return undefined;
    const out: Record<string, boolean> = {};
    for (const win of windows) {
      const name = win.bufferName ?? this.findBufferName(win.buffer);
      const filename = name !== undefined ? this.bufferMetadata.get(name)?.filename : undefined;
      // #334 audit r2: filename, else the buffer's NAME (identity) — never
      // a shared *scratch* bucket for filename-less buffers.
      const key = filename ?? name ?? "*scratch*";
      const state = getOrCreateModeState(this.bufferModeStates, key);
      const merged = applyGlobalMinorModes(state, this.globalizedMinorModes);
      out[win.id] = wrapModesActive(merged.activeMinorModes);
    }
    return out;
  }

  /**
   * Set editor state from React components
   */
  setEditorState(newState: EditorState): void {
    const previousBufferKey = this.getCurrentBufferKey();
    // #334 audit r2: same identity rule as getCurrentBufferKey — filename,
    // else the buffer's name (never a shared *scratch* bucket).
    const nextBufferKey = newState.currentFilename
      ?? this.findBufferName(newState.currentBuffer)
      ?? "*scratch*";
    const hasExistingModeState = this.bufferModeStates.has(nextBufferKey);

    // Bulk ingress of caller-owned EditorState. Routed as one
    // SetEditorStateExternal dispatch whose reducer just spreads the patch
    // (no defensive cloning beyond the explicit minibuffer clones below),
    // preserving the prior line-by-line direct-commit semantics.
    const currentBufferName = this.findBufferName(newState.currentBuffer);
    this.applyUpdate({
      type: "SetEditorStateExternal",
      patch: {
        currentBuffer: newState.currentBuffer,
        cursorPosition: newState.cursorPosition,
        mode: newState.mode,
        statusMessage: newState.statusMessage,
        viewportTop: newState.viewportTop,
        viewportLeft: newState.viewportLeft ?? 0,
        config: newState.config,
        currentFilename: newState.currentFilename,
        commandLine: newState.commandLine ?? this.model.commandLine,
        mxCommand: newState.mxCommand ?? this.model.mxCommand,
        minibufferState: cloneJsonValue(newState.minibufferState),
        minibufferView: newState.minibufferView ? structuredClone(newState.minibufferView) : undefined,
        cursorFocus: newState.cursorFocus ?? this.model.cursorFocus,
      },
    });
    if (currentBufferName && newState.currentFilename !== undefined) {
      this.updateBufferMetadata(currentBufferName, { filename: newState.currentFilename });
    }
    if (newState.buffers && newState.buffers !== this.buffers) {
      this.buffers.clear();
      for (const [name, buffer] of newState.buffers.entries()) {
        this.buffers.set(name, buffer as TextBufferImpl);
      }
    }
    // Sync-back bridge: model.buffers must reference the shared this.buffers
    // map so this.buffers mutations stay visible to the model. SetBuffers would
    // copy (new Map) and desync the two.
    this.model = { ...this.model, buffers: this.buffers };
    if (newState.currentMajorMode || newState.activeMinorModes || newState.activeMinorModeLighters) {
      if (previousBufferKey !== nextBufferKey && hasExistingModeState) {
        return;
      }
      const modeState = this.getCurrentModeState();
      if (newState.currentMajorMode) modeState.majorMode = newState.currentMajorMode;
      if (newState.activeMinorModes) {
        modeState.activeMinorModes = [...newState.activeMinorModes];
        modeState.minorModeActivationOrder = [...newState.activeMinorModes];
      }
    }
  }

  findBufferName(buffer: TextBuffer | undefined): string | undefined {
    if (!buffer) return undefined;
    for (const [name, candidate] of this.buffers) {
      if (candidate === buffer) return name;
    }
    return undefined;
  }

  clearModifiedFlags(): void {
    for (const [name, meta] of this.bufferMetadata.entries()) {
      if (meta.modified) {
        this.bufferMetadata.set(name, { ...meta, modified: false });
      }
    }
  }

  markBuffersModified(names: string[]): void {
    for (const name of names) {
      this.updateBufferMetadata(name, { modified: true });
    }
    const currentName = this.findBufferName(this.model.currentBuffer);
    if (currentName && names.includes(currentName)) {
      this.applyUpdate({ type: "SetBufferModified", modified: true });
    }
  }

  private updateBufferMetadata(
    name: string,
    update: Partial<{ filename?: string; modified: boolean; recency: number }>,
  ): void {
    const current = this.bufferMetadata.get(name) ?? { modified: false, recency: this.bufferRecency++ };
    this.bufferMetadata.set(name, { ...current, ...update });
  }

  private touchBuffer(name: string): void {
    this.updateBufferMetadata(name, { recency: this.bufferRecency++ });
  }

  private getCurrentBufferModified(): boolean {
    const name = this.findBufferName(this.model.currentBuffer);
    return name ? this.bufferMetadata.get(name)?.modified ?? false : false;
  }

  private setCurrentBufferModified(modified: boolean): void {
    const name = this.findBufferName(this.model.currentBuffer);
    if (name) this.updateBufferMetadata(name, { modified });
    this.applyUpdate({ type: "SetBufferModified", modified });
  }

  private getModeStateForBufferName(name: string): BufferModeState {
    return getOrCreateModeState(this.bufferModeStates, this.bufferMetadata.get(name)?.filename ?? name);
  }

  private minibufferViewFromTlisp(value: TLispValue): MinibufferRenderView {
    if (value.type !== "hashmap") throw new Error("minibuffer view must be a hashmap");
    const map = value.value as Map<string, TLispValue>;
    const stringValue = (key: string): string => {
      const entry = map.get(key);
      return entry?.type === "string" ? entry.value as string : "";
    };
    const rowsValue = map.get("rows");
    const rows = rowsValue?.type === "list"
      ? (rowsValue.value as TLispValue[]).flatMap(row => {
        if (row.type !== "hashmap") return [];
        const rowMap = row.value as Map<string, TLispValue>;
        const segmentsValue = rowMap.get("segments");
        const segments = segmentsValue?.type === "list"
          ? (segmentsValue.value as TLispValue[]).flatMap(segment => {
            if (segment.type !== "hashmap") return [];
            const segmentMap = segment.value as Map<string, TLispValue>;
            const text = segmentMap.get("text");
            const face = segmentMap.get("face");
            if (text?.type !== "string") return [];
            return [{
              text: text.value as string,
              ...(face?.type === "string" ? { face: face.value as string } : {}),
            }];
          })
          : [];
        return [{
          selected: rowMap.get("selected")?.type === "boolean" && rowMap.get("selected")?.value === true,
          segments,
        }];
      })
      : [];
    const inputPoint = map.get("input-point");
    return {
      prompt: stringValue("prompt"),
      input: stringValue("input"),
      inputPoint: inputPoint?.type === "number" ? inputPoint.value as number : stringValue("input").length,
      rows,
      message: stringValue("message"),
    };
  }

  /**
   * Update terminal size - called when terminal dimensions change
   * @param width - New terminal width
   * @param height - New terminal height
   */
  updateTerminalSize(width: number, height: number): void {
    // Check if terminal has updateSize method (InkTerminalIO does)
    const terminalIO = this.terminal as { updateSize?: (width: number, height: number) => void };
    if (typeof terminalIO.updateSize === 'function') {
      terminalIO.updateSize(width, height);
    }
    // #201 (BUG-84): keep the active shell-mode PTY in lockstep with the
    // editor's terminal (claude/codex redraw for the new size).
    if (this.model.mode === "terminal") {
      const tm = this.shellTerminals();
      const id = this.activeTerminalId();
      if (tm && id) tm.resize(id, width, Math.max(1, height - 1));
    }
  }

  /**
   * Start the editor
   * Note: In React UI mode, this method is used for initialization only
   * The main event loop is handled by React components
   */
  async start(): Promise<void> {
    // Idempotent: if the server already initialized (core bindings loaded),
    // just flip the running flag — don't re-evaluate init files/macros, which
    // would overwrite the editor's state (BUG-58: :w didn't save because
    // editor.start() re-ran loadInitFile/loadSavedMacros after the server
    // had already set up the file buffer).
    if (this.coreBindingsLoaded) {
      this.running = true;
      return;
    }
    this.running = true;

    // Load core bindings and user init file
    await this.ensureCoreBindingsLoaded();
    await this.loadInitFile(this.currentInitFile || undefined);

    // Load saved macros from ~/.config/tmax/macros.tlisp (US-2.4.2)
    await this.loadSavedMacros();

    // Create default buffer if no editable buffer is selected. The messages
    // buffer is created during logging and must not suppress scratch startup.
    if (!this.model.currentBuffer) {
      this.createBuffer("*scratch*", TextBufferImpl.SPLASH_TEXT);
    }
  }

  /**
   * Show the splash screen in *scratch* if it exists, is empty, AND is the
   * current buffer (no file was opened). Called by the daemon after all init.
   */
  showSplashIfEmpty(): void {
    // Only show splash if *scratch* is the current buffer — don't hijack
    // a file the user explicitly opened, and don't clobber a restored
    // name-only buffer (no filename) that owns the current window (BUG-65:
    // after a daemon restart a window can hold a durable buffer like
    // durable.ts; currentFilename is unset so the file guard alone misses it).
    if (this.model.currentFilename) return;
    const currentWindow = this.model.windows?.[this.model.currentWindowIndex ?? 0];
    if (currentWindow && currentWindow.bufferName !== "*scratch*") return;
    const scratch = this.buffers.get("*scratch*");
    if (scratch) {
      const content = scratch.getContent();
      if (Either.isRight(content) && content.right === "") {
        this.createBuffer("*scratch*", TextBufferImpl.SPLASH_TEXT);
        // BUG-76: make the splash read-only so the user can't accidentally edit it.
        // Cleared on first keystroke (insert-handler + normal-handler clear it
        // via buffer-set-read-only nil + buffer-delete-range before processing the key).
        this.interpreter.execute("(buffer-set-read-only t)");
      }
    }
  }

  /**
   * Stop the editor
   */
  stop(): void {
    this.running = false;
    // The editor owns the which-key timer, so stopping an instance must
    // release it even when callers do not use the richer test fixture handle.
    // deactivate() is idempotent and only clears this editor's timer.
    this.whichKeyHandle.deactivate();
  }

  /**
   * Get current editor state (for testing)
   */
  getState(): EditorState {
    return this.getEditorState();
  }

  /**
   * Return factual metadata for every live buffer.
   */
  getBufferDetails(): Array<{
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
  }> {
    const currentName = this.findBufferName(this.model.currentBuffer);
    return Array.from(this.buffers.entries()).map(([name, buffer]) => {
      const content = buffer.getContent();
      const text = Either.isRight(content) ? content.right : "";
      const lineCount = buffer.getLineCount();
      const metadata = this.bufferMetadata.get(name) ?? { modified: false, recency: 0 };
      return {
        name,
        content: text,
        ...(metadata.filename ? { filename: metadata.filename } : {}),
        majorMode: this.getModeStateForBufferName(name).majorMode,
        modified: metadata.modified,
        characters: text.length,
        lines: Either.isRight(lineCount) ? lineCount.right : 0,
        current: name === currentName,
        special: name.startsWith("*") && name.endsWith("*"),
        recency: metadata.recency,
      };
    });
  }

  /**
   * SPEC-071: Editor-owned buffer-kill callback threaded into the
   * `buffer-kill` T-Lisp primitive via {@link EditorAPIContext.killBuffer}.
   * Mirrors the kill-buffer RPC case at src/server/rpc/handlers/editing.ts:
   * removes the buffer from `this.buffers` + `this.bufferMetadata`, switches
   * the current buffer to a recency-correct survivor (most-recent OTHER buffer,
   * or *scratch* when none remain / only special buffers survive), and applies
   * the editor state update. Returns the killed name, or null if NAME is not a
   * live buffer.
   *
   * The primitive's local fallback handles the no-Editor unit-test path; this
   * method is the live editor path.
   */
  killBuffer(name: string): string | null {
    if (!this.buffers.has(name)) return null;
    // SPEC-420: the buffer in the window before the kill, by name (records
    // can hold stale TextBuffer instances).
    const shownBefore = this.findBufferName(this.model.currentBuffer);
    // #334 audit r3: the killed buffer's mode state dies with it (keyed by
    // its filename, else its name) — no stale state for a future buffer
    // that reuses the key.
    this.migrateModeState(this.bufferMetadata.get(name)?.filename ?? name, undefined);
    this.buffers.delete(name);
    this.bufferMetadata.delete(name);

    // Pick a recency-correct survivor: the most-recently-used OTHER buffer.
    // Prefer non-special buffers; fall back to *scratch*. If only special
    // buffers remain, use the most-recent special. If nothing remains, leave
    // current buffer as-is (the model still points at the deleted buffer's
    // reference; the primitive's caller can switch to *scratch* explicitly).
    const survivor = this.pickKillSurvivor(name);
    if (survivor) {
      const buf = this.buffers.get(survivor);
      if (buf) {
        this.applyUpdate({ type: "SetCurrentBuffer", buffer: buf });
        // SPEC-420: the survivor is another buffer in the window: its view
        // starts at its first line. A kill of a buffer that was not in the
        // window, whose survivor is the buffer shown, scrolls nothing.
        if (shownBefore !== survivor) this.viewToOrigin();
        const meta = this.bufferMetadata.get(survivor);
        if (meta?.filename) {
          this.applyUpdate({ type: "SetCurrentFilename", filename: meta.filename });
        } else {
          // #334 audit r3: a filename-less survivor must CLEAR the stale
          // filename — the mode-state key (getCurrentBufferKey) would
          // otherwise keep reading the KILLED file's state.
          this.applyUpdate({ type: "SetCurrentFilename", filename: undefined });
        }
        // #265: rebind the focused window record to the survivor — a focus
        // round-trip would otherwise resurrect the killed buffer (the
        // record-sync invariant, ADR-0278).
        this.rebindFocusedWindowRecord(buf, survivor);
      }
    }
    return name;
  }

  /**
   * Rebind the focused window's record to the given buffer (#262 record-sync
   * invariant: every model-buffer mutation must rebind the focused record, or
   * a later focus switch restores a stale binding and silently undoes the
   * mutation — e.g. resurrecting a killed buffer). Shared by killBuffer and
   * the tab-switch buffer callback; the `setCurrentBuffer` context method,
   * `switchBufferSilent`, and `createBuffer` keep their own (equivalent,
   * pre-existing) sync.
   */
  private rebindFocusedWindowRecord(buffer: TextBuffer, bufferName: string): void {
    const windows = this.model.windows;
    const idx = this.model.currentWindowIndex ?? 0;
    const currentWindow = windows?.[idx];
    if (windows && currentWindow) {
      const updated = [...windows];
      updated[idx] = { ...currentWindow, buffer, bufferName };
      this.applyUpdate({ type: "SetWindows", windows: updated });
    }
  }

  /**
   * Choose the survivor buffer after killing NAME. Prefers the most-recent
   * non-special buffer that is not NAME; falls back to *scratch* (creating it
   * if absent) when no usable buffer survives.
   */
  private pickKillSurvivor(killedName: string): string | undefined {
    const candidates = Array.from(this.buffers.entries())
      .filter(([n]) => n !== killedName)
      .map(([n, _b]) => ({ name: n, meta: this.bufferMetadata.get(n) }))
      .sort((a, b) => (b.meta?.recency ?? 0) - (a.meta?.recency ?? 0));
    const nonSpecial = candidates.find(c => !(c.name.startsWith("*") && c.name.endsWith("*")));
    if (nonSpecial) return nonSpecial.name;
    const scratch = candidates.find(c => c.name === "*scratch*");
    if (scratch) return scratch.name;
    // No survivor — recreate *scratch* so the editor is never bufferless.
    if (!this.buffers.has("*scratch*")) {
      const scratchBuf = TextBufferImpl.create("");
      this.buffers.set("*scratch*", scratchBuf);
      this.bufferMetadata.set("*scratch*", { modified: false, recency: this.bufferRecency++ });
    }
    return "*scratch*";
  }

  /**
   * SPEC-084: Editor-owned buffer-rename callback threaded into the
   * `buffer-rename` T-Lisp primitive. Re-keys `this.buffers` AND
   * `this.bufferMetadata` under NEW-NAME, preserving the filename/modified/
   * recency of the current buffer. Keeps the same TextBuffer object current
   * (no content change). Filename is intentionally NOT changed (rename is a
   * display-name change, not save-as). Returns NEW-NAME, or null when there is
   * no current buffer.
   */
  renameBuffer(newName: string): string | null {
    const current = this.model.currentBuffer;
    const oldName = this.findBufferName(current ?? undefined);
    if (!oldName || !current) return null;
    if (newName === oldName) return newName;
    // Re-key buffers map (insertion-order preserved by Map).
    this.buffers.delete(oldName);
    this.buffers.set(newName, current as TextBufferImpl);
    // Re-key bufferMetadata preserving {filename, modified, recency}.
    const meta = this.bufferMetadata.get(oldName);
    this.bufferMetadata.delete(oldName);
    this.bufferMetadata.set(newName, meta ?? { modified: false, recency: this.bufferRecency++ });
    // #334 audit r3: the mode-state key follows the rename (filename, else
    // the buffer name) — a renamed special buffer keeps its modes.
    this.migrateModeState(meta?.filename ?? oldName, meta?.filename ?? newName);
    return newName;
  }

  /**
   * SPEC-084: Editor-owned buffer-bury callback threaded into the
   * `buffer-bury` T-Lisp primitive. Demotes the named buffer's recency to the
   * minimum across all live buffers minus one, so it sinks in buffer-list /
   * switch-buffer ordering. Returns NAME, or null if NAME is not a live buffer.
   */
  buryBuffer(name: string): string | null {
    if (!this.buffers.has(name)) return null;
    let minRecency = Infinity;
    for (const meta of this.bufferMetadata.values()) {
      if (meta.recency < minRecency) minRecency = meta.recency;
    }
    if (!Number.isFinite(minRecency)) minRecency = 0;
    this.updateBufferMetadata(name, { recency: minRecency - 1 });
    return name;
  }

  /**
   * Switch to NAME as the current buffer WITHOUT bumping its recency — the
   * non-self-bumping switch path for deterministic buffer cycling (SPEC-087).
   * Mirrors `setCurrentBuffer`'s side effects (current buffer + filename + tab
   * + window sync) EXCEPT it does not call `touchBuffer`, so a
   * `next-buffer`/`previous-buffer` rotation does not perturb the recency order
   * it is iterating over. Returns NAME, or null if NAME is not a live buffer.
   */
  switchBufferSilent(name: string): string | null {
    const buffer = this.buffers.get(name);
    if (!buffer) return null;
    // SPEC-420: the buffer in the window before the switch, by name.
    const shownBefore = this.findBufferName(this.model.currentBuffer);
    if (this.model.tabs && this.model.tabs.length > 0) {
      const currentTabIndex = this.model.currentTabIndex ?? 0;
      const currentTab = this.model.tabs[currentTabIndex];
      if (currentTab && currentTab.label === this.model.currentFilename) {
        this.applyUpdate({
          type: "SetTabs",
          tabs: this.model.tabs.map((tab, index) =>
            index === currentTabIndex ? { ...tab, buffer, bufferName: name } : tab
          ),
        });
      }
    }
    const windows = this.model.windows;
    if (windows && windows.length > 0) {
      const currentWindow = windows[this.model.currentWindowIndex ?? 0];
      if (currentWindow) {
        currentWindow.buffer = buffer;
        currentWindow.bufferName = name;
      }
    }
    this.applyUpdate({ type: "SetCurrentBuffer", buffer });
    // SPEC-420: another buffer is in the window: its view starts at its first
    // line. The rotation may name the buffer already in the window (one
    // buffer, or a full turn): its scroll stays.
    if (shownBefore !== name) this.viewToOrigin();
    this.applyUpdate({ type: "SetCurrentFilename", filename: this.bufferMetadata.get(name)?.filename });
    return name;
  }

  /**
   * SPEC-420: another buffer is in the focused window. The top and the left
   * of the view belong to the buffer that was shown before (they are what its
   * keys and its commands left), and every renderer puts the cursor's line at
   * the top when the cursor is above the top it holds: kept, the next buffer
   * shows the cursor on its first row and the page follows each `j` and `k`.
   * So the buffer shown now starts at its first line and its first column.
   * The cursor is not touched: each door keeps or resets it as it did.
   *
   * A caller that can be asked for the buffer already in the window compares
   * the names (before and after) and calls this only for another buffer: the
   * scroll of a buffer is never lost by a switch that changes nothing.
   *
   * Only the model is written. The record of the focused window is older than
   * the model by design (it is written when the focus leaves, and a workspace
   * is written from the model for that window: `serializeWorkspace`).
   */
  private viewToOrigin(): void {
    this.applyUpdate({ type: "SetViewport", top: 0, left: 0 });
  }

  /**
   * Get T-Lisp interpreter (for testing)
   */
  getInterpreter(): TLispInterpreterImpl {
    return this.interpreter;
  }

  /**
   * Get the filesystem interface (for server/daemon use)
   */
  getFilesystem(): FileSystem {
    return this.filesystem;
  }

  /**
   * Look up a binding by name from the global environment chain.
   */
  lookupGlobalBinding(name: string): TLispValue | undefined {
    return this.interpreter.globalEnv.lookup(name);
  }

  /**
   * Get all visible global bindings (walking parent chain).
   */
  getAllGlobalBindings(): Map<string, TLispValue> {
    return this.collectVisibleGlobalBindings();
  }

  /**
   * Get names of all defined functions/macros in the global environment.
   */
  getGlobalFunctionNames(): string[] {
    const names: string[] = [];
    for (const [name, value] of this.collectVisibleGlobalBindings()) {
      if (value.type === 'function' || value.type === 'macro') {
        names.push(name);
      }
    }
    return names.sort();
  }

  /**
   * Get all variables (using *name* convention) from the global environment.
   */
  getGlobalVariables(): Record<string, any> {
    const variables: Record<string, any> = {};
    for (const [name, value] of this.collectVisibleGlobalBindings()) {
      if (name.startsWith('*') && name.endsWith('*')) {
        // Use the same JSON conversion the server uses
        // We return raw TLispValues; caller converts as needed
        variables[name] = value;
      }
    }
    return variables;
  }

  /**
   * Ensure core bindings are loaded (for server/daemon use).
   */
  async ensureCoreBindingsLoadedPublic(): Promise<void> {
    await this.ensureCoreBindingsLoaded();
  }

  /**
   * Load init file (for server/daemon use).
   */
  async loadInitFilePublic(initFilePath?: string): Promise<void> {
    await this.loadInitFile(initFilePath);
  }

  /**
   * Get the message log (for server/daemon use).
   */
  getMessageLog(): ViewBoundLog {
    return this.logging.getMessageLog();
  }

  /** Accessor for the unified Log store (SPEC-055). Used by the daemon query
   *  path for category/view/level filtering across all categories. */
  getUnifiedLog(): Log {
    return this.logging.getUnifiedLog();
  }

  /**
   * Get key mappings (for testing)
   */
  getKeyMappings(): Map<string, KeyMapping[]> {
    return this.keyMappings;
  }

  /**
   * Get which-key handle (for per-instance state)
   */
  getWhichKeyHandle(): WhichKeyHandle {
    return this.whichKeyHandle;
  }

  /**
   * Check if editor is running
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * Get current editor mode
   */
  getMode(): string {
    return this.model.mode;
  }

  /**
   * Get current count prefix
   * @returns Current count (0 if no count active)
   */
  getCount(): number {
    return this.model.countPrefix;
  }

  /**
   * Set count prefix value
   * @param count - Count value to set
   */
  setCount(count: number): void {
    this.model = { ...this.model, countPrefix: Math.max(0, count) };
  }

  /**
   * Reset count prefix to 0
   */
  resetCount(): void {
    this.model = { ...this.model, countPrefix: 0 };
  }

  /**
   * Check if count is active (greater than 0)
   * @returns true if count is active
   */
  isCountActive(): boolean {
    return this.model.countPrefix > 0;
  }

  /**
   * Consume and return the current count, then reset
   * @returns Current count (defaults to 1 if no count set)
   */
  consumeCount(): number {
    const count = this.model.countPrefix > 0 ? this.model.countPrefix : 1;
    this.model = { ...this.model, countPrefix: 0 };
    return count;
  }

  /**
   * Get current visual selection
   * @returns Visual selection or null if not in visual mode
   */
  getSelection(): any {
    return this.session.visual.get();
  }

  /**
   * Clear visual selection and exit visual mode
   */
  clearSelection(): void {
    this.session.visual.clear();
    this.applyUpdate({ type: "SetMode", mode: "normal" });
  }

  /**
   * Auto-detect and activate major mode based on filename (SPEC-035)
   */
  activateMajorModeForFile(filename: string): void {
    try {
      this.applyUpdate({ type: "SetCurrentFilename", filename });
      this.executeCommand("(major-mode-auto-detect)");
    } catch (_) {
      // No mode matched — keep fundamental mode
    }
  }

  /**
   * Recompute syntax highlight spans for visible viewport (SPEC-035).
   *
   * NOTE: As of the BUG-15 audit, `state.highlightSpans` has no production
   * consumer — the TUI client computes its own spans via `computeHighlightSpans`
   * in `src/client/tui-client.ts:62-64`. This method is kept correct for any
   * future consumer; whether to delete it as dead code is an open question
   * deferred to RFC-019 Tier 1.6 (daemon-side span caching).
   */
  recomputeHighlights(): void {
    if (!this.model.currentBuffer) {
      this.applyUpdate({ type: "SetHighlightSpans", spans: undefined });
      return;
    }

    try {
      const contentResult = this.model.currentBuffer.getContent();
      if (Either.isLeft(contentResult)) {
        this.applyUpdate({ type: "SetHighlightSpans", spans: undefined });
        return;
      }

      const lines = contentResult.right.split('\n');
      const startLine = this.model.viewportTop;
      // The daemon does not know the client's terminal height (the TUI client
      // computes its own spans), so fall back to a sensible default line count.
      // Previously this used `config.tabSize` (default 4) which is unrelated to
      // viewport height and caused the wrong window to be tokenized.
      const endLine = Math.min(startLine + HIGHLIGHT_RECOMPUTE_VIEWPORT_LINES, lines.length);

      // Use the T-Lisp API to highlight visible lines
      const spans: HighlightSpan[][] = [];
      for (let i = startLine; i < endLine; i++) {
        try {
          const result = this.executeCommand(`(syntax-highlight-line ${i})`) as { type: string; value: unknown } | null | undefined;
          if (result && typeof result === 'object' && result.type === 'list') {
            spans.push(result.value as HighlightSpan[]);
          } else {
            spans.push([]);
          }
        } catch (_) {
          spans.push([]);
        }
      }
      this.applyUpdate({ type: "SetHighlightSpans", spans: spans.length > 0 ? spans : undefined });
    } catch (_) {
      this.applyUpdate({ type: "SetHighlightSpans", spans: undefined });
    }
  }
}
