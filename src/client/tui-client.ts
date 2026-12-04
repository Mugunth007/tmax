#!/usr/bin/env bun
/**
 * @file tui-client.ts
 * @description TUI client that connects to a running tmax daemon and renders
 * the editor using native ANSI escape sequences (Steep-style rendering).
 */

import { RemoteEditor } from "../editor/remote-editor.ts";
import { renderBufferLines, getVisibleViewportTop, getWrappedViewportTop, getWrappedCursorRow, getWrappedCursorColumn, getCursorScreenOffset, wordWrapActive } from "../frontend/render/buffer-lines.ts";
import { mergeFlashSpans } from "../render/flash-merge.ts";
export { mergeFlashSpans };
import { renderStatusLine } from "../frontend/render/status-line.ts";
import { renderCommandInput } from "../frontend/render/command-input.ts";
import { tokenizeTerminalInput } from "../frontend/render/input.ts";
import { renderTabBarAnsi } from "../frontend/render/tab-bar.ts";
import type { EditorState } from "../core/contracts/editor.ts";
import { renderMinibuffer } from "../frontend/render/minibuffer.ts";
import { sliceToVisualWidth } from "../frontend/render/width.ts";
import { renderWhichKeyOverlay } from "../frontend/render/which-key-overlay.ts";
import { computeHighlightSpans } from "../syntax/highlight-buffer.ts";
import { makeWikiLinkResolver } from "../syntax/wiki-link-faces.ts";
import type { HighlightSpan } from "../core/contracts/editor.ts";
import { Either } from "../utils/task-either.ts";
import { repaintSnapshot, shouldRepaint, spinnerRowReserved } from "./repaint-decision.ts";
import { runReconnectLadder, withAttemptDeadline, fitBanner, type LadderHandle } from "./reconnect.ts";

function enterAltScreen() {
  process.stdout.write("\x1b[?1049h");
  process.stdout.write("\x1b[2J\x1b[H");
  process.stdout.write("\x1b[?25l");
}

function exitAltScreen() {
  process.stdout.write("\x1b[?25h");
  process.stdout.write("\x1b[?1049l");
}

function clearScreen() {
  process.stdout.write("\x1b[2J\x1b[H");
}

function writeAt(row: number, col: number, text: string) {
  process.stdout.write(`\x1b[${row + 1};${col + 1}H${text}`);
}

function moveTo(row: number, col: number) {
  process.stdout.write(`\x1b[${row + 1};${col + 1}H`);
}

function getDims() {
  return {
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
  };
}

/** BANNER on ROW: cut to the terminal's width, the rest of the row cleared. Nothing when
 *  there is no banner. */
function drawBanner(banner: string | undefined, row: number, width: number): void {
  if (banner === undefined) return;
  writeAt(row, 0, fitBanner(banner, width) + "\x1b[K");
}

/** Draw STATE. BANNER tells the user the client is not listening (it is reconnecting, or has
 *  given up), so it goes in the frame's INPUT line — the command line, the minibuffer's
 *  prompt line, a terminal's last row — and it is drawn last, in every kind of frame: keys
 *  are swallowed from the moment it goes up, and whatever it covers is dead input until it
 *  goes. (It used to ride `statusMessage`, a row that command, M-x, minibuffer and terminal
 *  frames never draw — there the banner was invisible. #301.) */
