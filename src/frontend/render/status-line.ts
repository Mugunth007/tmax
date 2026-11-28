import type { EditorState } from "../../core/contracts/editor.ts";
import { style, stripAnsi, type AnsiColor } from "../../steep/matcha.ts";
import { sliceToVisualWidth, stringWidth } from "./width.ts";

export const modeDisplay: Record<EditorState["mode"], { text: string; color: AnsiColor }> = {
  normal: { text: "--NORMAL--", color: "green" },
  insert: { text: "--INSERT--", color: "yellow" },
  visual: { text: "--VISUAL--", color: "magenta" },
  command: { text: "--COMMAND--", color: "cyan" },
  mx: { text: "--M-X--", color: "blue" },
  replace: { text: "--REPLACE--", color: "magenta" },
  terminal: { text: "--TERMINAL--", color: "blue" },
};

function visibleLength(text: string): number {
  return stringWidth(stripAnsi(text)); // #379: in cells
}

function basename(path: string | undefined): string {
  if (!path) return "*scratch*";
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function renderStatusLine(state: EditorState, width: number): string {
  const mode = modeDisplay[state.mode];
  const left = style(mode.text, { fg: mode.color, bold: true });

  const majorModeRaw = state.currentMajorMode ?? "fundamental";
  const majorModeShort = majorModeRaw.replace(/-mode$/, "");

  const lighters = state.activeMinorModeLighters ?? [];
  const lighterStr = lighters.length > 0 ? ` (${lighters.join(" ")})` : "";

  const right = style(
    `L${state.cursorPosition.line + 1} C${state.cursorPosition.column + 1}`,
    { fg: "white" },
  ) + style(` [${majorModeShort}]${lighterStr}`, { fg: "cyan" });

  const leftLen = visibleLength(left);
  const rightLen = visibleLength(right);
  const centerSpace = Math.max(0, width - leftLen - rightLen);

  // #253: file buffers show their file; special buffers (*Help*, *scratch*)
  // carry no filename — fall back to the buffer NAME so the status line
  // names the buffer the user is actually looking at.
  const filename = basename(state.currentFilename ?? state.currentBufferName ?? "");
  const filenameLen = stringWidth(filename);

  let center: string;
  if (filenameLen <= centerSpace) {
    const padLeft = Math.floor((centerSpace - filenameLen) / 2);
    const padRight = centerSpace - filenameLen - padLeft;
    center = " ".repeat(padLeft) + style(filename, { fg: "white" }) + " ".repeat(padRight);
  } else if (centerSpace > 3) {
    // #379: the cut falls between characters; a wide character that does not
    // fit before the dots is left out, and the centre keeps its cells.
    const room = centerSpace - 3;
    const shown = sliceToVisualWidth(filename, room);
    center = style(shown + "...", { fg: "white" }) + " ".repeat(room - stringWidth(shown));
  } else {
    center = " ".repeat(centerSpace);
  }

  const line = `${left}${center}${right}`;
  return style(line, { bg: "blue" });
}
