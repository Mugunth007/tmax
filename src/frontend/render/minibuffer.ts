import type { MinibufferRenderSegment, MinibufferRenderView } from "../../core/contracts/editor.ts";
import { style, type AnsiColor } from "../../steep/matcha.ts";
import { cursorCellOf, sliceFromVisualOffset, sliceToVisualWidth, stringWidth, tokenizeRow } from "./width.ts";

export interface RenderedMinibuffer {
  lines: string[];
  cursorRow: number;
  cursorColumn: number;
}

type MinibufferStyle = {
  fg?: AnsiColor;
  bg?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
  underline?: boolean;
};

const faceStyle = (face: string | undefined, selected: boolean): MinibufferStyle => {
  const base: MinibufferStyle = selected ? { bg: "blue" } : {};
  switch (face) {
    case "completion-match":
      return { ...base, bold: true, underline: true };
    case "annotation":
      return { ...base, dim: true };
    case "selected":
      return { ...base, bold: true };
    default:
      return base;
  }
};

const renderSegments = (
  segments: MinibufferRenderSegment[],
  selected: boolean,
  width: number,
): string => {
  // ONE STREAM OF TEXT (#379): the row is cut at the first character that
  // does not fit, whichever segment it is in, so that no later segment's
  // text stands in for a character that was left out. A character unit split
  // between two segments (a base and its mark, a pair, a ZWJ sequence) is
  // read whole, with the style of the segment its first character is in.
  const styles = segments.map(segment => faceStyle(segment.face, selected));
  const starts: number[] = [];
  let stream = "";
  for (const segment of segments) {
    starts.push(stream.length);
    stream += segment.text;
  }
  const ownerOf = (index: number): number => {
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1]! <= index) i++;
    return i;
  };

  const parts: string[] = [];
  let cell = 0;
  let run = "";
  let runOwner = -1;
  const closeRun = (): void => {
    if (run === "") return;
    parts.push(style(run, styles[runOwner]!));
    run = "";
  };
  for (const token of tokenizeRow(stream)) {
    if (token.kind === "unit" && cell + token.width > width) break;
    const owner = ownerOf(token.index);
    if (owner !== runOwner) {
      closeRun();
      runOwner = owner;
    }
    run += token.text;
    cell += token.width;
  }
  closeRun();

  const remaining = Math.max(0, width - cell);
  if (remaining > 0) parts.push(style(" ".repeat(remaining), faceStyle(undefined, selected)));
  return parts.join("");
};

/**
 * Draw a generic render-only minibuffer view produced by T-Lisp.
 */
export const renderMinibuffer = (
  view: MinibufferRenderView,
  width: number,
): RenderedMinibuffer => {
  const safeWidth = Math.max(1, width);
  // The prompt, the input and the message are laid out in cells (#379).
  const promptText = `${view.prompt}${view.input}`;
  const messageSpace = Math.max(1, safeWidth - stringWidth(promptText) - stringWidth(view.message));
  let promptLine = sliceToVisualWidth(`${promptText}${" ".repeat(messageSpace)}${view.message}`, safeWidth);
  // HELP2 (item G): when prompt and input are wider than the terminal, the
  // line is scrolled just enough to keep the CURSOR on screen — as in Emacs,
  // where the minibuffer scrolls to keep the point visible. Before, the line
  // was cut after its first cells: with a long path before a confirm
  // question, neither `Type yes to confirm:` nor the typed `yes` (the
  // cursor sits after it) could be seen.
  const cursorAt = cursorCellOf(promptText, view.prompt.length + view.inputPoint);
  const scrolled = Math.max(0, cursorAt - (safeWidth - 1));
  if (scrolled > 0) promptLine = sliceToVisualWidth(sliceFromVisualOffset(promptText, scrolled), safeWidth);
  const lines: string[] = [
    style(promptLine + " ".repeat(safeWidth - stringWidth(promptLine)), { fg: "white" }),
  ];
  for (const row of view.rows) {
    lines.push(renderSegments(row.segments, row.selected, safeWidth));
  }

  return {
    lines,
    cursorRow: 0,
    // The cell where the next character starts (rule 1 of #379), counted
    // from what is shown: on the last cell when the line is scrolled.
    cursorColumn: Math.max(0, Math.min(safeWidth - 1, cursorAt - scrolled)),
  };
};
