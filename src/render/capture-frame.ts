/**
 * @file capture-frame.ts
 * @description Standalone render function that produces ANSI lines from EditorState.
 * Mirrors the TUI client's render() but returns strings instead of writing to a terminal.
 */

import type { EditorState } from "../core/contracts/editor.ts";
import { renderBufferLines, getVisibleViewportTop, getWrappedViewportTop, wordWrapActive } from "../frontend/render/buffer-lines.ts";
import { renderStatusLine } from "../frontend/render/status-line.ts";
import { renderCommandInput } from "../frontend/render/command-input.ts";
import { renderTabBarAnsi } from "../frontend/render/tab-bar.ts";
import { renderMinibuffer } from "../frontend/render/minibuffer.ts";
import { renderWhichKeyOverlay } from "../frontend/render/which-key-overlay.ts";
import { sliceToVisualWidth } from "../frontend/render/width.ts";
import { mergeFlashSpans } from "./flash-merge.ts";
import { computeHighlightSpans } from "../syntax/highlight-buffer.ts";
import { makeWikiLinkResolver } from "../syntax/wiki-link-faces.ts";
import { Either } from "../utils/task-either.ts";

/**
 * Render the current editor state into an array of ANSI-encoded lines.
 * Each line includes any syntax highlighting escape codes.
 */
export function captureFrame(state: EditorState, width: number, height: number): string[] {
  // #155: Terminal mode — render screen-buffer lines instead of editor buffer.
  // The terminal-handler routes keys to the PTY; the TerminalManager's screen
  // buffer holds the parsed ANSI output. Here we composite those lines.
  if (state.mode === "terminal") {
    return captureTerminalFrame(state, width, height);
  }

  const hasTabBar = (state.tabs?.length ?? 0) > 1;
  const tabBarHeight = hasTabBar ? 1 : 0;
  const minibuffer = state.minibufferView ? renderMinibuffer(state.minibufferView, width) : undefined;
  const commandHeight = minibuffer?.lines.length ?? ((state.mode === "command" || state.mode === "mx") ? 1 : 0);
  const bufferHeight = Math.max(1, height - 1 - commandHeight - tabBarHeight);

  // #321: wrap-aware top — spans must cover the range the wrapped render
  // actually walks (up to 2x the logical height under wrap).
  const vt = wordWrapActive(state)
    ? getWrappedViewportTop(state, bufferHeight, width)
    : getVisibleViewportTop(state, bufferHeight);
  const spanHeight = wordWrapActive(state) ? bufferHeight * 2 : bufferHeight;
  const getLine = (ln: number) => {
    const r = state.currentBuffer?.getLine(ln);
    return r && Either.isRight(r) ? r.right : "";
  };
  const syntaxSpans = state.currentBuffer
    ? computeHighlightSpans(
        getLine,
        vt,
        vt + spanHeight,
        state.currentFilename,
        // SPEC-118: dim dangling [[wiki-links]] (no-op for non-markdown langs).
        makeWikiLinkResolver(state.currentBuffer, state.currentFilename),
      )
    : undefined;
  // #231: merge the transient goggles flash on top of the syntax spans so
  // every capture-frame consumer (Steep embedded, capture RPC) shows it.
  const spans = mergeFlashSpans(syntaxSpans, state.flashSpans);

  const screen: string[] = [];

  if (hasTabBar) {
    screen.push(renderTabBarAnsi(state.tabs!, state.currentTabIndex ?? 0, width));
  }

  const bufferLines = renderBufferLines(state, width, bufferHeight, spans);
  for (const line of bufferLines) {
    screen.push(line);
  }

  if (minibuffer) {
    for (const line of minibuffer.lines) {
      screen.push(line);
    }
  } else if (state.mode === "command" || state.mode === "mx") {
    screen.push(renderCommandInput(state, width));
  } else if (state.statusMessage) {
    // BUG-76: echo row. The TUI client overlays the status message on the
    // last buffer line (height-2); captureFrame — used by the embedded Steep
    // frontend and `tmax --capture` — omitted it, so commands ran (messages
    // landed in *Messages*) but gave NO visible feedback. Mirror the TUI
    // exactly: same row, same truncation, overlay semantics (the message
    // replaces an existing text row).
    // #379: the budget is `width - 1` CELLS, and the cut falls between
    // characters (a wide character or an emoji is left out whole).
    const msg = sliceToVisualWidth(state.statusMessage, width - 1);
    const row = tabBarHeight + bufferHeight - 1;
    if (row >= 0 && row < screen.length) {
      screen[row] = msg;
    }
  }

  screen.push(renderStatusLine(state, width));

  // Which-key popup overlay on bottom of buffer area
  if (state.whichKeyActive && state.whichKeyPopup) {
    const overlayLines = renderWhichKeyOverlay(state.whichKeyPopup, width);
    const overlayStart = tabBarHeight + bufferHeight - overlayLines.length;
    for (let i = 0; i < overlayLines.length; i++) {
      const row = overlayStart + i;
      if (row >= tabBarHeight && row < tabBarHeight + bufferHeight) {
        screen[row] = overlayLines[i]!;
      }
    }
  }

  // SPEC-411 P1-9: no row is wider than the capture. Whoever drew the row - the
  // buffer, the tab bar, a prompt, the status line or the popup - it is cut to
  // the width here, once, at the door of the capture.
  return screen.map((row) => cutRow(row, width));
}

