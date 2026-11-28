import type { MinibufferRenderSegment, MinibufferRenderView } from "../../core/contracts/editor.ts";
import { style, type AnsiColor } from "../../steep/matcha.ts";
import { cursorCellOf, sliceToVisualWidth, stringWidth } from "./width.ts";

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
  // Widths are CELLS (#379): a wide character takes two. The cut falls
  // between characters: one that does not fit is left out whole.
  let remaining = Math.max(0, width);
  let output = "";
  for (const segment of segments) {
    if (remaining === 0) break;
    const text = sliceToVisualWidth(segment.text, remaining);
    output += style(text, faceStyle(segment.face, selected));
    remaining -= stringWidth(text);
  }
  if (remaining > 0) output += style(" ".repeat(remaining), faceStyle(undefined, selected));
  return output;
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
  const promptLine = sliceToVisualWidth(`${promptText}${" ".repeat(messageSpace)}${view.message}`, safeWidth);
  const lines: string[] = [
    style(promptLine + " ".repeat(safeWidth - stringWidth(promptLine)), { fg: "white" }),
  ];
  for (const row of view.rows) {
    lines.push(renderSegments(row.segments, row.selected, safeWidth));
  }

  return {
    lines,
    cursorRow: 0,
    // The cell where the next character starts (rule 1 of #379); a cursor
    // past the right edge stays on the last cell of the row, as before.
    cursorColumn: Math.max(0, Math.min(safeWidth - 1, cursorCellOf(promptText, view.prompt.length + view.inputPoint))),
  };
};
