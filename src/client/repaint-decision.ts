import type { EditorState } from "../core/contracts/editor.ts";

/**
 * @file repaint-decision.ts
 * @description #318 (codex r2 catch 2): the TUI poll's O(1) repaint
 * decision, extracted PURE so the decisive cases are pinnable in unit
 * tests — a transient-only change (spinner tick) must repaint while the
 * buffer revision stays fixed, and an unchanged pair must not. The poll
 * closure compared these fields inline; the semantics are identical.
 */

export interface RepaintSnapshot {
  bufferRevision: number;
  /** #318: the display-layer counter — the SECOND independent compare. */
  transientRevision: number;
  mode: string;
  viewportTop: number;
  statusMessage: string;
  cursorLine: number;
  cursorColumn: number;
  /** #231: flash spans compared by value (JSON) — onset, clear, AND
   * supersede re-render (two flashes within one poll window). */
  flashJson: string;
  /** SPEC-423: the spans of the faces: a page that sets its face changes no text. */
  faceJson: string;
  /** §8.8: ghost onset/clear/supersede. */
  ghostText: string | undefined;
  /** SPEC-421: the selection of the visual mode, compared by value — `C-v` inside the character
   * mode changes the selection and neither the cursor nor the mode. */
  selectionJson: string | undefined;
  /** SPEC-422: the matches of the search, compared by value — a letter that finds nothing
   * changes the matches and leaves the cursor where it was. */
  searchJson: string | undefined;
  /** SPEC-423, piece 2: the tokens of the lines a buffer declares in a language, compared by value — the
   * declaration changes no text, no cursor and no mode. */
  languageJson: string | undefined;
  /** #319: the transient segment STRING — frozen onset, clear, and any
   * served change repaint (a frozen frame the client never displays
   * must not slip through on an unchanged counter pair). */
  transientSegment: string | undefined;
}

export function repaintSnapshot(
  state: EditorState,
  bufferRevision: number,
  transientRevision: number,
): RepaintSnapshot {
  return {
    bufferRevision,
    transientRevision,
    mode: state.mode,
    viewportTop: state.viewportTop,
    statusMessage: state.statusMessage,
    cursorLine: state.cursorPosition.line,
    cursorColumn: state.cursorPosition.column,
    flashJson: JSON.stringify(state.flashSpans),
    faceJson: JSON.stringify(state.faceSpans),
    ghostText: state.ghostText,
    selectionJson: JSON.stringify(state.visualSelection),
    searchJson: JSON.stringify(state.searchMatches),
    languageJson: JSON.stringify(state.languageSpans),
    transientSegment: state.transientSegment,
  };
}

export function shouldRepaint(prev: RepaintSnapshot, next: RepaintSnapshot): boolean {
  return (
    prev.bufferRevision !== next.bufferRevision ||
    // #318: BOTH counters compared INDEPENDENTLY — a transient bump
    // (5→6) renders while the buffer revision stays put; no max(), no
    // missed transitions.
    prev.transientRevision !== next.transientRevision ||
    prev.mode !== next.mode ||
    prev.viewportTop !== next.viewportTop ||
    prev.statusMessage !== next.statusMessage ||
    prev.cursorLine !== next.cursorLine ||
    prev.cursorColumn !== next.cursorColumn ||
    prev.flashJson !== next.flashJson ||
    prev.faceJson !== next.faceJson ||
    prev.ghostText !== next.ghostText ||
    prev.selectionJson !== next.selectionJson ||
    prev.searchJson !== next.searchJson ||
    prev.languageJson !== next.languageJson ||
    // #319: segment onset (undefined → frozen string), clear (→
    // undefined), and any served change.
    prev.transientSegment !== next.transientSegment
  );
}

/**
 * #318 (codex r3): the spinner row is RESERVED from the buffer — while
 * the transient segment renders, the buffer loses its bottom row (the
 * persistent occupant must not obscure the last chat line for a whole
 * turn's duration; a momentary status message overlapping that row is
 * the pre-existing echo-area convention, but a minutes-long spinner is
 * not). The reservation holds for the WHOLE segment lifetime — status
 * messages render INTO the reserved row when present — so the layout
 * is stable (no per-message row flicker mid-turn).
 */
export function spinnerRowReserved(state: EditorState): boolean {
  return Boolean(
    state.transientSegment &&
    !state.minibufferView &&
    state.mode !== "command" &&
    state.mode !== "mx",
  );
}
