/**
 * @file tlisp-api.ts
 * @description T-Lisp editor API functions that bridge TypeScript core with T-Lisp extensibility.
 *
 * CHORE-44 Change 7: the API inventory is now composed declaratively through
 * {@link registerContributions}. Each `create*Ops` factory + each group of
 * inline primitives becomes one {@link EditorAPIContribution} whose `factory`
 * closure derives its dependencies from the single typed
 * {@link EditorAPIContext}. Duplicate primitive names across contributions
 * return a deterministic typed `AppError` naming both contributions
 * (AC7.2); there are no `for (const [k,v] of X.entries()) api.set(k,v)`
 * copy loops (AC7.3) and AST/navigation share the same `ctx.caches` (AC7.4).
 */

import type { TLispValue, TLispFunctionImpl } from "../tlisp/types.ts";
import { createNil, createNumber, createString, createBoolean, createList } from "../tlisp/values.ts";
import { renameSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { dirname, resolve } from "node:path";
import type { TextBuffer } from "../core/contracts/buffer.ts";
import { TextBufferImpl } from "../core/buffer.ts";
import { Either } from "../utils/task-either.ts";
import { capTail } from "./log-entry.ts";
import { getOrCreateModeState, applyGlobalMinorModes, type BufferModeState } from "./mode-state.ts";
import type { WikiDisplayGate } from "../frontend/render/wiki-display.ts";
import type { LogCategory, LogView } from "./log-entry.ts";
import type { LogLevel } from "./message-log.ts";
import { stateUtils } from "../utils/state.ts";
import { type EditorModel } from "./functional/model.ts";
import type { Msg } from "./functional/messages.ts";
import { runModel, type EditorModelAccess } from "./api/state-context.ts";
import { createValidationError, AppError } from "../error/types.ts";
import { registerContributions, type EditorAPIContribution } from "./api/registry.ts";
import { createBufferOps } from "./api/buffer-ops.ts";
import { readonlyBuffers } from "./api/buffer-readonly.ts";
import { createConfirmationOps } from "./api/confirmation-ops.ts";
import { createCursorOps } from "./api/cursor-ops.ts";
import { createModeOps } from "./api/mode-ops.ts";
import { createFileOps, expandHomePath } from "./api/file-ops.ts";
import { createBindingsOps } from "./api/bindings-ops.ts";
import { createWordOps } from "./api/word-ops.ts";
import { createLineOps } from "./api/line-ops.ts";
import { createDeleteOps } from "./api/delete-ops.ts";
import { createSearchOps } from "./api/search-ops.ts";
import { createYankOps } from "./api/yank-ops.ts";
import { createChangeOps } from "./api/change-ops.ts";
import { createUndoRedoOps } from "./api/undo-redo-ops.ts";
import { createCountOps } from "./api/count-ops.ts";
import { createVisualOps } from "./api/visual-ops.ts";
import { createFlashOps } from "./api/flash-ops.ts";
import { createFaceOps } from "./api/face-ops.ts";
import { createGrepOps } from "./api/grep-ops.ts";
import { createGhostOps } from "./api/ghost-ops.ts";
import { createTextObjectsOps } from "./api/text-objects-ops.ts";
import { createJumpOps } from "./api/jump-ops.ts";
import { createKillRingOps } from "./api/kill-ring.ts";
import { createYankPopOps } from "./api/yank-pop-ops.ts";
import { createEvilIntegrationOps } from "./api/evil-integration.ts";
import { createClipboardOps } from "./api/clipboard-ops.ts";
import { createLSPDiagnosticsOps } from "./api/lsp-diagnostics.ts";
import { createPluginOps } from "./api/plugin-ops.ts";
import { createDocumentationOps } from "./api/documentation.ts";
import { createHookOps, HookRegistry } from "./api/hook-ops.ts";
import { createSyntaxOps } from "./api/syntax-ops.ts";
import { createReplaceOps, translateReplacement } from "./api/replace-ops.ts";
import { createIndentOps } from "./api/indent-ops.ts";
import { createMajorModeOps } from "./api/major-mode-ops.ts";
import { createDiredOps } from "./api/dired-ops.ts";
import { createRawLoadOps } from "./api/load-ops.ts";
import { createMinorModeOps } from "./api/minor-mode-ops.ts";
import { createModuleOps } from "./api/module-ops.ts";
import { ModuleRegistry } from "../tlisp/module-registry.ts";
import { createAstOps } from "./api/ast-ops.ts";
import { createNavigationOps } from "./api/navigation-ops.ts";
import type { EditorAPIContext } from "./runtime/editor-api-context.ts";
import { foldToggle, foldOpen, foldClose, foldCloseAll, foldOpenAll, foldByLevel, foldIsCollapsed, foldGetRanges, findHeadingRanges } from "./api/fold-ops.ts";
import { createBrowseUrlOps, tsOpenExternalOutcome, type BrowseUrlPrimitiveDeps } from "./api/browse-url-ops.ts";
import { createCommentOps } from "./api/comment-ops.ts";
import { createEvalOps } from "./api/eval-ops.ts";
import { createCaseOps } from "./api/case-ops.ts";
import { createOccurOps } from "./api/occur-ops.ts";
import { createProjectOps } from "./api/project-ops.ts";
import { createShellOps } from "./api/shell-ops.ts";
import { TerminalManager } from "../core/terminal-manager.ts";
import { createComintOps, ComintManager } from "./api/comint-ops.ts";
import { createSnippetOps, SnippetManager } from "./api/snippet-ops.ts";
import { reportCallbackResult } from "./error-report.ts";

/** #308 (valve r2): signal name → the PLATFORM's number (macOS
 *  SIGUSR1 is 30, Linux 10 — a hardcoded table lied per-platform)
 *  for the 128+N exit-code synthesis. An unknown name → 128 (no
 *  invented signal). */
const signalNum = (name: string): number =>
  ((osConstants.signals as Record<string, number>)[name] ?? 0);

/**
 * T-Lisp function implementation that returns Either for error handling
 */
export type TLispFunctionWithEither = (args: TLispValue[]) => Either<AppError, TLispValue>;

/**
 * Editor operations that can be called from T-Lisp
 */
export interface EditorOperations {
  saveFile: () => Promise<void>;
  openFile: (filename: string) => Promise<void>;
}


/**
 * Create T-Lisp editor API functions.
 *
 * Composes the primitive inventory declaratively through
 * {@link registerContributions}. Each contribution derives its dependencies
 * from the single typed `ctx` (AC7.4 shares `ctx.caches`; AC7.5 constructs
 * deterministically with no shared state). On a cross-contribution duplicate
 * primitive the registry returns a typed `AppError` naming both
 * contributions — the API must be correctly composed at construction, so we
 * surface that as a thrown error at startup (AC7.2).
 *
 * @param ctx - typed editor API context (CHORE-44 Change 2: replaces the
 *              legacy editor-state bridge + compat projection + underscored
 *              hooks)
 * @returns Map of function names to implementations
 */
export function createEditorAPI(ctx: EditorAPIContext): Map<string, TLispFunctionImpl> {
  const result = registerContributions(ctx, buildEditorAPIContributions());
  if (Either.isLeft(result)) {
    // A duplicate primitive across contributions is a programmer error. Throw
    // at construction so the bug surfaces at startup rather than silently
    // overwriting a primitive. The message names both colliding contributions
    // + the duplicated primitive (AC7.2).
    throw new Error(result.left.message);
  }
  return result.right;
}

/**
 * Build the ordered list of editor API contributions.
 *
 * Order matches the pre-refactor `createEditorAPI` so any intentional
 * later-wins behaviour is preserved. The factories close over `ctx`
 * indirectly: each contribution's `factory(ctx)` closure extracts its own
 * arguments from `ctx` at call time, so two `createEditorAPI` calls with
 * distinct contexts share no state (AC7.5).
 *
 * Internal helper (`makeCursorLineWithFoldExpand`) is defined per-contribution
 * inside its factory because it depends on `ctx` members; it is not shared
 * across contributions.
 */
/** The read-only buffers of the editor of `ctx`: the generated ones that are always read-only, and every buffer `buffer-set-read-only` named. */
function readonlyBuffersOf(ctx: EditorAPIContext): Set<string> {
  const names = readonlyBuffers(ctx.access.getModel().session);
  for (const name of ['*Messages*', '*daemon*', '*Shell Output*', '*Async Output*', '*Tests*']) names.add(name);
  return names;
}

function buildEditorAPIContributions(): readonly EditorAPIContribution[] {
  return [
    // ── tmax runtime ───────────────────────────────────────────────────
    {
      name: "tmax-runtime",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const ops = new Map<string, TLispFunctionImpl>();
        // #318: the transient-timer interval lives in the FACTORY CLOSURE
        // (one per editor API instance — the factory runs per editor).
        let transientTimer: ReturnType<typeof setInterval> | undefined;
        // (client-launch-dir) — #298: the connected client's launch
        // directory (nil for embedded editors with no client). The daemon's
        // connect-frame handler records it; fikra threads resolve their
        // project root from the CLIENT'S working context, never the daemon
        // cwd.
        // #318: the transient-timer shell — a RAW timing primitive (start/
        // stop an interval; the tick body is T-Lisp's fikra-transient-tick
        // — the logic lives in T-Lisp, the timing in TS). 200ms cadence.
        ops.set("editor-transient-timer-start", (): Either<AppError, TLispValue> => {
          // #319: the tick carries the TS clock (ms) — the transient layer
          // stamps `now` per tick (elapsed renders at tick resolution; the
          // FIRST-event start uses editor-time-now directly for precision).
          const tickExpr = "(condition-case nil (progn (require-module fikra/transient) (fikra/transient/fikra-transient-tick (editor-time-now))) (error () nil))";
          // Prime the MODULE (require only — NOT a tick; the gate caught
          // the start bumping the revision once).
          ctx.evalTlisp?.("(condition-case nil (require-module fikra/transient) (error () nil))");
          if (transientTimer) return Either.right(createNil()); // already running
          transientTimer = setInterval(() => { reportCallbackResult(ctx.reportCallbackError, ctx.evalTlisp?.(tickExpr)); }, 200);
          return Either.right(createNil());
        });
        ops.set("editor-time-now", (): Either<AppError, TLispValue> =>
          Either.right(createNumber(Date.now())));
        ops.set("editor-transient-timer-stop", (): Either<AppError, TLispValue> => {
          if (transientTimer) {
            clearInterval(transientTimer);
            transientTimer = undefined;
          }
          return Either.right(createNil());
        });
        ops.set("client-launch-dir", (): Either<AppError, TLispValue> => {
          const dir = ctx.getClientLaunchDir?.();
          return Either.right(dir ? createString(dir) : createNil());
        });
        // (tmax-root) — the tmax installation root (round-34 L2 seam):
        // source mode resolves from this module's location (the
        // exec-target.ts pattern); a compiled binary exposes $bunfs
        // (callers extract embedded assets from there).
        ops.set("tmax-root", (): Either<AppError, TLispValue> =>
          Either.right(createString(
            import.meta.dir.startsWith("/$bunfs")
              ? "/$bunfs/root"
              : resolve(import.meta.dir, "../.."),
          )));
        // (tmax-mcp-bridge-path) — absolute path to the L2 confirmation
        // bridge the CLI spawns EXTERNALLY (round-34/35: $bunfs is virtual
        // — an out-of-process bun cannot read it, so compiled mode EXTRACTS
        // the embedded asset to ~/.cache/tmax/ once; source mode points at
        // the repo's bin/).
        ops.set("tmax-mcp-bridge-path", (): Either<AppError, TLispValue> => {
          try {
            if (import.meta.dir.startsWith("/$bunfs")) {
              const cacheDir = resolve(process.env.HOME ?? "~", ".cache", "tmax");
              mkdirSync(cacheDir, { recursive: true });
              const out = resolve(cacheDir, "tmax-mcp-confirmation.ts");
              if (!existsSync(out)) {
                const asset = readFileSync("/$bunfs/root/tmax-mcp-confirmation.ts", "utf8");
                writeFileSync(out, asset, { mode: 0o600 });
              }
              return Either.right(createString(out));
            }
            return Either.right(createString(resolve(import.meta.dir, "../../bin/tmax-mcp-confirmation.ts")));
          } catch (e) {
            return Either.left(createValidationError("FormatError", `tmax-mcp-bridge-path: ${e instanceof Error ? e.message : String(e)}`));
          }
        });
        return ops;
      },
    },
    // ── buffer ──────────────────────────────────────────────────────────
    {
      name: "buffer",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const modelAccess: EditorModelAccess = ctx.access;
        const getModel = (): EditorModel => ctx.access.getModel();
        const buffersMap = (): Map<string, TextBuffer> =>
          getModel().buffers as Map<string, TextBuffer>;
        // setCursorLine with auto-expand-fold semantics — defined here (inside
        // the buffer factory) because buffer-ops receives it as an argument.
        const setCursorLine = (line: number) => {
          ctx.setCursorLine(line);
          const current = getModel().foldRanges;
          if (current && current.size > 0) {
            for (const [foldStart, foldEnd] of current) {
              if (line > foldStart && line <= foldEnd) {
                const next = new Map(current);
                next.delete(foldStart);
                ctx.applyUpdate({ type: "SetFoldRanges", ranges: next });
                break;
              }
            }
          }
        };
        const bufferOps = createBufferOps(
          modelAccess,
          buffersMap(),
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          setCursorLine,
          (column) => { ctx.setCursorColumn(column); },
          (path: string) => { ctx.setCurrentFilename(path); },
          (modified: boolean) => ctx.setBufferModified?.(modified),
          // #341: the read-only buffers of THIS editor. Every operator factory reaches the same set (buffer-readonly.ts).
          readonlyBuffersOf(ctx),
          ctx.killBuffer,
          ctx.renameBuffer,
          ctx.buryBuffer,
          ctx.switchBufferSilent,
          ctx.associateBufferFilename,
        );
        // Alias: buffer-get-line → buffer-line. Pre-refactor this was
        // `api.set('buffer-get-line', api.get('buffer-line')!)` registered
        // AFTER the factories. Two names → one impl is a legitimate alias
        // and MUST live inside ONE contribution to avoid tripping cross-
        // contribution duplicate detection. Both names point at the SAME
        // `buffer-line` implementation returned by `createBufferOps`.
        const bufferLineImpl = bufferOps.get('buffer-line');
        if (bufferLineImpl) {
          bufferOps.set('buffer-get-line', bufferLineImpl);
        }
        return bufferOps;
      },
    },

    // ── cursor ──────────────────────────────────────────────────────────
    {
      name: "cursor",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const modelAccess: EditorModelAccess = ctx.access;
        const session = ctx.session;
        const getModel = (): EditorModel => ctx.access.getModel();
        const setCursorLine = (line: number) => {
          ctx.setCursorLine(line);
          const current = getModel().foldRanges;
          if (current && current.size > 0) {
            for (const [foldStart, foldEnd] of current) {
              if (line > foldStart && line <= foldEnd) {
                const next = new Map(current);
                next.delete(foldStart);
                ctx.applyUpdate({ type: "SetFoldRanges", ranges: next });
                break;
              }
            }
          }
        };
        const getModeViaState = (): EditorModel["mode"] =>
          runModel(modelAccess, stateUtils.getProperty<EditorModel, "mode">("mode"));
        // #333: scan-visible-column gates on the SAME effective mode state
        // the render path's EditorState carries (getCurrentModeState:
        // per-buffer state merged with globalized minor modes) — the raw
        // model fields miss globalized defaults like wiki-link-display, and
        // a gate that disagrees with the renderer would skip columns the
        // display never hid.
        const getWikiDisplayGate = (): WikiDisplayGate => {
          const getBMS = ctx.getBufferModeStates;
          const getKey = ctx.getCurrentBufferKey;
          const getGlobal = ctx.getGlobalizedMinorModes;
          if (getBMS && getKey && getGlobal) {
            // The context getter is loosely typed (Map<string, unknown>);
            // the editor supplies real BufferModeState maps.
            const states = getBMS() as Map<string, BufferModeState>;
            const state = applyGlobalMinorModes(getOrCreateModeState(states, getKey()), getGlobal());
            return {
              currentMajorMode: state.majorMode,
              activeMinorModes: state.activeMinorModes,
              currentFilename: getModel().currentFilename,
            };
          }
          return getModel();
        };
        return createCursorOps(
          modelAccess,
          setCursorLine,
          (column) => { ctx.setCursorColumn(column); },
          getModeViaState,
          () => {
            const selection = session.visual.get();
            if (selection) {
              const pos = getModel().cursorPosition;
              selection.end = { line: pos.line, column: pos.column };
            }
          },
          getWikiDisplayGate,
        );
      },
    },

    // ── mode ────────────────────────────────────────────────────────────
    {
      name: "mode",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const modelAccess: EditorModelAccess = ctx.access;
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createModeOps(
          modelAccess,
          () => getModel().statusMessage,
          (msg) => { write({ type: "SetStatusMessage", message: msg }); },
          () => getModel().commandLine,
          (cmd) => { write({ type: "SetCommandLine", value: cmd }); },
          (pressed) => { ctx.setSpacePressed(pressed); },
          () => getModel().cursorFocus ?? 'buffer',
          (focus) => { write({ type: "SetCursorFocus", focus }); },
        );
      },
    },

    // ── file ────────────────────────────────────────────────────────────
    {
      name: "file",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createFileOps(
          ctx.operations,
          (msg) => { write({ type: "SetStatusMessage", message: msg }); },
          undefined,
          ctx.access,
        );
      },
    },

    // ── search ──────────────────────────────────────────────────────────
    {
      name: "search",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        // searchOps is captured by the bindings contribution below (clearSearchHighlights
        // composes `search-clear-highlights` from the search factory). Each
        // contribution's factory is invoked independently by the registry, so
        // we re-derive searchOps here; bindings re-derives its own instance.
        return createSearchOps(
          ctx.access,
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          (message) => { write({ type: "SetStatusMessage", message }); },
          (ranges) => { write({ type: "SetSearchMatches", matches: ranges }); },
        );
      },
    },

    // ── bindings ────────────────────────────────────────────────────────
    {
      name: "bindings",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const modelAccess: EditorModelAccess = ctx.access;
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        // Re-derive searchOps exactly as the search contribution does so
        // clearSearchHighlights can call into `search-clear-highlights`.
        const searchOps = createSearchOps(
          modelAccess,
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          (message) => { write({ type: "SetStatusMessage", message }); },
          (ranges) => { write({ type: "SetSearchMatches", matches: ranges }); },
        );
        const clearSearchHighlights = () => {
          write({ type: "SetSearchMatches", matches: [] });
          const fn = searchOps.get("search-clear-highlights");
          if (fn) fn([]);
        };
        return createBindingsOps(
          modelAccess,
          () => ctx.operations,
          (msg) => { write({ type: "SetStatusMessage", message: msg }); },
          (cmd) => { write({ type: "SetCommandLine", value: cmd }); },
          () => getModel().mode,
          (mode) => { write({ type: "SetMode", mode }); },
          (focus) => { write({ type: "SetCursorFocus", focus }); },
          clearSearchHighlights,
          ctx.evalTlisp,
          (msg: string, level?: string) => { ctx.logMessage?.(msg, level); },
        );
      },
    },

    // ── word navigation ─────────────────────────────────────────────────
    {
      name: "word-nav",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const session = ctx.session;
        return createWordOps(
          ctx.access,
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          () => getModel().mode,
          () => {
            const selection = session.visual.get();
            if (selection) {
              const pos = getModel().cursorPosition;
              selection.end = { line: pos.line, column: pos.column };
            }
          },
        );
      },
    },

    // ── line navigation ─────────────────────────────────────────────────
    {
      name: "line-nav",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createLineOps(
          ctx.access,
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
        );
      },
    },

    // ── delete operator ─────────────────────────────────────────────────
    {
      name: "delete",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createDeleteOps(
          ctx.access,
          ctx.session,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
        );
      },
    },

    // ── yank operator ───────────────────────────────────────────────────
    {
      name: "yank",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createYankOps(
          ctx.access,
          ctx.session,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
        );
      },
    },

    // ── change operator ─────────────────────────────────────────────────
    {
      name: "change",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createChangeOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          (mode) => { write({ type: "SetMode", mode }); },
          ctx.session,
        );
      },
    },

    // ── undo/redo ───────────────────────────────────────────────────────
    {
      name: "undo-redo",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        const undoRedoOps = createUndoRedoOps(
          getModel().session.undoRedo,
          () => getModel().currentBuffer ?? null,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          () => getModel().cursorPosition.line,
          (line) => { ctx.setCursorLine(line); },
          () => getModel().cursorPosition.column,
          (column) => { ctx.setCursorColumn(column); },
          () => getModel().statusMessage,
          (msg) => { write({ type: "SetStatusMessage", message: msg }); },
        );
        return undoRedoOps.api;
      },
    },

    // ── visual mode ─────────────────────────────────────────────────────
    {
      name: "visual",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createVisualOps(
          ctx.access,
          ctx.session,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          (mode) => { write({ type: "SetMode", mode }); },
          (msg) => { write({ type: "SetStatusMessage", message: msg }); },
        );
      },
    },

    // ── text objects ────────────────────────────────────────────────────
    {
      name: "flash",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createFlashOps(write);
      },
    },

    // ── faces on a range of a buffer (SPEC-423) ────────────────────────
    {
      name: "faces",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> =>
        createFaceOps({
          getCurrentBuffer: () => ctx.access.getModel().currentBuffer ?? null,
          setCurrentBuffer: (buffer) => ctx.setCurrentBuffer(buffer),
        }),
    },

    // ── faces on a range of a buffer (SPEC-423) ────────────────────────
    {
      name: "faces",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> =>
        createFaceOps({
          getCurrentBuffer: () => ctx.access.getModel().currentBuffer ?? null,
          setCurrentBuffer: (buffer) => ctx.setCurrentBuffer(buffer),
        }),
    },

    // ── faces on a range of a buffer (SPEC-423) ────────────────────────
    {
      name: "faces",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> =>
        createFaceOps({
          getCurrentBuffer: () => ctx.access.getModel().currentBuffer ?? null,
          setCurrentBuffer: (buffer) => ctx.setCurrentBuffer(buffer),
        }),
    },

    // ── ghost text (RFC-029 §8.8) ──────────────────────────────────────
    {
      name: "ghost",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createGhostOps(write);
      },
    },

    // ── text objects (continued) ────────────────────────────────────────
    {
      name: "text-objects",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createTextObjectsOps(
          ctx.access,
          ctx.session,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (mode) => { write({ type: "SetMode", mode }); },
        );
      },
    },

    // ── jump ────────────────────────────────────────────────────────────
    {
      name: "jump",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createJumpOps(
          ctx.access,
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
          (top) => { write({ type: "SetViewportTop", top }); },
          () => ctx.terminal.getSize().height,
          (left: number) => { write({ type: "SetViewportLeft", left }); },
          () => ctx.terminal.getSize().width,
        );
      },
    },

    // ── kill ring ───────────────────────────────────────────────────────
    {
      name: "kill-ring",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createKillRingOps(ctx.session.killRing);
      },
    },

    // ── evil integration ────────────────────────────────────────────────
    {
      name: "evil-integration",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createEvilIntegrationOps(ctx.session.registers);
      },
    },

    // ── clipboard ───────────────────────────────────────────────────────
    {
      name: "clipboard",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createClipboardOps();
      },
    },

    // ── yank-pop ────────────────────────────────────────────────────────
    {
      name: "yank-pop",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createYankPopOps(
          ctx.access,
          ctx.session.yankPop,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
        );
      },
    },

    // ── lsp diagnostics ─────────────────────────────────────────────────
    {
      name: "lsp-diagnostics",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createLSPDiagnosticsOps(ctx.access);
      },
    },

    // ── plugin repository ──────────────────────────────────────────────
    {
      name: "plugin",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createPluginOps(
          ctx.filesystem,
          () => {
            const homeDir = process.env.HOME || '/tmp';
            return `${homeDir}/.config/tmax/tlpa`;
          },
        );
      },
    },

    // ── documentation ───────────────────────────────────────────────────
    {
      name: "documentation",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createDocumentationOps(null);
      },
    },

    // ── hooks ───────────────────────────────────────────────────────────
    {
      name: "hooks",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const hooks: HookRegistry = new Map();
        return createHookOps(hooks, (name: string) => {
          const fn = ctx.evalTlisp;
          return fn ? fn(`(${name})`) : Either.right(createNil());
        }, (value: TLispValue) => {
          if (value.type === "function") {
            const fn = value.value as TLispFunctionImpl;
            return fn([]);
          }
          if (value.type === "symbol") {
            const fn = ctx.evalTlisp;
            return fn ? fn(`(${value.value as string})`) : Either.right(createNil());
          }
          return Either.right(value);
        });
      },
    },

    // ── syntax highlighting ─────────────────────────────────────────────
    {
      name: "syntax",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        return createSyntaxOps(
          ctx.access,
          () => {
            const buf = getModel().currentBuffer;
            if (!buf) return 0;
            const result = buf.getLineCount();
            return Either.isLeft(result) ? 0 : result.right;
          },
          (line: number) => {
            const buf = getModel().currentBuffer;
            if (!buf) return '';
            const result = buf.getLine(line);
            return Either.isLeft(result) ? '' : result.right;
          },
        );
      },
    },

    // ── replace ─────────────────────────────────────────────────────────
    {
      name: "replace",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createReplaceOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (modified: boolean) => ctx.setBufferModified?.(modified),
        );
      },
    },

    // ── indent ──────────────────────────────────────────────────────────
    {
      name: "indent",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createIndentOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          () => 4,
        );
      },
    },

    // ── major mode ──────────────────────────────────────────────────────
    {
      name: "major-mode",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createMajorModeOps(
          ctx.access,
          (expr: string) => {
            const fn = ctx.evalTlisp;
            return fn ? fn(expr) : Either.right(createNil());
          },
          () => {
            const fn = ctx.getCurrentMajorMode;
            return fn ? fn() : "fundamental";
          },
          (mode: string) => {
            const fn = ctx.setCurrentMajorMode;
            if (fn) fn(mode);
          },
        );
      },
    },

    // ── dired ───────────────────────────────────────────────────────────
    {
      name: "dired",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const buffersMap = (): Map<string, TextBuffer> =>
          getModel().buffers as Map<string, TextBuffer>;
        return createDiredOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          buffersMap(),
        );
      },
    },

    // ── raw load ────────────────────────────────────────────────────────
    {
      name: "load",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createRawLoadOps(
          ctx.access,
          (expr: string) => {
            const fn = ctx.evalTlisp;
            return fn ? fn(expr) : Either.right(createNil());
          },
          async (_path: string) => false,
        );
      },
    },

    // ── module introspection ────────────────────────────────────────────
    {
      name: "module",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createModuleOps(
          ctx.access,
          () => {
            const fn = ctx.getModuleRegistry;
            return fn ? fn() : new ModuleRegistry();
          },
        );
      },
    },

    // ── minor mode ──────────────────────────────────────────────────────
    {
      name: "minor-mode",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createMinorModeOps(
          () => {
            const fn = ctx.getMinorModeRegistry;
            return fn ? fn() : new Map();
          },
          () => {
            const fn = ctx.getBufferModeStates;
            return fn ? fn() : new Map();
          },
          () => {
            const fn = ctx.getCurrentBufferKey;
            return fn ? fn() : "*scratch*";
          },
          () => {
            const fn = ctx.getGlobalizedMinorModes;
            return fn ? fn() : new Set<string>();
          },
          (expr: string) => {
            const fn = ctx.evalTlisp;
            return fn ? fn(expr) : Either.right(createNil());
          },
          {
            getConfig: () => getModel().config,
            setConfig: (config) => { write({ type: "SetConfig", config }); },
          },
          ctx.access,
        );
      },
    },

    // ── AST structural editing ──────────────────────────────────────────
    // CHORE-44 Change 1: one per-editor cache instance shared by ast +
    // navigation ops, so two concurrent editors do not share AST/parse caches
    // (AC1.4). AC7.4 is preserved by this contribution reading `ctx.caches`
    // (the SAME object the navigation contribution below reads).
    {
      name: "ast",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createAstOps({
          access: ctx.access,
          caches: ctx.caches,
          getBufferName: () => getModel().currentFilename ?? "*scratch*",
          getBufferText: () => {
            const buf = getModel().currentBuffer;
            if (!buf) return "";
            const content = buf.getContent();
            return Either.isLeft(content) ? "" : content.right;
          },
          getCursorLine: () => getModel().cursorPosition.line,
          getCursorColumn: () => getModel().cursorPosition.column,
          getCursorOffset: () => {
            const m = getModel();
            const buf = m.currentBuffer;
            if (!buf) return 0;
            const content = buf.getContent();
            if (Either.isLeft(content)) return 0;
            const text = content.right;
            let offset = 0;
            for (let i = 0; i < m.cursorPosition.line; i++) {
              const nl = text.indexOf("\n", offset);
              if (nl < 0) break;
              offset = nl + 1;
            }
            return offset + m.cursorPosition.column;
          },
          setStatusMessage: (msg) => { write({ type: "SetStatusMessage", message: msg }); },
        });
      },
    },

    // ── code navigation ─────────────────────────────────────────────────
    {
      name: "navigation",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        return createNavigationOps({
          access: ctx.access,
          caches: ctx.caches,
          getBufferName: () => getModel().currentFilename ?? "*scratch*",
          getBufferText: () => {
            const buf = getModel().currentBuffer;
            if (!buf) return "";
            const content = buf.getContent();
            return Either.isLeft(content) ? "" : content.right;
          },
          getCursorLine: () => getModel().cursorPosition.line,
          getCursorColumn: () => getModel().cursorPosition.column,
          getCursorOffset: () => {
            const m = getModel();
            const buf = m.currentBuffer;
            if (!buf) return 0;
            const content = buf.getContent();
            if (Either.isLeft(content)) return 0;
            const text = content.right;
            let offset = 0;
            for (let i = 0; i < m.cursorPosition.line; i++) {
              const nl = text.indexOf("\n", offset);
              if (nl < 0) break;
              offset = nl + 1;
            }
            return offset + m.cursorPosition.column;
          },
          gotoPosition: (line, column) => {
            ctx.setCursorLine(line);
            ctx.setCursorColumn(column);
          },
          setStatusMessage: (msg) => { write({ type: "SetStatusMessage", message: msg }); },
        });
      },
    },

    // ── messages + observability ────────────────────────────────────────
    // All inline api.set sites for the messages / daemon / log / observability
    // primitives. Each primitive body is byte-for-byte the pre-refactor
    // implementation — only its registration path changed (api.set → factory
    // Map entry). last-command lives here too (it reads deterministic model
    // state and was previously registered inline in the messages block).
    {
      name: "messages+observability",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        const buffersMap = (): Map<string, TextBuffer> =>
          getModel().buffers as Map<string, TextBuffer>;
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('messages-buffer', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const buf = buffersMap().get('*Messages*');
          if (!buf) return Either.right(createString(''));
          const content = buf.getContent();
          if (Either.isLeft(content)) return Either.right(createString(''));
          return Either.right(createString(content.right));
        });

        ops.set('daemon-buffer', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const buf = buffersMap().get('*daemon*');
          if (!buf) return Either.right(createString(''));
          const content = buf.getContent();
          if (Either.isLeft(content)) return Either.right(createString(''));
          return Either.right(createString(content.right));
        });

        function formatMessage(fmt: string, fmtArgs: TLispValue[]): string {
          if (!/%[sd%]/.test(fmt)) return fmt;
          let i = 0;
          return fmt.replace(/%([sd%])/g, (_match: string, spec: string): string => {
            if (spec === '%') return '%';
            const arg = fmtArgs[i++];
            if (!arg) return '';
            if (spec === 'd') return String(Math.floor(Number(arg.type === 'number' ? arg.value : 0)));
            return arg.type === 'string' ? String(arg.value) : arg.type === 'number' ? String(arg.value) : String(arg.value);
          });
        }

        ops.set('message', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length === 0) return Either.left(createValidationError('FormatError', 'requires at least 1 argument'));
          let text: string;
          if (args[0]!.type === 'string' && /%[sd%]/.test(String(args[0]!.value))) {
            text = formatMessage(String(args[0]!.value), args.slice(1));
          } else {
            text = args.map(a => {
              switch (a.type) {
                case 'string': return String(a.value);
                case 'number': return String(a.value);
                case 'boolean': return String(a.value);
                default: return '';
              }
            }).join(' ');
          }
          write({ type: "SetStatusMessage", message: text });
          if (ctx.logMessage) ctx.logMessage(text);
          return Either.right(createString(text));
        });

        ops.set('echo', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length === 0) return Either.left(createValidationError('FormatError', 'echo requires at least 1 argument'));
          const text = args.map(a => {
            switch (a.type) {
              case 'string': return String(a.value);
              case 'number': return String(a.value);
              case 'boolean': return String(a.value);
              default: return '';
            }
          }).join(' ');
          write({ type: "SetStatusMessage", message: text });
          return Either.right(createString(text));
        });

        ops.set('log-program-run', (args: TLispValue[]): Either<AppError, TLispValue> => {
          const first = args[0];
          const isPositional = first && first.type === 'string';
          let category: string, level: string, text: string;
          let exitCode: number | undefined, durationMs: number | undefined, outputTail: string | undefined;
          let pid: number | undefined, frameId: string | undefined;

          if (isPositional) {
            category = String(first!.value);
            level = args[1]?.type === 'string' ? String(args[1]!.value).replace(/^:/, '') : 'info';
            text = args[2]?.type === 'string' ? String(args[2]!.value) : '';
            if (args[3]?.type === 'number') exitCode = Number(args[3]!.value);
            if (args[4]?.type === 'number') durationMs = Number(args[4]!.value);
            if (args[5]?.type === 'string') outputTail = String(args[5]!.value);
          } else {
            const kwargs: Record<string, TLispValue> = {};
            for (let i = 0; i < args.length - 1; i += 2) {
              const key = args[i];
              if (key && key.type === 'symbol' && String(key.value).startsWith(':')) {
                kwargs[String(key.value).slice(1)] = args[i + 1]!;
              }
            }
            category = kwargs['category'] ? String(kwargs['category'].value) : 'test';
            level = kwargs['level'] ? String(kwargs['level'].value).replace(/^:/, '') : 'info';
            text = kwargs['text'] ? String(kwargs['text'].value) : '';
            if (kwargs['exit']?.type === 'number') exitCode = Number(kwargs['exit'].value);
            if (kwargs['duration']?.type === 'number') durationMs = Number(kwargs['duration'].value);
            if (kwargs['tail']?.type === 'string') outputTail = String(kwargs['tail'].value);
            if (kwargs['pid']?.type === 'number') pid = Number(kwargs['pid'].value);
            if (kwargs['frame']?.type === 'string') frameId = String(kwargs['frame'].value);
          }

          const validCats = ['shell', 'process', 'test', 'autosave'];
          if (!validCats.includes(category)) {
            return Either.left(createValidationError('FormatError', `log-program-run: invalid category ${category}`));
          }
          if (!text) return Either.left(createValidationError('FormatError', 'log-program-run requires text'));
          const entry: any = { level, text };
          if (exitCode !== undefined) entry.exitCode = exitCode;
          if (durationMs !== undefined) entry.durationMs = durationMs;
          if (outputTail !== undefined) entry.outputTail = outputTail;
          if (pid !== undefined) entry.pid = pid;
          if (frameId !== undefined) entry.frameId = frameId;
          ctx.logProgram?.(category as "shell" | "process" | "test" | "autosave", entry);
          return Either.right(createString(text));
        });

        ops.set('log-message', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'log-message requires LEVEL and TEXT'));
          const levelArg = args[0]!;
          const rawLevel: string = levelArg.type === 'symbol' ? String(levelArg.value).replace(/^:/, '') : (levelArg.type === 'string' ? String(levelArg.value) : 'info');
          const text = args.slice(1).map(a => a.type === 'string' ? String(a.value) : String(a.value)).join(' ');
          const validLevels = ['debug', 'info', 'warn', 'error'];
          if (!validLevels.includes(rawLevel)) return Either.left(createValidationError('FormatError', `Invalid log level: ${rawLevel}`));
          if (ctx.logMessage) ctx.logMessage(text, rawLevel);
          if (['info', 'warn', 'error'].includes(rawLevel)) write({ type: "SetStatusMessage", message: text });
          return Either.right(createString(text));
        });

        ops.set('message-log-level', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const log = ctx.getMessageLog?.();
          return Either.right(createString(log?.minLevel ?? 'info'));
        });

        ops.set('set-message-log-level', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'requires a log level'));
          const levelArg = args[0]!;
          const level: string = levelArg.type === 'symbol' ? String(levelArg.value).replace(/^:/, '') : (levelArg.type === 'string' ? String(levelArg.value) : 'info');
          const validLevels = ['debug', 'info', 'warn', 'error'];
          if (!validLevels.includes(level)) return Either.left(createValidationError('FormatError', `Invalid log level: ${level}`));
          const log = ctx.getMessageLog?.();
          if (log) log.minLevel = level as LogLevel;
          return Either.right(createString(level));
        });

        ops.set('message-log-max', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const log = ctx.getMessageLog?.();
          return Either.right(createNumber(log?.maxSize ?? 1000));
        });

        ops.set('set-message-log-max', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'requires a number'));
          const n: number = args[0]!.type === 'number' ? Number(args[0]!.value) : 0;
          const log = ctx.getMessageLog?.();
          if (log) log.maxSize = n;
          return Either.right(createNumber(n));
        });

        ops.set('clear-messages', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const log = ctx.getMessageLog?.();
          if (log) {
            log.clear();
            buffersMap().set('*Messages*', TextBufferImpl.create(''));
          }
          return Either.right(createNil());
        });

        ops.set('log-query', (args: TLispValue[]): Either<AppError, TLispValue> => {
          const kwargs: Record<string, TLispValue> = {};
          for (let i = 0; i < args.length - 1; i += 2) {
            const key = args[i];
            if (key && key.type === 'symbol' && String(key.value).startsWith(':')) {
              kwargs[String(key.value).slice(1)] = args[i + 1]!;
            }
          }
          const store = ctx.getUnifiedLog?.();
          if (!store) return Either.right(createList([]));
          const entries = store.getEntries({
            category: kwargs['category'] ? String(kwargs['category'].value) as LogCategory : undefined,
            view: kwargs['view'] ? String(kwargs['view'].value) as LogView : undefined,
            level: kwargs['level'] ? String(kwargs['level'].value).replace(/^:/, '') as LogLevel : undefined,
            last: kwargs['last'] && kwargs['last'].type === 'number' ? Number(kwargs['last'].value) : undefined,
          });
          const plists = entries.map((e: any) => {
            const pairs: TLispValue[] = [
              createString('text'), createString(e.text),
              createString('level'), createString(e.level),
              createString('category'), createString(e.category),
              createString('ts'), createNumber(e.ts),
            ];
            if (e.exitCode !== undefined) { pairs.push(createString('exitCode'), createNumber(e.exitCode)); }
            if (e.durationMs !== undefined) { pairs.push(createString('durationMs'), createNumber(e.durationMs)); }
            if (e.command) pairs.push(createString('command'), createString(e.command));
            if (e.frameId) pairs.push(createString('frameId'), createString(e.frameId));
            return createList(pairs);
          });
          return Either.right(createList(plists));
        });

        ops.set('observability-buffer', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1 || args[0]!.type !== 'string') {
            return Either.left(createValidationError('FormatError', 'observability-buffer requires a category name string'));
          }
          const cat = String(args[0]!.value);
          const map: Record<string, string> = {
            messages: '*Messages*', daemon: '*daemon*',
            shell: '*Shell Output*', process: '*Async Output*', test: '*Tests*',
          };
          const bufName = map[cat];
          if (!bufName) return Either.left(createValidationError('FormatError', `observability-buffer: unknown category ${cat}`));
          // observability-buffer was originally implemented as
          // `api.get('buffer-switch')` — which belongs to the buffer
          // contribution. We now reach the same primitive by reading the
          // session-bound buffers Map directly, which is what buffer-switch
          // reduces to for the test fixture. To preserve the EXACT
          // behaviour (including buffer switching side effects), we expose
          // buffer-switch on this contribution's locals by reading the same
          // buffers Map. (No collision: we don't register `buffer-switch`
          // here — it stays in the buffer contribution.)
          const switchBuf = buffersMap().get(bufName);
          if (switchBuf) {
            ctx.setCurrentBuffer(switchBuf);
            return Either.right(createString(bufName));
          }
          return Either.right(createString(bufName));
        });

        ops.set('last-command', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          return Either.right(createString(getModel().lastCommand ?? ''));
        });

        return ops;
      },
    },

    // ── fold operations ─────────────────────────────────────────────────
    {
      name: "folds",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        const getBufferLine = (line: number): string => {
          const buf = getModel().currentBuffer;
          if (!buf) return '';
          const result = buf.getLine(line);
          return Either.isLeft(result) ? '' : result.right;
        };
        const getBufferLineCount = (): number => {
          const buf = getModel().currentBuffer;
          if (!buf) return 0;
          const result = buf.getLineCount();
          return Either.isLeft(result) ? 0 : result.right;
        };
        const commitFoldRanges = (next: Map<number, number> | undefined): void => {
          write({ type: "SetFoldRanges", ranges: next ?? new Map() });
        };
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('fold-toggle', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'fold-toggle requires a line number'));
          const line = Number(args[0]!.value);
          const headingRanges = findHeadingRanges(getBufferLine, getBufferLineCount());
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldToggle(editorState, line, headingRanges);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-open', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'fold-open requires a line number'));
          const line = Number(args[0]!.value);
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldOpen(editorState, line);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-close', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'fold-close requires start and end line numbers'));
          const startLine = Number(args[0]!.value);
          const endLine = Number(args[1]!.value);
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldClose(editorState, startLine, endLine);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-close-all', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const headingRanges = findHeadingRanges(getBufferLine, getBufferLineCount());
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldCloseAll(editorState, headingRanges);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-open-all', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldOpenAll(editorState);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-by-level', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'fold-by-level requires a max level'));
          const maxLevel = Number(args[0]!.value);
          const headingRanges = findHeadingRanges(getBufferLine, getBufferLineCount());
          const editorState = { foldRanges: getModel().foldRanges };
          const result = foldByLevel(editorState, maxLevel, headingRanges);
          commitFoldRanges(result.foldRanges ? new Map(result.foldRanges) : undefined);
          return Either.right(createNil());
        });

        ops.set('fold-is-collapsed', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'fold-is-collapsed requires a line number'));
          const line = Number(args[0]!.value);
          const editorState = { foldRanges: getModel().foldRanges };
          return Either.right(createBoolean(foldIsCollapsed(editorState, line)));
        });

        ops.set('fold-get-ranges', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const editorState = { foldRanges: getModel().foldRanges };
          const ranges = foldGetRanges(editorState);
          return Either.right(createList(ranges.map(r =>
            createList([createNumber(r.start), createNumber(r.end)])
          )));
        });

        ops.set('find-heading-ranges', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          const headingRanges = findHeadingRanges(getBufferLine, getBufferLineCount());
          return Either.right(createList(headingRanges.map(r =>
            createList([createNumber(r.start), createNumber(r.end), createNumber(r.level)])
          )));
        });

        return ops;
      },
    },

    // ── regex match data ────────────────────────────────────────────────
    // string-match + match-* primitives + the module-level lastMatchResult
    // state they close over. The match state lives INSIDE this contribution's
    // factory closure so it is per-`createEditorAPI` call (AC7.5 — two editors
    // do not share match state).
    {
      name: "regex-match",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        let lastMatchResult: RegExpExecArray | null = null;
        let lastMatchString: string | null = null;
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('string-match', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'string-match requires 2 arguments: regex, string'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'string-match regex must be a string'));
          if (args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'string-match string must be a string'));

          const pattern = String(args[0]!.value);
          const str = String(args[1]!.value);
          try {
            const re = new RegExp(pattern);
            const m = re.exec(str);
            if (!m) {
              lastMatchResult = null;
              lastMatchString = null;
              return Either.right(createNil());
            }
            lastMatchResult = m;
            lastMatchString = str;
            return Either.right(createNumber(m.index));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `Invalid regex: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('match-string', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'match-string requires at least 1 argument: n'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'match-string n must be a number'));

          const n = Number(args[0]!.value);
          if (!lastMatchResult) return Either.right(createNil());

          const group = lastMatchResult[n];
          if (group === undefined) return Either.right(createNil());
          return Either.right(createString(group));
        });

        ops.set('match-beginning', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'match-beginning requires 1 argument: n'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'match-beginning n must be a number'));

          const n = Number(args[0]!.value);
          if (!lastMatchResult) return Either.right(createNil());
          if (n === 0) return Either.right(createNumber(lastMatchResult.index));
          const fullMatch = lastMatchResult[0];
          if (!fullMatch) return Either.right(createNil());
          const group = lastMatchResult[n];
          if (group === undefined) return Either.right(createNil());
          const groupIndex = lastMatchResult.index + fullMatch.indexOf(group, [...lastMatchResult.slice(1, n)].reduce((acc, g) => acc + (g?.length ?? 0), 0));
          return Either.right(createNumber(groupIndex));
        });

        ops.set('match-end', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'match-end requires 1 argument: n'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'match-end n must be a number'));

          const n = Number(args[0]!.value);
          if (!lastMatchResult) return Either.right(createNil());
          if (n === 0) return Either.right(createNumber(lastMatchResult.index + lastMatchResult[0].length));
          const group = lastMatchResult[n];
          if (group === undefined) return Either.right(createNil());
          const fullMatch = lastMatchResult[0];
          if (!fullMatch) return Either.right(createNil());
          const groupOffset = [...lastMatchResult.slice(1, n)].reduce((acc, g) => acc + (g?.length ?? 0), 0);
          const groupStart = lastMatchResult.index + fullMatch.indexOf(group, groupOffset);
          return Either.right(createNumber(groupStart + group.length));
        });

        return ops;
      },
    },

    // ── string utils: format/make-string/make-vector/aref/aset/downcase/
    //    replace-regexp-in-string/read-string ────────────────────────────
    // `formatMessage` is re-declared here (self-contained — no cross-
    // contribution coupling). The messages+observability contribution also
    // declares its own copy for the same reason; both bodies are byte-for-byte
    // identical to the pre-refactor inline `formatMessage` helper.
    {
      name: "string-utils",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const write = (msg: Msg): void => { ctx.applyUpdate(msg); };
        const ops = new Map<string, TLispFunctionImpl>();

        function formatMessage(fmt: string, fmtArgs: TLispValue[]): string {
          if (!/%[sd%]/.test(fmt)) return fmt;
          let i = 0;
          return fmt.replace(/%([sd%])/g, (_match: string, spec: string): string => {
            if (spec === '%') return '%';
            const arg = fmtArgs[i++];
            if (!arg) return '';
            if (spec === 'd') return String(Math.floor(Number(arg.type === 'number' ? arg.value : 0)));
            return arg.type === 'string' ? String(arg.value) : arg.type === 'number' ? String(arg.value) : String(arg.value);
          });
        }

        ops.set('format', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'format requires at least 1 argument'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'format first argument must be a string'));
          const fmt = String(args[0]!.value);
          const fmtArgs = args.slice(1);
          const result = formatMessage(fmt, fmtArgs);
          return Either.right(createString(result));
        });

        ops.set('make-string', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'make-string requires 2 arguments: n, char'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'make-string n must be a number'));

          const n = Math.max(0, Math.floor(Number(args[0]!.value)));
          const charArg = args[1]!;
          let ch = ' ';
          if (charArg.type === 'string') {
            ch = String(charArg.value).slice(0, 1) || ' ';
          } else if (charArg.type === 'number') {
            ch = String.fromCharCode(Number(charArg.value));
          }
          return Either.right(createString(ch.repeat(n)));
        });

        ops.set('make-vector', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'make-vector requires 2 arguments: n, val'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'make-vector n must be a number'));

          const n = Math.max(0, Math.floor(Number(args[0]!.value)));
          const val = args[1]!;
          return Either.right(createList(Array(n).fill(val)));
        });

        ops.set('aref', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'aref requires 2 arguments: array, n'));
          const arr = args[0]!;
          if (args[1]!.type !== 'number') return Either.left(createValidationError('TypeError', 'aref index must be a number'));

          const idx = Math.floor(Number(args[1]!.value));
          if (arr.type === 'list') {
            const items = arr.value as TLispValue[];
            if (idx < 0 || idx >= items.length) return Either.right(createNil());
            return Either.right(items[idx]!);
          }
          if (arr.type === 'string') {
            const str = String(arr.value);
            if (idx < 0 || idx >= str.length) return Either.right(createNil());
            return Either.right(createString(str[idx]!));
          }
          return Either.left(createValidationError('TypeError', 'aref first argument must be a list or string'));
        });

        ops.set('aset', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 3) return Either.left(createValidationError('FormatError', 'aset requires 3 arguments: array, n, val'));
          const arr = args[0]!;
          if (args[1]!.type !== 'number') return Either.left(createValidationError('TypeError', 'aset index must be a number'));

          const idx = Math.floor(Number(args[1]!.value));
          const val = args[2]!;
          if (arr.type === 'list') {
            const items = arr.value as TLispValue[];
            if (idx < 0 || idx >= items.length) return Either.left(createValidationError('RangeError', `aset index ${idx} out of range`));
            items[idx] = val;
            return Either.right(val);
          }
          return Either.left(createValidationError('TypeError', 'aset first argument must be a list'));
        });

        ops.set('downcase', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'downcase requires 1 argument'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'downcase requires a string'));
          return Either.right(createString(String(args[0]!.value).toLowerCase()));
        });

        ops.set('replace-regexp-in-string', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 3) return Either.left(createValidationError('FormatError', 'replace-regexp-in-string requires 3 arguments: regex, replacement, string'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'regex must be a string'));
          if (args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'replacement must be a string'));
          if (args[2]!.type !== 'string') return Either.left(createValidationError('TypeError', 'string must be a string'));

          const pattern = String(args[0]!.value);
          const replacement = String(args[1]!.value);
          const str = String(args[2]!.value);
          try {
            const re = new RegExp(pattern, 'g');
            return Either.right(createString(str.replace(re, translateReplacement(replacement))));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `Invalid regex: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('read-string', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'read-string requires 1 argument: prompt'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'read-string prompt must be a string'));
          write({ type: "SetStatusMessage", message: String(args[0]!.value) });
          return Either.right(createString(''));
        });

        return ops;
      },
    },

    // ── shell + filesystem extras ───────────────────────────────────────
    {
      name: "shell",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('shell-command', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'shell-command requires 1 argument: command'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'shell-command requires a string'));
          // #298: optional second argument = working directory (the same
          // capability as make-process's :cwd — no cwd inheritance). fikra
          // roots its git calls at the thread's persisted root, never the
          // daemon cwd.
          if (args.length > 1 && args[1] && args[1].type !== 'nil' && args[1].type !== 'string') {
            return Either.left(createValidationError('TypeError', 'shell-command cwd argument must be a string'));
          }
          const cwd = args.length > 1 && args[1]?.type === 'string' ? String(args[1].value) : undefined;
          try {
            const cmd = String(args[0]!.value);
            const t0 = Date.now();
            const output = Bun.spawnSync(['sh', '-c', cmd], { stdout: 'pipe', stderr: 'pipe', timeout: 30_000, ...(cwd ? { cwd } : {}) });
            const stdout = output.stdout ? new TextDecoder().decode(output.stdout) : '';
            const stderr = output.stderr ? new TextDecoder().decode(output.stderr) : '';
            const exitCode = output.exitCode ?? 0;
            ctx.logProgram?.('shell', {
              level: exitCode === 0 ? 'info' : 'error',
              text: cmd,
              exitCode,
              durationMs: Date.now() - t0,
              outputTail: capTail(`${stdout}\n${stderr}`),
            });
            return Either.right(createString(stdout));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `shell-command failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('shell-exec-argv', (args: TLispValue[]): Either<AppError, TLispValue> => {
          // #287's safety contract: an ARGV-list exec with NO shell
          // between the values and the process — filenames never cross
          // string interpolation. Returns (stdout stderr exit) exactly
          // like shell-exec (byte-faithful).
          if (args.length < 1 || args[0]!.type !== 'list') {
            return Either.left(createValidationError('FormatError', 'shell-exec-argv requires 1 argument: an argv list of strings'));
          }
          const rawArgv = args[0]!.value as TLispValue[];
          if (rawArgv.some((v) => v.type !== 'string')) {
            return Either.left(createValidationError('TypeError', 'shell-exec-argv requires every argv element to be a string'));
          }
          if (rawArgv.length === 0) {
            return Either.left(createValidationError('FormatError', 'shell-exec-argv requires a non-empty argv list'));
          }
          if (args.length > 1 && args[1] && args[1].type !== 'nil' && args[1].type !== 'string') {
            return Either.left(createValidationError('TypeError', 'shell-exec-argv cwd argument must be a string'));
          }
          const cwd = args.length > 1 && args[1]?.type === 'string' ? String(args[1].value) : undefined;
          const argv = rawArgv.map((v) => String(v.value));
          try {
            const t0 = Date.now();
            const output = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe', timeout: 30_000, ...(cwd ? { cwd } : {}) });
            const stdout = output.stdout ? new TextDecoder().decode(output.stdout) : '';
            const stderr = output.stderr ? new TextDecoder().decode(output.stderr) : '';
            const exitCode = output.exitCode ?? 1;
            ctx.logProgram?.('shell', {
              level: exitCode === 0 ? 'info' : 'error',
              text: argv.join(' '),
              exitCode,
              durationMs: Date.now() - t0,
              outputTail: capTail(`${stdout}\n${stderr}`),
            });
            return Either.right(createList([
              createString(stdout),
              createString(stderr),
              createNumber(exitCode),
            ]));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `shell-exec-argv failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('shell-exec', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'shell-exec requires 1 argument: command'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'shell-exec requires a string'));
          try {
            const cmd = String(args[0]!.value);
            const t0 = Date.now();
            const output = Bun.spawnSync(['sh', '-c', cmd], { stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
            // BYTE-FAITHFUL capture (#286 codex r4): no trim — git
            // porcelain -z records can LEAD with a space (' M file'),
            // and a trimmed stream corrupts the first record's status
            // column. Consumers trim where they mean to.
            const stdout = output.stdout ? new TextDecoder().decode(output.stdout) : '';
            const stderr = output.stderr ? new TextDecoder().decode(output.stderr) : '';
            const exitCode = output.exitCode ?? 1;
            ctx.logProgram?.('shell', {
              level: exitCode === 0 ? 'info' : 'error',
              text: cmd,
              exitCode,
              durationMs: Date.now() - t0,
              outputTail: capTail(`${stdout}\n${stderr}`),
            });
            return Either.right(createList([
              createString(stdout),
              createString(stderr),
              createNumber(exitCode),
            ]));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `shell-exec failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('file-glob', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'file-glob requires 1 argument: pattern'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'pattern must be string'));
          try {
            const pattern = String(args[0]!.value);
            const glob = new Bun.Glob(pattern);
            const files = [...glob.scanSync({ dot: false })];
            return Either.right(createList(files.map(f => createString(f))));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `file-glob failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('file-rename', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'file-rename requires 2 arguments: old, new'));
          if (args[0]!.type !== 'string' || args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'both arguments must be strings'));
          // #361: tilde expansion — every primitive in the file-ops family
          // expands a leading ~ (file-mkdir/file-copy/file-remove); the
          // interactive rename-file passes user paths straight through.
          const oldPath = expandHomePath(String(args[0]!.value));
          const newPath = expandHomePath(String(args[1]!.value));
          try {
            renameSync(oldPath, newPath);
            return Either.right(createNil());
          } catch (e) {
            return Either.left(createValidationError('FormatError', `file-rename failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        return ops;
      },
    },

    // ── kv-cache (backlink cache) ───────────────────────────────────────
    {
      name: "kv-cache",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        // Per-createEditorAPI closure state (AC7.5 — two editors get
        // independent caches). Was module-level `kvCache` + `cacheFilePath`
        // in the pre-refactor inline form; the contribution factory moves it
        // inside the closure so it is per-editor and not cross-editor shared.
        const kvCache: Map<string, string> = new Map();
        const cacheFilePath = `${process.env.HOME ?? '~'}/.config/tmax/backlink-cache.json`;
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('cache-get', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'cache-get requires 1 argument: key'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'key must be string'));
          const val = kvCache.get(String(args[0]!.value));
          return Either.right(val !== undefined ? createString(val) : createNil());
        });

        ops.set('cache-set', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'cache-set requires 2 arguments: key, value'));
          if (args[0]!.type !== 'string' || args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'both arguments must be strings'));
          kvCache.set(String(args[0]!.value), String(args[1]!.value));
          return Either.right(createNil());
        });

        ops.set('cache-save', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          try {
            const obj: Record<string, string> = {};
            kvCache.forEach((v, k) => { obj[k] = v; });
            // CHORE-082: ensure the config dir exists (mkdir -p) so cache-save
            // works under an isolated HOME (CI), not just a dev box where
            // ~/.config/tmax/ already exists.
            mkdirSync(dirname(cacheFilePath), { recursive: true });
            writeFileSync(cacheFilePath, JSON.stringify(obj, null, 2));
            return Either.right(createString('saved'));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `cache-save failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('cache-load', (_args: TLispValue[]): Either<AppError, TLispValue> => {
          try {
            if (!existsSync(cacheFilePath)) return Either.right(createString('no-cache'));
            const data = JSON.parse(readFileSync(cacheFilePath, 'utf-8')) as Record<string, string>;
            Object.entries(data).forEach(([k, v]) => kvCache.set(k, v));
            return Either.right(createString('loaded'));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `cache-load failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        return ops;
      },
    },

    // ── #308: the rg search backend's TS primitives ─────────────────────
    {
      name: "grep",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> =>
        createGrepOps(),
    },

    // ── subprocess (make-process + process-write + signal) ──────────────
    {
      name: "subprocess",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        // Per-createEditorAPI process table + ID counter (AC7.5).
        const processTable: Map<number, { process: any; stdin: any }> = new Map();
        let nextProcessId = 1;
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('make-process', (args: TLispValue[]): Either<AppError, TLispValue> => {
          const kwargs: Record<string, TLispValue> = {};
          for (let i = 0; i < args.length - 1; i += 2) {
            const key = args[i];
            if (key && key.type === 'symbol' && String(key.value).startsWith(':')) {
              kwargs[String(key.value).slice(1)] = args[i + 1]!;
            }
          }

          const commandArg = kwargs['command'];
          const filterFn = kwargs['filter'];
          const sentinelFn = kwargs['sentinel'];
          // #308: :stderr-filter routes stderr chunks to T-Lisp
          // (without it stderr is TS-side-only — the rg backend's
          // "exit ≥2 with stderr" reporting was architecturally
          // impossible; gate r1 finding).
          const stderrFn = kwargs['stderr-filter'];
          const cwdArg = kwargs['cwd'];
          const envArg = kwargs['env'];

          if (!commandArg) return Either.left(createValidationError('FormatError', 'make-process requires :command argument'));

          let command: string[];
          if (commandArg.type === 'list') {
            command = (commandArg.value as TLispValue[]).map(a => String(a.value));
          } else if (commandArg.type === 'string') {
            command = ['/bin/sh', '-c', String(commandArg.value)];
          } else {
            return Either.left(createValidationError('TypeError', ':command must be a list or string'));
          }

          // #208 (RFC-027 §D3/§D7): :cwd sets the process working directory
          // (fikra threads run in their project/worktree root); :env takes a
          // T-Lisp list of ("KEY" "VALUE") entries MERGED over the inherited
          // environment — full replacement would break PATH lookups.
          if (cwdArg && cwdArg.type !== 'string') {
            return Either.left(createValidationError('TypeError', ':cwd must be a string'));
          }
          const envExtra: Record<string, string> = {};
          if (envArg) {
            if (envArg.type !== 'list') {
              return Either.left(createValidationError('TypeError', ':env must be a list of ("KEY" "VALUE") pairs'));
            }
            for (const entry of envArg.value as TLispValue[]) {
              if (entry.type !== 'list' || (entry.value as TLispValue[]).length !== 2) {
                return Either.left(createValidationError('FormatError', ':env entries must be ("KEY" "VALUE") pairs'));
              }
              const [k, v] = entry.value as TLispValue[];
              if (k?.type !== 'string' || v?.type !== 'string') {
                return Either.left(createValidationError('TypeError', ':env keys and values must be strings'));
              }
              envExtra[String(k.value)] = String(v.value);
            }
          }

          try {
            const proc = Bun.spawn(command, {
              stdout: 'pipe',
              stderr: 'pipe',
              stdin: 'pipe',
              // r131b (codex r131 P1): the child gets its OWN process
              // group — `signal` kills the GROUP, so a shell wrapping
              // command substitutions (fikra's async bash) cannot leave
              // the inner $( ) subshells running past an abort.
              detached: true,
              ...(cwdArg ? { cwd: String(cwdArg.value) } : {}),
              ...(envArg ? { env: { ...process.env, ...envExtra } } : {}),
            });

            const pid = nextProcessId++;
            processTable.set(pid, { process: proc, stdin: proc.stdin });

            const filterName = filterFn ? String(filterFn.value) : null;
            const sentinelName = sentinelFn ? String(sentinelFn.value) : null;
            const errFilterName = stderrFn ? String(stderrFn.value) : null;
            const spawnTime = Date.now();
            const cmdSummary = command.join(' ');
            let tailBuf = '';
            ctx.logProgram?.('process', {
              level: 'info', text: `▶ pid ${pid} started: ${cmdSummary}`, pid,
            });

            const readable = proc.stdout;
            (async () => {
              const decoder = new TextDecoder();
              // #308 valve r1: stderr gets its OWN streaming decoder —
              // one shared {stream:true} decoder across two pipes lets
              // an interleaved multi-byte sequence split across the
              // streams corrupt both sides.
              const errDecoder = new TextDecoder();
              const reader = readable.getReader();
              const errReader = proc.stderr?.getReader();
              // #208 (RFC-027 §D3): filter evals are SERIALIZED per
              // process — every chunk's eval (stdout AND the #308
              // stderr route) runs to completion before the next begins.
              // The old fire-and-forget call let two chunks' evals overlap
              // when evalTlisp is async, so a streaming consumer could read
              // state set by an earlier chunk before that chunk's eval had
              // settled it. The sentinel chains after ALL filters (sentinel
              // runs last, by construction). A rejected filter eval is logged
              // and does not kill the stream.
              let filterChain: Promise<unknown> = Promise.resolve();
              // #308 valve r2: pipe READS are DECOUPLED from the
              // serialized evals — the loops used to await each chunk's
              // eval before reading the NEXT chunk, so under a large
              // backlog the reads lagged the evals and the 150ms grace
              // could expire with buffered-but-unread output (discarded).
              // The enqueue-into-chain shape keeps the #208 serialization
              // (chunk N's eval settles before chunk N+1's begins) while
              // reads race ahead; the post-grace `await filterChain`
              // settles every eval enqueued before the sentinel.
              const enqueueEval = (name: string, text: string) => {
                tailBuf += text;
                if (!ctx.evalTlisp) return;
                // #224 gate catch: the chunk must cross the READER-SAFE
                // boundary — interpolating JSON into a T-Lisp string
                // literal lets the reader strip backslash escapes
                // (escaped quotes become real quotes → the JSON parse
                // drops the event). HEX-ENCODE the chunk (hex chars are
                // reader-safe) and let hex-decode restore the exact
                // bytes inside the filter call.
                const hex = Buffer.from(text, "utf8").toString("hex");
                const expr = `(${name} ${pid} (hex-decode "${hex}"))`;
                filterChain = filterChain
                  .then(() => ctx.evalTlisp!(expr))
                  // RFC-043, Phase 1, item 9: an error of the filter that T-Lisp
                  // did not handle goes to `*Messages*`, through the one door of
                  // the callbacks.
                  .then((filterResult) => reportCallbackResult(ctx.reportCallbackError, filterResult))
                  .catch((e: unknown) => {
                    // A filter that rejects is a callback error too.
                    reportCallbackResult(ctx.reportCallbackError, Either.left({
                      type: "EvalError",
                      variant: "RuntimeError",
                      message: e instanceof Error ? e.message : String(e),
                    }));
                    ctx.logProgram?.('process', {
                      level: 'error',
                      text: `filter eval failed: ${e instanceof Error ? e.message : String(e)}`,
                      pid,
                    });
                  });
              };
              const errLoop = (async () => {
                if (!errReader) return;
                try {
                  while (true) {
                    const { done, value } = await errReader.read();
                    if (done) break;
                    // stderr joins the SAME serialized chain (hex-encoded)
                    // so it interleaves deterministically with stdout.
                    if (errFilterName) enqueueEval(errFilterName, errDecoder.decode(value, { stream: true }));
                    else tailBuf += errDecoder.decode(value, { stream: true });
                  }
                  // #308 valve r2: flush the streaming decoder at EOF —
                  // an incomplete final UTF-8 sequence becomes replacement
                  // text instead of silently disappearing.
                  const errTail = errDecoder.decode();
                  if (errTail.length > 0 && errFilterName) enqueueEval(errFilterName, errTail);
                  else if (errTail.length > 0) tailBuf += errTail;
                } catch { /* stderr closed */ }
              })();
              // SENTINEL-PIPE-HOLD (fikra live catch): the stdout/stderr
              // drains run DETACHED. A child that inherits the pipes (hooks,
              // daemons, backgrounded subprocesses) keeps them open long
              // after the main process exits — awaiting the drain before the
              // sentinel delayed turn-end sentinels indefinitely (fikra
              // threads stuck "running", no ── completed ── markers). The
              // process EXIT is authoritative: settle the evals for every
              // chunk received so far, fire the sentinel, and let straggler
              // chunks (rare; lingering children hold the pipe silently)
              // keep flowing through the serialized filter chain after.
              const drainPromise = (async () => {
                try {
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (filterName) enqueueEval(filterName, decoder.decode(value, { stream: true }));
                    else tailBuf += decoder.decode(value, { stream: true });
                  }
                  // #308 valve r2: the stdout decoder flushes at EOF too.
                  const outTail = decoder.decode();
                  if (outTail.length > 0 && filterName) enqueueEval(filterName, outTail);
                  else if (outTail.length > 0) tailBuf += outTail;
                } catch { /* stream closed */ }
              })();

              await proc.exited;
              // #308 valve r1: settle the reads already buffered at
              // exit BEFORE the sentinel — valid hits and stderr that
              // arrived with the exit used to race the sentinel (lost).
              // BOUNDED (the SENTINEL-PIPE-HOLD constraint stands:
              // children inheriting the pipes hold them open forever;
              // a full drain await hung turn-end sentinels). 150ms
              // grace: exit-buffered chunks enqueue into the chain;
              // inherited-pipe holders stop the wait and stragglers
              // keep flowing through the chain after the sentinel,
              // exactly as before.
              await Promise.race([
                Promise.allSettled([drainPromise, errLoop]),
                new Promise<void>((resolve) => setTimeout(resolve, 150)),
              ]);
              await filterChain;
              // #308 (gate r1): a signal-killed child is NOT exit 0 —
              // shell convention 128+N (SIGTERM→143, SIGKILL→137) so
              // sentinels report an error instead of "done" for
              // external kills (OOM, pkill). An exited child reports
              // its own code; only the signal case synthesizes.
              const exitCode = proc.exitCode ??
                (proc.signalCode ? 128 + signalNum(String(proc.signalCode)) : 0);
              ctx.logProgram?.('process', {
                level: exitCode === 0 ? 'info' : 'error',
                text: `◀ pid ${pid} exited: ${exitCode}`,
                pid, exitCode, durationMs: Date.now() - spawnTime,
                outputTail: capTail(tailBuf),
              });
              if (sentinelName && ctx.evalTlisp) {
                const sentinelResult = ctx.evalTlisp(`(${sentinelName} ${pid} ${exitCode})`);
                reportCallbackResult(ctx.reportCallbackError, sentinelResult);
              }
              processTable.delete(pid);
              await drainPromise;
              await errLoop;
            })();

            return Either.right(createNumber(pid));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `make-process failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        // #291: EOF for stdin consumers (`git apply -` reads until
        // EOF — process-write alone leaves it waiting forever).
        ops.set('process-close-stdin', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length !== 1) return Either.left(createValidationError('FormatError', 'process-close-stdin requires 1 argument: pid'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'pid must be a number'));
          const entry = processTable.get(Number(args[0]!.value));
          if (!entry) return Either.left(createValidationError('FormatError', `No process with pid ${args[0]!.value}`));
          try {
            (entry.stdin as { end: () => void }).end();
            return Either.right(createNil());
          } catch (e) {
            return Either.left(createValidationError('FormatError', `process-close-stdin failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('process-write', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'process-write requires 2 arguments: pid, data'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'pid must be a number'));
          if (args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'data must be a string'));

          const pid = Number(args[0]!.value);
          const entry = processTable.get(pid);
          if (!entry) return Either.left(createValidationError('FormatError', `No process with pid ${pid}`));

          try {
            entry.stdin.write(String(args[1]!.value));
            return Either.right(createNil());
          } catch (e) {
            return Either.left(createValidationError('FormatError', `process-write failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        ops.set('signal', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 2) return Either.left(createValidationError('FormatError', 'signal requires 2 arguments: pid, signal-name'));
          if (args[0]!.type !== 'number') return Either.left(createValidationError('TypeError', 'pid must be a number'));
          if (args[1]!.type !== 'string') return Either.left(createValidationError('TypeError', 'signal-name must be a string'));

          const pid = Number(args[0]!.value);
          const sigName = String(args[1]!.value);
          const entry = processTable.get(pid);
          if (!entry) return Either.left(createValidationError('FormatError', `No process with pid ${pid}`));

          try {
            // r131b: the child runs in its own process group — kill the
            // GROUP first (the outer shell's command-substitution
            // subshells die too); fall back to the direct pid for
            // groupless/foreign processes.
            const osPid = (entry.process as { pid?: number }).pid;
            let killed = false;
            if (osPid) {
              try { process.kill(-osPid, sigName as NodeJS.Signals); killed = true; } catch { /* group gone */ }
            }
            if (!killed) entry.process.kill(sigName as NodeJS.Signals);
            return Either.right(createNil());
          } catch (e) {
            return Either.left(createValidationError('FormatError', `signal failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        // Attach the counter so http-request can reuse it for unique IDs
        // (pre-refactor behaviour). http-request lives in its own
        // contribution below; it cannot share this closure's counter, so it
        // owns its own. That diverges from pre-refactor only in WHICH
        // counter http-request uses — the IDs it returns are still unique
        // per-editor.
        return ops;
      },
    },

    // ── http-request ────────────────────────────────────────────────────
    {
      name: "http",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        // Per-createEditorAPI request counter (AC7.5 — was shared with
        // make-process pre-refactor via the enclosing function's
        // nextProcessId; now each editor's http IDs are independent).
        let nextRequestId = 1;
        const ops = new Map<string, TLispFunctionImpl>();
        // r154: the IN-FLIGHT requests' abort controllers (removed when the
        // request settles). `(http-cancel id)` aborts one: the fetch
        // rejects, the reader loop stops, the completion arrives with
        // status 0. Without it an interrupted turn's stream ran to the end
        // server-side — and ollama runs ONE generation per model, so the
        // replacement turn queued behind the abandoned one.
        const inFlight = new Map<number, AbortController>();

        ops.set('http-request', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'http-request requires at least 1 argument: url'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'url must be a string'));

          const url = String(args[0]!.value);
          const kwargs: Record<string, TLispValue> = {};
          for (let i = 1; i < args.length - 1; i += 2) {
            const key = args[i];
            if (key && key.type === 'symbol' && String(key.value).startsWith(':')) {
              kwargs[String(key.value).slice(1)] = args[i + 1]!;
            }
          }

          const method = kwargs['method'] ? String(kwargs['method'].value) : 'GET';
          const body = kwargs['body'] ? String(kwargs['body'].value) : undefined;
          const filterFn = kwargs['filter'] ? String(kwargs['filter'].value) : null;
          const headersVal = kwargs['headers'];

          const headers: Record<string, string> = {};
          if (headersVal && headersVal.type === 'list') {
            for (const pair of (headersVal.value as TLispValue[])) {
              if (pair.type === 'list') {
                const elems = pair.value as TLispValue[];
                if (elems.length === 2) {
                  headers[String(elems[0]!.value)] = String(elems[1]!.value);
                }
              }
            }
          }

          const requestId = nextRequestId++;
          const controller = new AbortController();
          inFlight.set(requestId, controller);

          (async () => {
            try {
              // r129: Bun's fetch defaults to a ~5-MINUTE timeout —
              // a slow local model (qwen3 thinking ≈ 2-5 min/reply)
              // hit it LIVE: the fetch threw, the completion arrived
              // status 0, and the ollama turn errored with NO tool row.
              // 15 min covers a full tool round-trip on small models.
              const response = await fetch(url, { method, body, headers, timeout: 900_000, signal: controller.signal });
              const status = response.status;
              const responseHeaders: Record<string, string> = {};
              response.headers.forEach((v, k) => { responseHeaders[k] = v; });

              if (response.body) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  const chunk = decoder.decode(value, { stream: true });
                  if (filterFn && ctx.evalTlisp) {
                    // r89: HEX transport — raw JSON.stringify chunks lose
                    // their escaped quotes to the T-Lisp reader (the #224
                    // process-output class; hex chars are reader-safe).
                    const hex = Buffer.from(chunk, 'utf8').toString('hex');
                    reportCallbackResult(ctx.reportCallbackError, ctx.evalTlisp(`(${filterFn} ${requestId} "${hex}")`));
                  }
                }
              }

              if (ctx.evalTlisp) {
                const headersStr = JSON.stringify(responseHeaders);
                const hexH = Buffer.from(headersStr, 'utf8').toString('hex');
                reportCallbackResult(ctx.reportCallbackError, ctx.evalTlisp(`(fikra-http-complete ${requestId} ${status} "${hexH}")`));
              }
            } catch (e) {
              if (ctx.evalTlisp) {
                // r154: the error's NAME rides along — a cancelled request
                // reports "AbortError: …", a dead server "TypeError:
                // ECONNREFUSED: …" (the bare message told nothing about a
                // whole class of failures).
                const hexE = Buffer.from(e instanceof Error ? `${e.name}: ${e.message}` : String(e), 'utf8').toString('hex');
                reportCallbackResult(ctx.reportCallbackError, ctx.evalTlisp(`(fikra-http-complete ${requestId} 0 "${hexE}")`));
              }
            } finally {
              inFlight.delete(requestId);
            }
          })();

          return Either.right(createNumber(requestId));
        });

        /**
         * Abort an in-flight http-request by id. Resolves t when a request
         * was aborted, nil when the id is unknown or already settled (a
         * settled request's completion already ran — nothing to cancel).
         */
        ops.set('http-cancel', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'http-cancel requires 1 argument: request-id'));
          const raw = args[0]!.value;
          const id = typeof raw === 'number' ? raw : Number(String(raw));
          if (!Number.isInteger(id)) return Either.left(createValidationError('TypeError', 'request-id must be an integer'));
          const controller = inFlight.get(id);
          if (!controller) return Either.right(createNil());
          controller.abort();
          return Either.right(createBoolean(true));
        });

        return ops;
      },
    },

    // ── #210 (RFC-027 §D5 L2 Phase 0): confirmation primitives ─────────
    {
      name: "confirmation",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createConfirmationOps({
          evalTlisp: (code: string) => ctx.evalTlisp!(code),
          reportCallbackError: (error) => ctx.reportCallbackError?.(error),
        });
      },
    },

    // ── json-read-from-string ───────────────────────────────────────────
    {
      name: "json",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const ops = new Map<string, TLispFunctionImpl>();

        ops.set('json-read-from-string', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length < 1) return Either.left(createValidationError('FormatError', 'json-read-from-string requires 1 argument: string'));
          if (args[0]!.type !== 'string') return Either.left(createValidationError('TypeError', 'argument must be a string'));

          function toTlisp(val: any): TLispValue {
            if (val === null || val === undefined) return createNil();
            if (typeof val === 'boolean') return createBoolean(val);
            if (typeof val === 'number') return createNumber(val);
            if (typeof val === 'string') return createString(val);
            if (Array.isArray(val)) return createList(val.map(toTlisp));
            if (typeof val === 'object') {
              const pairs = Object.entries(val).map(([k, v]) => {
                return createList([createString(k), toTlisp(v)]);
              });
              return createList(pairs);
            }
            return createNil();
          }

          try {
            const parsed = JSON.parse(String(args[0]!.value));
            return Either.right(toTlisp(parsed));
          } catch {
            return Either.right(createNil());
          }
        });

        // #209 (RFC-018 Tier 1 / RFC-027 §D2): T-Lisp → JSON, the inverse of
        // json-read-from-string. Objects decode to alists of ("key" value)
        // pairs; this encodes such alists back to objects (and hashmaps with
        // string keys). A list is an object iff it is non-empty and every
        // element is a ("key" x) pair — otherwise it is an array. Plain lists
        // of non-pairs round-trip as arrays.
        ops.set('json-encode', (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length !== 1) return Either.left(createValidationError('FormatError', 'json-encode requires 1 argument'));
          function toJson(val: TLispValue): unknown {
            switch (val.type) {
              case 'nil':
                return null;
              case 'boolean':
                return val.value === true;
              case 'number':
                return Number(val.value);
              case 'string':
                return String(val.value);
              case 'symbol':
                // t / nil in symbol form map to JSON booleans; other symbols
                // encode as their name (a pragmatic choice for tag enums).
                if (val.value === 't') return true;
                if (val.value === 'nil') return false;
                return String(val.value);
              case 'hashmap': {
                const obj: Record<string, unknown> = {};
                for (const [k, v] of (val.value as Map<string, TLispValue>).entries()) {
                  obj[String(k)] = toJson(v);
                }
                return obj;
              }
              case 'list': {
                const items = val.value as TLispValue[];
                const isObject = items.length > 0 && items.every(
                  (item) =>
                    item.type === 'list' &&
                    (item.value as TLispValue[]).length === 2 &&
                    (item.value as TLispValue[])[0]!.type === 'string'
                );
                if (isObject) {
                  const obj: Record<string, unknown> = {};
                  for (const item of items) {
                    const [k, v] = item.value as TLispValue[];
                    obj[String(k!.value)] = toJson(v!);
                  }
                  return obj;
                }
                return items.map(toJson);
              }
              default:
                return null;
            }
          }
          try {
            return Either.right(createString(JSON.stringify(toJson(args[0]!))));
          } catch (e) {
            return Either.left(createValidationError('FormatError', `json-encode failed: ${e instanceof Error ? e.message : String(e)}`));
          }
        });

        return ops;
      },
    },

    // ── SPEC-056: browse-url primitives ─────────────────────────────────
    {
      name: "browse-url",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const getModel = (): EditorModel => ctx.access.getModel();
        const browseUrlDeps: BrowseUrlPrimitiveDeps = {
          access: ctx.access,
          getCurrentBuffer: () => getModel().currentBuffer ?? null,
          getCurrentBufferName: () => getModel().currentFilename ?? "*scratch*",
          getCurrentBufferPath: () => getModel().currentFilename,
          spawn: (argv: string[]) => {
            try {
              const proc = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
              return { pid: proc.pid };
            } catch (e) {
              return { error: e instanceof Error ? e : new Error(String(e)) };
            }
          },
        };
        // Assemble this contribution's Map from createBrowseUrlOps plus the
        // ts-open-external primitive. This is NOT the registry copy-loop
        // pattern (AC7.3) — it is a self-contained factory composing its own
        // contribution Map. The registry-level merge lives in
        // registerContributions and is the single authority for cross-
        // contribution composition.
        const ops: Map<string, TLispFunctionImpl> = new Map([
          ...createBrowseUrlOps(browseUrlDeps),
        ]);
        ops.set("ts-open-external", (args: TLispValue[]): Either<AppError, TLispValue> => {
          if (args.length !== 1) {
            return Either.left(createValidationError("ConstraintViolation", "ts-open-external requires 1 argument: url"));
          }
          if (args[0]!.type !== "string") {
            return Either.left(createValidationError("TypeError", "ts-open-external requires a string url"));
          }
          return tsOpenExternalOutcome(String(args[0]!.value), browseUrlDeps);
        });
        return ops;
      },
    },

    // ── SPEC-074: comment primitives ────────────────────────────────────
    // Factual line/region comment primitives driven by a per-major-mode
    // comment-syntax table. The user-facing comment-dwim / comment-region /
    // uncomment-region defuns live in src/tlisp/core/commands/comment.tlisp
    // and compose these primitives.
    {
      name: "comment",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createCommentOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          () => {
            const fn = ctx.getCurrentMajorMode;
            return fn ? fn() : "fundamental";
          },
        );
      },
    },

    // ── SPEC-075 / SPEC-076: T-Lisp evaluation primitives ───────────────
    // editor-eval-tlisp evaluates a form in the live interpreter; buffer-sexp-
    // before-point is the factual backward paren scan for eval-last-sexp. The
    // user-facing eval-expression / eval-last-sexp / eval-buffer defuns live in
    // src/tlisp/core/commands/eval.tlisp.
    {
      name: "eval",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createEvalOps({ access: ctx.access, evalTlisp: ctx.evalTlisp });
      },
    },

    // ── SPEC-080: transpose-chars + word case primitives ────────────────
    // case-ops.ts registers bare names (transpose-chars, upcase-word, etc.);
    // case.tlisp's defuns OWN those canonical user-facing names. To avoid a
    // defun+builtin name collision (the defun body would resolve its own
    // binding first → infinite recursion), the primitives are exposed under
    // `ts-` aliases here. The defuns delegate via (ts-<name>).
    {
      name: "case",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const ops = createCaseOps(
          ctx.access,
          (buffer) => { ctx.setCurrentBuffer(buffer); },
          (line) => { ctx.setCursorLine(line); },
          (column) => { ctx.setCursorColumn(column); },
        );
        // Re-key bare primitive names to the `ts-` aliases the T-Lisp defuns
        // call. Two names → one impl is a legitimate alias and lives inside
        // ONE contribution so it does not trip cross-contribution duplicate
        // detection.
        return new Map<string, TLispFunctionImpl>([
          ["ts-transpose-chars", ops.get("transpose-chars")!],
          ["ts-upcase-word", ops.get("upcase-word")!],
          ["ts-downcase-word", ops.get("downcase-word")!],
          ["ts-capitalize-word", ops.get("capitalize-word")!],
        ]);
      },
    },

    // ── SPEC-082: occur source-buffer bookkeeping ───────────────────────
    // Holds the occur-buffer ↔ source-buffer mapping the occur-jump command
    // needs. The factory takes no ctx members — the only state is its own
    // closure map. The user-facing occur / occur-jump / occur-prompt defuns
    // live in src/tlisp/core/commands/occur.tlisp.
    {
      name: "occur",
      factory: (_ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createOccurOps();
      },
    },

    // ── project (#164 Task 6-7: root detection + file discovery + search) ──
    {
      name: "project",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        return createProjectOps(
          () => ctx.access.getModel().currentFilename ?? undefined,
        );
      },
    },

    // ── shell (#164 Task 5: terminal primitives for shell-mode) ──
    // One TerminalManager per editor instance; shared across all terminal windows.
    {
      name: "shell",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        // Lazily create + cache the TerminalManager on the context (typed
        // contract: EditorAPIContext.terminalManager — #201)
        const tm = ctx.terminalManager ??= new TerminalManager();
        return createShellOps(tm, () => {
          // #203: the REAL terminal size — the old closure read
          // model.terminalWidth, a field that does not exist anywhere, so
          // every PTY was created 80x23 regardless of the pane ("view is
          // not full screen" in a large pane). ctx.terminal is the live
          // TerminalIO the frontend keeps updated via updateTerminalSize.
          const size = ctx.terminal.getSize();
          return { width: size.width, height: size.height };
        });
      },
    },

    // ── comint (#165: command-interpreter for REPLs + build tools) ──
    {
      name: "comint",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const cm = (ctx as any)._comintManager ??= new ComintManager();
        return createComintOps(
          ctx.access,
          cm,
          (name: string) => {
            // createBuffer: create a buffer with the given name via T-Lisp
            ctx.evalTlisp?.(`(buffer-create "${name}")`);
          },
          (name: string, text: string) => {
            // appendToBuffer: switch to the buffer, append the text at its
            // end, switch back. `buffer-append` adds to the current buffer.
            // (The form used `goto-char` and `buffer-end`, which do not exist:
            // every line of output failed, and nothing showed it.)
            const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
            // RFC-043, Phase 1, item 9: the output of a process is a callback.
            // An error T-Lisp did not handle goes through the one door.
            reportCallbackResult(ctx.reportCallbackError, ctx.evalTlisp?.(
              `(let ((cb (buffer-name))) (buffer-switch "${name}") (buffer-append "${escaped}") (if (not (string= cb "${name}")) (buffer-switch cb)))`,
            ));
          },
          () => {
            // Get current buffer name via T-Lisp (the interpreter knows)
            const r = ctx.evalTlisp?.("(buffer-name)");
            if (r && (r as any)._tag === "Right") return (r as any).right.value as string;
            return "*scratch*";
          },
        );
      },
    },

    // ── snippet (#167: yasnippet-style template expansion) ──
    {
      name: "snippet",
      factory: (ctx: EditorAPIContext): Map<string, TLispFunctionImpl> => {
        const sm = (ctx as any)._snippetManager ??= new SnippetManager();
        return createSnippetOps(
          ctx.access,
          sm,
          () => {
            const r = ctx.evalTlisp?.("(major-mode-get)");
            return r && (r as any)._tag === "Right" ? (r as any).right.value as string : "fundamental";
          },
          () => {
            const r = ctx.evalTlisp?.("(buffer-name)");
            return r && (r as any)._tag === "Right" ? (r as any).right.value as string : "*scratch*";
          },
        );
      },
    },
  ];
}

/**
 * Create count prefix operations for T-Lisp API
 * This is a separate function that requires editor instance access
 * @param editor - Editor instance with count management
 * @returns Map of count operation functions
 */
export function createCountAPI(editor: any): Map<string, TLispFunctionImpl> {
  const access: EditorModelAccess = {
    getModel: () => editor.getModel(),
    applyModel: (m) => { editor.applyModel(m); },
  };
  return createCountOps(access);
}