/**
 * #155: Render a terminal frame — screen-buffer lines + status line.
 * The terminal lines come from the TerminalManager's screen buffer (via the
 * shell-get-lines T-Lisp primitive). This function is called when
 * `state.mode === "terminal"`.
 *
 * Note: The screen buffer lives in the TerminalManager (not in EditorState),
 * so we can't access it directly from this pure render function. Instead, the
 * caller (editor.ts) populates `state.visibleLines` before calling captureFrame,
 * OR we read them via a callback. For the MVP, we check if the state already
 * has terminal lines; if not, we render a placeholder.
 *
 * The actual terminal-line injection happens in editor.ts's render path (it
 * calls shell-get-lines and stores the result). This function just formats them.
 */
function captureTerminalFrame(state: EditorState, width: number, height: number): string[] {
  const bufferHeight = Math.max(1, height - 1); // -1 for status line
  const screen: string[] = [];

  // Terminal lines are injected via state.visibleLines (set by editor.ts
  // before calling captureFrame, or by the daemon's render path).
  const terminalLines = (state as any).terminalLines as string[] | undefined;

  if (terminalLines && terminalLines.length > 0) {
    for (let i = 0; i < bufferHeight && i < terminalLines.length; i++) {
      const line = terminalLines[i] ?? "";
      // #205: slice by VISIBLE width — the rows are ANSI-styled (#202), so a
      // JS-length slice cuts inside escape sequences and loses visible
      // columns to the escape budget (claude's colored right border vanished).
      screen.push(line);
    }
  } else {
    // Placeholder when terminal lines aren't injected yet
    for (let i = 0; i < bufferHeight; i++) {
      screen.push("");
    }
  }

  // The status line, last; every row is cut to the width at the door.
  screen.push(renderStatusLine(state, width));
  return screen.map((row) => cutRow(row, width));
}

/**
 * SPEC-411 P1-9: one row of a capture, cut to the width with the renderer's
 * own tool for cells (it keeps the escape sequences whole, and a wide
 * character that does not fit is left out whole). The terminal client draws
 * its rows itself and is not touched. A cut can drop the reset a row ended
 * with and leave its colours open: for a row that carries colour codes the
 * reset is put back. A row without any is returned as it was cut.
 */
function cutRow(row: string, width: number): string {
  const cut = sliceToVisualWidth(row, width);
  if (cut.length === row.length) return row;
  return cut.includes("\x1b[") ? cut + "\x1b[0m" : cut;
}
