/**
 * @file update.ts
 * @description Elm Architecture "update" — a pure direct reducer.
 *
 * `update(model, msg): UpdateResult` is pure: no IO, no T-Lisp eval. Each
 * `case` returns a fresh model via immutable object/collection helpers (the
 * `patch()` helper runs the `State.modify` monadic pattern from
 * src/utils/state.ts), plus any requested Cmds. It does NOT return or expose
 * `State`; the State-monad requirement applies to editor API primitives in
 * `src/editor/api/*.ts` and the `tlisp-api.ts` adapter, not to this reducer.
 */

import type { Window, Tab, HighlightSpan } from "../../core/contracts/editor.ts";
import { State } from "../../utils/state.ts";
import { cursorOnCharacterBoundary, currentBufferNameOf } from "./model.ts";
import type { EditorModel } from "./model.ts";
import type { Msg } from "./messages.ts";
import type { Cmd } from "./cmd.ts";

export interface UpdateResult {
  readonly model: EditorModel;
  readonly cmds: readonly Cmd[];
}

const noCmds: readonly Cmd[] = Object.freeze([]);

/**
 * Return a new model with `fields` merged in, via the `State.modify` monadic
 * pattern from src/utils/state.ts.
 */
function patch(model: EditorModel, fields: Partial<EditorModel>): EditorModel {
  return State.modify<EditorModel>(m => ({ ...m, ...fields })).exec(model);
}

/** Immutable map entry upsert: returns a fresh Map. */
function withMapEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): Map<K, V> {
  const next = new Map(map);
  next.set(key, value);
  return next;
}

