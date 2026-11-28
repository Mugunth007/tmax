import type { EditorState } from "../../core/contracts/editor.ts";
import { style } from "../../steep/matcha.ts";
import { renderMinibuffer } from "./minibuffer.ts";
import { padAnsiToWidth, sliceToVisualWidth } from "./width.ts";

export function renderCommandInput(state: EditorState, width: number): string {
  if (state.minibufferView) {
    return renderMinibuffer(state.minibufferView, width).lines.at(-1) ?? "";
  }
  const input = state.mode === "mx" ? `M-x ${state.mxCommand}` : `:${state.commandLine}`;
  // #379: the budget is `width - 1` CELLS (the last cell is the cursor's),
  // and the cut falls between characters.
  const clipped = sliceToVisualWidth(input, Math.max(0, width - 1));
  const padded = padAnsiToWidth(clipped, Math.max(0, width - 1));

  return `${style(padded, { fg: "white" })}${style(" ", { fg: "black", bg: "white" })}`;
}