function render(state: EditorState, banner?: string) {
  const { width, height } = getDims();

  // #201 (BUG-84): terminal mode renders the daemon's PTY screen — not the
  // editor buffer — plus the status line and the PTY's own cursor.
  const termLines = state.terminalLines;
  if (state.mode === "terminal" && termLines) {
    clearScreen();
    // #202: lines are ANSI-styled — never .slice() them (that can cut an
    // escape sequence mid-code). The PTY's width matches the pane (resize
    // forwards), so rows are already width-bounded.
    termLines.slice(0, height - 1).forEach((line, i) => writeAt(i, 0, line));
    writeAt(height - 1, 0, renderStatusLine(state, width));
    const tc = state.terminalCursor;
    if (tc) moveTo(Math.max(0, Math.min(height - 2, tc.row)), Math.max(0, Math.min(width - 1, tc.col)));
    drawBanner(banner, height - 2, width);
    return;
  }

  const hasTabBar = (state.tabs?.length ?? 0) > 1;
  const tabBarHeight = hasTabBar ? 1 : 0;
  const minibuffer = state.minibufferView ? renderMinibuffer(state.minibufferView, width) : undefined;
  const commandHeight = minibuffer?.lines.length ?? ((state.mode === "command" || state.mode === "mx") ? 1 : 0);
  // #318 (codex r3): while the spinner renders, its row is RESERVED
  // from the buffer — the last chat line stays visible for the whole
  // turn (the row is given back when the segment clears).
  const spinnerRow = spinnerRowReserved(state) ? 1 : 0;
  const bufferHeight = Math.max(1, height - 1 - commandHeight - tabBarHeight - spinnerRow);
  // #321: wrap-aware top — spans cover the range the wrapped render walks.
  const vt = wordWrapActive(state)
    ? getWrappedViewportTop(state, bufferHeight, width)
    : getVisibleViewportTop(state, bufferHeight);
  const spanHeight = wordWrapActive(state) ? bufferHeight * 2 : bufferHeight;
  const getLine = (ln: number) => {
    const r = state.currentBuffer?.getLine(ln);
    return r && Either.isRight(r) ? r.right : "";
  };
  let spans = state.currentBuffer
    ? computeHighlightSpans(
        getLine,
        vt,
        vt + spanHeight,
        state.currentFilename,
        // SPEC-118: dim dangling [[wiki-links]] (no-op for non-markdown langs).
        makeWikiLinkResolver(state.currentBuffer, state.currentFilename),
      )
    : undefined;

  // Dim the splash screen in *scratch* (like vim's intro). Client-side detection:
  // no filename + line 0 starts with "  tmax" = the splash sentinel.
  if (!state.currentFilename && getLine(0)?.startsWith("  tmax")) {
    spans = [];
    for (let i = vt; i < vt + bufferHeight; i++) {
      const lineText = getLine(i);
      spans.push(lineText
        ? [{ start: 0, end: lineText.length, style: { dim: true } }]
        : []);
    }
  }
  // #231: merge the transient goggles flash spans (from render-state) on top.
  spans = mergeFlashSpans(spans, state.flashSpans);
  // SPEC-423: the faces of the ranges of the buffer go under the tokens and the flash, merged
  // per window by renderBufferLines (a pane draws the faces of its own buffer).
  const lines = renderBufferLines(state, width, bufferHeight, spans, state.faceSpans);

  clearScreen();
  if (hasTabBar) {
    writeAt(0, 0, renderTabBarAnsi(state.tabs!, state.currentTabIndex ?? 0, width));
  }
  lines.forEach((line, i) => writeAt(i + tabBarHeight, 0, line));

  if (minibuffer) {
    const start = height - 1 - minibuffer.lines.length;
    minibuffer.lines.forEach((line, index) => writeAt(start + index, 0, line));
  } else if (state.mode === "command" || state.mode === "mx") {
    writeAt(height - 2, 0, renderCommandInput(state, width));
  } else if (state.statusMessage) {
    // #318 (gate r2): status messages WIN over the spinner — a running
    // thread must not hide "Fikra: approve …" or error feedback.
    // #379: the budget is `width - 1` CELLS, and the cut falls between characters.
    const msg = sliceToVisualWidth(state.statusMessage, width - 1);
    writeAt(height - 2, 0, msg + "\x1b[K");
  } else if (state.transientSegment) {
    // #318: the transient spinner row (the viewed thread is running) —
    // only when no status message holds the row. Trailing \x1b[K so a
    // shorter spinner row clears the previous longer row's tail.
    const msg = sliceToVisualWidth(state.transientSegment, width - 1);
    writeAt(height - 2, 0, msg + "\x1b[K");
  }

  writeAt(height - 1, 0, renderStatusLine(state, width));

  // Which-key popup overlay on bottom of buffer area
  if (state.whichKeyActive && state.whichKeyPopup) {
    const overlayLines = renderWhichKeyOverlay(state.whichKeyPopup, width);
    const overlayStart = tabBarHeight + bufferHeight - overlayLines.length;
    overlayLines.forEach((line, i) => writeAt(overlayStart + i, 0, line));
  }

  // Last, so nothing draws over it. A minibuffer's input line is its prompt line, the first
  // of its rows; every other frame's is the row above the mode line.
  drawBanner(banner, minibuffer ? height - 1 - minibuffer.lines.length : height - 2, width);

  if (minibuffer) {
    moveTo(height - 1 - minibuffer.lines.length + minibuffer.cursorRow, minibuffer.cursorColumn);
  } else {
    // #321 (codex): the hardware cursor rides the WRAPPED layout (the
    // renderer advances the top wrap-awarely — a logical row put it on the
    // wrong screen line). The COLUMN keeps the logical path's gutter-
    // aware math in both modes.
    const cursorRow = Math.max(0, Math.min(bufferHeight - 1,
      wordWrapActive(state) ? getWrappedCursorRow(state, bufferHeight, width) : getCursorScreenOffset(state, bufferHeight, width).row));
    const cursorCol = Math.max(0, Math.min(width - 1,
      wordWrapActive(state) ? getWrappedCursorColumn(state, width) : getCursorScreenOffset(state, bufferHeight, width).col));
    moveTo(cursorRow + tabBarHeight, cursorCol);
  }
}