/** Pure reducer. Same (model, msg) always yields the same UpdateResult. */
export function update(model: EditorModel, msg: Msg): UpdateResult {
  switch (msg.type) {
    case "SetMode":
      return { model: patch(model, { mode: msg.mode }), cmds: noCmds };
    case "SetCurrentMajorMode":
      return { model: patch(model, { currentMajorMode: msg.mode }), cmds: noCmds };
    case "SetActiveMinorModes":
      return { model: patch(model, { activeMinorModes: [...msg.modes] }), cmds: noCmds };

    case "SetStatusMessage":
      return { model: patch(model, { statusMessage: msg.message }), cmds: noCmds };

    case "SetCommandLine":
      return { model: patch(model, { commandLine: msg.value }), cmds: noCmds };
    case "AppendCommandLine":
      return { model: patch(model, { commandLine: model.commandLine + msg.char }), cmds: noCmds };
    case "ClearCommandLine":
      return { model: patch(model, { commandLine: "" }), cmds: noCmds };
    case "SetMxCommand":
      return { model: patch(model, { mxCommand: msg.value }), cmds: noCmds };
    case "AppendMxCommand":
      return { model: patch(model, { mxCommand: model.mxCommand + msg.char }), cmds: noCmds };
    case "ClearMxCommand":
      return { model: patch(model, { mxCommand: "" }), cmds: noCmds };
    case "SetLastCommand":
      return { model: patch(model, { lastCommand: msg.command }), cmds: noCmds };

    case "SetCursorPosition":
      return { model: patch(model, { cursorPosition: cursorOnCharacterBoundary(model, msg.position) }), cmds: noCmds };
    case "SetViewport":
      return { model: patch(model, { viewportTop: msg.top, viewportLeft: msg.left }), cmds: noCmds };
    case "SetViewportTop":
      return { model: patch(model, { viewportTop: msg.top }), cmds: noCmds };
    case "SetViewportLeft":
      return { model: patch(model, { viewportLeft: msg.left }), cmds: noCmds };
    case "SetCursorFocus":
      return { model: patch(model, { cursorFocus: msg.focus }), cmds: noCmds };

    case "UpsertBuffer":
      return { model: patch(model, { buffers: withMapEntry(model.buffers ?? new Map(), msg.name, msg.buffer) }), cmds: noCmds };
    case "SetCurrentBuffer": {
      // #381: the text under the cursor can change with the buffer (a
      // substitute replaces the character at the cursor's column by a longer
      // one). The column is read by the cursor rule again; a command that
      // sets the cursor after this (the common case) says the last word.
      const patched = patch(model, { currentBuffer: msg.buffer });
      return { model: patch(patched, { cursorPosition: cursorOnCharacterBoundary(patched, patched.cursorPosition) }), cmds: noCmds };
    }
    case "SetBuffers":
      return { model: patch(model, { buffers: new Map(msg.buffers) }), cmds: noCmds };
    case "SetCurrentFilename":
      return { model: patch(model, { currentFilename: msg.filename }), cmds: noCmds };
    case "SetBufferModified":
      return { model: patch(model, { bufferModified: msg.modified }), cmds: noCmds };

    case "SetWhichKeyActive":
      return { model: patch(model, { whichKeyActive: msg.active }), cmds: noCmds };
    case "SetWhichKeyPrefix":
      return { model: patch(model, { whichKeyPrefix: msg.prefix }), cmds: noCmds };
    case "SetWhichKeyBindings":
      return { model: patch(model, { whichKeyBindings: [...msg.bindings] }), cmds: noCmds };
    case "SetWhichKeyTimeout":
      return { model: patch(model, { whichKeyTimeout: msg.timeout }), cmds: noCmds };
    case "SetWhichKeyPopup":
      return { model: patch(model, { whichKeyPopup: msg.popup }), cmds: noCmds };

    case "SetLspDiagnostics":
      return { model: patch(model, { lspDiagnostics: [...msg.diagnostics] }), cmds: noCmds };

    case "SetWindowLayout":
      return { model: patch(model, { windowLayout: msg.layout }), cmds: noCmds };
    case "SetWindows":
      return { model: patch(model, { windows: msg.windows.map((w: Window) => ({ ...w })) }), cmds: noCmds };
    case "SetCurrentWindowIndex":
      return { model: patch(model, { currentWindowIndex: msg.index }), cmds: noCmds };
    case "SetTabs":
      return { model: patch(model, { tabs: msg.tabs.map((t: Tab) => ({ ...t })) }), cmds: noCmds };
    case "SetCurrentTabIndex":
      return { model: patch(model, { currentTabIndex: msg.index }), cmds: noCmds };

    case "SetHighlightSpans":
      return { model: patch(model, { highlightSpans: msg.spans ? msg.spans.map((s: HighlightSpan[]) => [...s]) : undefined }), cmds: noCmds };
    case "SetFlashSpans":
      return { model: patch(model, { flashSpans: msg.spans ? msg.spans.map((s: HighlightSpan[]) => [...s]) : undefined }), cmds: noCmds };
    case "SetGhostText":
      return { model: patch(model, { ghostText: msg.text }), cmds: noCmds };
    case "SetGhostAnchor":
      return { model: patch(model, { ghostAnchor: { line: msg.line, column: msg.column } }), cmds: noCmds };
    case "SetSearchMatches":
      // SPEC-422: the ranges are cells of the buffer the search ran on: the name of that buffer goes with them.
      return { model: patch(model, { searchMatches: msg.matches ? [...msg.matches] : undefined, searchMatchesBuffer: currentBufferNameOf(model) }), cmds: noCmds };
    case "SetFoldRanges":
      return { model: patch(model, { foldRanges: new Map(msg.ranges) }), cmds: noCmds };

    case "SetDescribeKeyPending":
      return { model: patch(model, { describeKeyPending: msg.pending }), cmds: noCmds };
    case "SetDescribeFunctionPending":
      return { model: patch(model, { describeFunctionPending: msg.pending }), cmds: noCmds };
    case "SetAproposCommandPending":
      return { model: patch(model, { aproposCommandPending: msg.pending }), cmds: noCmds };

    case "SetMinibufferState":
      return { model: patch(model, { minibufferState: msg.state }), cmds: noCmds };
    case "SetMinibufferView":
      return { model: patch(model, { minibufferView: msg.view }), cmds: noCmds };

    case "SetConfig":
      return { model: patch(model, { config: { ...msg.config, keyBindings: { ...msg.config.keyBindings } } }), cmds: noCmds };

    case "SetEditorStateExternal": {
      const patched = patch(model, { ...msg.patch });
      // #381: a cursor that comes from outside (a client, a test) lands on a
      // character boundary too — the click of a mouse names a cell.
      if (msg.patch.cursorPosition === undefined) return { model: patched, cmds: noCmds };
      return { model: patch(patched, { cursorPosition: cursorOnCharacterBoundary(patched, msg.patch.cursorPosition) }), cmds: noCmds };
    }

    // ── Effect follow-ups (CHORE-42): pure model commits after runCmd ──
    // The Editor's openFile/saveFile success paths own buffer/metadata/window
    // setup because they mutate the shared `this.buffers` map — the reducer
    // must not disconnect it by returning a fresh Map. These cases only record
    // transient status / modified-flag state; the Editor reconciles the rest.
    case "OpenFileSucceeded":
      return { model: patch(model, { statusMessage: `Loaded ${msg.filename}` }), cmds: noCmds };
    case "OpenFileFailed":
      return { model: patch(model, { statusMessage: `Failed to open ${msg.filename}: ${describeError(msg.error)}` }), cmds: noCmds };
    case "SaveFileSucceeded":
      return { model: patch(model, { bufferModified: false, statusMessage: `Saved ${msg.filename}` }), cmds: noCmds };
    case "SaveFileFailed":
      return { model: patch(model, { statusMessage: `Failed to save ${msg.filename}: ${describeError(msg.error)}` }), cmds: noCmds };
    case "EvalTlispSucceeded":
      return { model, cmds: noCmds };
    case "EvalTlispFailed":
      return { model: patch(model, { statusMessage: `Eval failed: ${describeError(msg.error)}` }), cmds: noCmds };
    case "BackgroundCommandFailed":
      return { model: patch(model, { statusMessage: `Background command failed: ${describeError(msg.error)}` }), cmds: noCmds };

    // ── Effect initiators (CHORE-42): the reducer emits a real Cmd per Msg.
    // The drain runs each via `runCmd` and dispatches the follow-up Msg above.
    case "OpenFile":
      return { model, cmds: [{ tag: "OpenFile", commandId: msg.commandId, owner: msg.owner, filename: msg.filename }] };
    case "SaveFile":
      return { model, cmds: [{ tag: "SaveFile", commandId: msg.commandId, owner: msg.owner, filename: msg.filename, content: msg.content }] };
    case "EvalTlisp":
      return { model, cmds: [{ tag: "EvalTlisp", commandId: msg.commandId, owner: msg.owner, expr: msg.expr }] };
    case "EvalTlispAsync":
      return { model, cmds: [{ tag: "EvalTlispAsync", commandId: msg.commandId, owner: msg.owner, expr: msg.expr }] };
    case "LogMessage":
      return { model, cmds: [{ tag: "LogMessage", commandId: msg.commandId, owner: msg.owner, message: msg.message, level: msg.level }] };
    case "LogProgram":
      return { model, cmds: [{ tag: "LogProgram", commandId: msg.commandId, owner: msg.owner, category: msg.category, entry: msg.entry }] };

    case "CmdFailed": {
      const message = `${msg.commandTag} failed: ${describeError(msg.error)}`;
      return {
        model: patch(model, { statusMessage: message }),
        cmds: noCmds,
      };
    }

    default: {
      // Exhaustiveness guard: adding a Msg variant without a case fails typecheck.
      const _exhaustive: never = msg;
      void _exhaustive;
      return { model, cmds: noCmds };
    }
  }
}

function describeError(error: { message?: unknown } | unknown): string {
  if (error && typeof error === "object" && "message" in error && typeof (error as { message: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return String(error);
}