const DISCONNECTED_STATUS = "daemon disconnected — press q or Esc to quit";

/** Draw STATE under BANNER (none when undefined). Before the daemon has sent any state — the
 *  socket can be lost mid-handshake (#301) — there is no frame to draw a banner over, so the
 *  screen is blank except for that line. */
function showState(state: EditorState | undefined, banner?: string): void {
  if (!state) {
    // The banner fits this terminal like any other (grading round 3): in a narrow one the
    // line would otherwise wrap.
    clearScreen();
    writeAt(0, 0, fitBanner(banner ?? "", getDims().width) + "\x1b[K");
    return;
  }
  render(state, banner);
}

// #250: exported so main.ts can route the launcher's internal --tui-client
// child-process flag here (the compiled binary re-execs itself for TUI
// attach). `import.meta.main` below keeps direct `bun tui-client.ts` runs
// working.
export async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    console.log(`
tmax-tui - TUI client for tmax daemon

Usage: tmax-tui [options]

Options:
  -s, --socket PATH   Custom socket path
  --workspace NAME    Connect to workspace
  -h, --help          Show this help message

Requires a running tmax daemon. Start one with:
  tmax --daemon
    `);
    process.exit(0);
  }

  let socketPath: string | undefined;
  let workspaceId: string | undefined;
  const socketIndex = args.indexOf("-s");
  if (socketIndex !== -1) socketPath = args[socketIndex + 1];
  const socketArgIndex = args.indexOf("--socket");
  if (socketArgIndex !== -1) socketPath = args[socketArgIndex + 1];
  const workspaceIndex = args.indexOf("--workspace");
  if (workspaceIndex !== -1) workspaceId = args[workspaceIndex + 1];

  const remote = new RemoteEditor(socketPath, workspaceId);

  const cannotConnect = (error: unknown): never => {
    console.error("Error: Cannot connect to tmax daemon.");
    console.error("Start one with: tmax --daemon");
    console.error(`Details: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  };

  try {
    await remote.start();
  } catch (error) {
    // A daemon that was never reached is fatal. So is any failure that leaves the socket
    // alive (a refused handshake, a daemon that accepts and never answers). But a connection
    // that was made and then lost — before the handshake's reply as much as after it — is the
    // transient loss this feature exists for: fall through to the loop, whose poll notices
    // the dead socket and starts the ladder. The client has an empty state to show until the
    // re-attach brings the real one. (The frame used to be the signal, so a socket lost while
    // the FIRST reply was awaited ended the client.)
    if (!remote.everConnected || remote.isConnected) cannotConnect(error);
  }

  // #301: a socket that drops DURING STARTUP is a transient loss like any other — the live
  // incident was same-second connect/disconnect pairs. These events are awaited before the
  // poll loop and the key loop exist, so a rejection used to escape main() and END the
  // client instead of starting the ladder. Only a DEAD socket is survivable here; any other
  // failure is still fatal. The re-attach repeats this lifecycle for the new frame.
  const startupEvent = async (event: string): Promise<void> => {
    try {
      await remote.sendEvent(event, { terminalSize: getDims() });
    } catch (error) {
      if (remote.isConnected) throw error;
    }
  };
  try {
    await startupEvent("tui-started");
  } catch (error) {
    cannotConnect(error);
  }

  enterAltScreen();

  let pollInterval: ReturnType<typeof setInterval> | undefined;

  const cleanup = () => {
    if (pollInterval) clearInterval(pollInterval);
    void remote.sendEvent("shutdown").catch(() => undefined);
    exitAltScreen();
    if (typeof process.stdin.setRawMode === "function") {
      process.stdin.setRawMode(false);
    }
    process.stdin.pause();
  };

  process.on("SIGINT", () => { cleanup(); process.exit(0); });
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });
  process.on("exit", cleanup);

  // The last state the daemon sent. UNDEFINED until one arrives: the socket can be lost
  // mid-handshake (#301), and the ladder must be able to run before there is a frame.
  let lastState: EditorState | undefined = remote.hasState ? remote.getEditorState() : undefined;
  let disconnected = false;  // set when the daemon socket drops (BUG-36 / #54)
  // The banner the client gave up with: the ladder's end or a protocol mismatch. It stays
  // until quit, through every redraw — a resize must not replace a mismatch with the
  // generic text (grading round 2).
  let givenUpBanner: string | undefined;
  // #301: the reconnect ladder — a transient socket loss retries (backoff
  // 250ms→2s, 30s, total) instead of giving up; q/Esc cancels; the user is a
  // passenger during reconnect (input banner-swallowed, nothing queued).
  let reconnectLadder: LadderHandle | undefined;
  /** The client has given up: the ladder is over for good, BANNER names why and stays until
   *  quit — and the socket goes, including a re-attach still in flight. A client that has
   *  given up holds no socket: with one, a late reply or the poll repaints a normal frame
   *  over the banner while every key but q and Esc is swallowed (#301, gate r4). */
  const giveUp = (banner: string): void => {
    reconnectLadder?.cancel();
    reconnectLadder = undefined;
    disconnected = true;
    givenUpBanner = banner;
    pendingInput = ""; // nothing typed before or under the banner is completed afterwards
    remote.abort();
    showState(lastState, banner);
  };
  const startReconnect = (): void => {
    if (reconnecting() || disconnected) return;
    // The start of an escape sequence typed before the loss is not completed by bytes
    // typed after the recovery (nothing is queued across an outage).
    pendingInput = "";
    // The banner goes up the moment the loss is noticed — not at the ladder's first tick,
    // which is a second away, and a hanging first attempt's whole deadline away. Keys are
    // passenger input from this moment, and for exactly as long as the banner is up.
    showState(lastState, "reconnecting…");
    reconnectLadder = runReconnectLadder({
      onTick: (elapsed, total) => showState(lastState, `reconnecting… (${elapsed}s/${total}s)`),
      // The terminal size rides along: the re-attached client is a NEW frame,
      // and the daemon sizes and readies a frame only from lifecycle events.
      // No single attempt may eat the ladder's budget: past its deadline it is
      // abandoned and its socket goes, so the daemon drops the half-made frame
      // and nothing arrives late into a ladder that has moved on.
      attempt: () => withAttemptDeadline(
        () => remote.reconnect({ terminalSize: getDims() }).then((state) => { lastState = state; }),
        () => remote.abort(),
      ).catch((e: unknown) => {
        // A successful connect yielding a version mismatch is PERMANENT —
        // banner names it, no retry loop (the ladder is cancelled; the
        // reject handler's active-guard prevents further steps).
        if ((e as { code?: string }).code === "PROTOCOL_MISMATCH") {
          giveUp(`daemon ${(e as Error).message}`);
        }
        throw e;
      }),
      onSuccess: () => { reconnectLadder = undefined; showState(lastState); },
      onExhausted: () => giveUp(DISCONNECTED_STATUS),
    });
  };
  const reconnecting = (): boolean => (reconnectLadder?.running ?? false);
  try {
    showState(lastState);
    await startupEvent("first-render");

    if (typeof process.stdin.setRawMode !== "function") {
      throw new Error("stdin raw mode is unavailable");
    }

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    await startupEvent("raw-mode-ready");
  } catch (error) {
    await remote.sendEvent("error", { message: String(error), phase: "startup" }).catch(() => undefined);
    throw error;
  }

  // Poll for external changes every 200ms. O(1) change detection (issue #46):
  // compare the daemon-side bufferRevision plus the display fields the render
  // actually depends on — never JSON.stringify the whole (potentially large)
  // state. #318 (codex r2): the decision lives in the PURE shouldRepaint —
  // pinned by unit tests (a transient-only change renders while the buffer
  // revision stays fixed; an unchanged pair does not).
  let lastSnap = lastState ? repaintSnapshot(lastState, -1, -1) : undefined; // -1 forces a first render
  pollInterval = setInterval(async () => {
    try {
      if (!lastState) {
        // No state yet (the socket was lost mid-handshake): nothing to poll. The
        // ladder below brings the first one.
        if (!remote.isConnected && !disconnected && !reconnecting()) startReconnect();
        return;
      }
      // While the ladder runs it owns the screen. Its re-attach re-opens the socket BEFORE
      // it has re-synced, and a poll landing in that gap used to paint a normal, un-bannered
      // frame while keys were still being swallowed (found by the real-TUI test).
      if (reconnecting()) return;
      const current = await remote.refreshState();
      const snap = repaintSnapshot(current, remote.lastBufferRevision, remote.lastTransientRevision);
      if (!lastSnap || shouldRepaint(lastSnap, snap)) {
        lastSnap = snap;
        lastState = current;
        render(current);
        await remote.sendEvent("render", { terminalSize: getDims() });
      }
    } catch (error) {
      // Daemon socket dropped: surface a visible banner. The socket is nulled
      // on close (BUG-36), so refreshState now rejects FAST instead of hanging
      // 30s. Do NOT round-trip an error event — the socket is dead. #54.
      if (!remote.isConnected && !disconnected && !reconnecting()) {
        startReconnect();
      }
    }
  }, 200);

  let pendingInput = "";

  process.stdin.on("data", async (chunk: string) => {
    try {
      const tokens = tokenizeTerminalInput(chunk, pendingInput);
      pendingInput = tokens.pending;
      // Under the banner the client is deaf — to the START of an escape sequence too.
      // Kept, it was completed by bytes typed after the recovery into one key that
      // began under the banner (grading round 2).
      if (reconnecting() || disconnected) pendingInput = "";
      for (const key of tokens.keys) {
        // Daemon gone: quit LOCALLY on q / Esc (no round-trip to a dead socket).
        // BUG-36 / #54.
        if (disconnected) {
          if (key === "q" || key === "\x1b") {
            cleanup();
            process.exit(0);
          }
          continue;
        }
        // #301: reconnecting — q/Esc cancels the ladder immediately; every
        // other key is banner-swallowed (keystrokes queue NOTHING — no
        // lost-input illusion; the user is a passenger during reconnect).
        if (reconnecting()) {
          if (key === "q" || key === "\x1b") {
            giveUp(DISCONNECTED_STATUS);
          } else {
            showState(lastState, "reconnecting…");
          }
          continue;
        }
        const state = await remote.handleKey(key);
        lastState = state;
        render(state);
        await remote.sendEvent("render", { terminalSize: getDims() });
      }
    } catch (error) {
      if (error instanceof Error && error.message === "EDITOR_QUIT_SIGNAL") {
        cleanup();
        process.exit(0);
      }
      if (!remote.isConnected) {
        // A keypress hit the dead socket before the poll noticed — start
        // the reconnect ladder (or stay bannered if already retrying).
        // BUG-36 / #54 lineage; #301 adds the ladder. BUG-36 / #54.
        if (!reconnecting() && !disconnected) startReconnect();
      } else {
        await remote.sendEvent("error", { message: String(error), phase: "keypress" }).catch(() => undefined);
        render({ ...remote.getEditorState(), statusMessage: `Error: ${String(error)}` } as EditorState);
      }
    }
  });

  // Handle terminal resize. During an outage, and after the client has given up, the redraw
  // keeps the banner: every frame is bannered until the client is listening again.
  process.stdout.on("resize", () => {
    showState(lastState, givenUpBanner ?? (reconnecting() ? "reconnecting…" : undefined));
    void remote.sendEvent("resize", { terminalSize: getDims() }).catch(() => undefined);
  });
}

if (import.meta.main) {
  main().catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
  });
}

// SPEC-423: the drawing of one frame, for the tests of a face (the terminal client draws a
// face). It is the function of the client itself; nothing else calls it.
export { render as renderFrame };
