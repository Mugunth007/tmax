/**
 * @file terminal-handler.ts
 * @description Terminal mode key handler — routes keystrokes to the PTY.
 * Activated when the editor mode is "terminal" (set by M-x shell).
 * C-\ exits terminal mode back to normal editor mode.
 * @see SPEC-097 RFC-014A
 */

import type { EditorDispatchPort } from "./editor-dispatch-port.ts";
import { isTextKey } from "./text-key.ts";

/** Map normalized key names to the bytes a PTY expects. Exported for its own test. */
export function keyToPtyBytes(normalizedKey: string, rawKey: string): string | null {
  // C-\ is the escape hatch — handled by the caller, not here
  switch (normalizedKey) {
    case "Enter": return "\r";
    case "Backspace": return "\x7f";
    case "Tab": return "\t";
    case "Escape": return "\x1b";
    case "Up": return "\x1b[A";
    case "Down": return "\x1b[B";
    case "Right": return "\x1b[C";
    case "Left": return "\x1b[D";
    case "Home": return "\x1b[H";
    case "End": return "\x1b[F";
    case "PageUp": return "\x1b[5~";
    case "PageDown": return "\x1b[6~";
    case "Delete": return "\x1b[3~";
    // Ctrl combos → control bytes
    case "C-c": return "\x03";
    case "C-d": return "\x04";
    case "C-z": return "\x1a";
    case "C-l": return "\x0c";
    case "C-a": return "\x01";
    case "C-e": return "\x05";
    case "C-k": return "\x0b";
    case "C-u": return "\x15";
    case "C-w": return "\x17";
    case "C-r": return "\x12";
    case "C-s": return "\x13";
    case "C-n": return "\x0e";
    case "C-p": return "\x10";
    case "C-f": return "\x06";
    case "C-b": return "\x02";
    case "C-g": return "\x07";
    case "C-v": return "\x16";
    default:
      // Text → send as it is (#381: an emoji is text too, not one UTF-16 unit only)
      if (isTextKey(rawKey, normalizedKey)) return rawKey;
      // Other Ctrl combos: C-x where x is a-z → control byte 1-26
      if (normalizedKey.length === 3 && normalizedKey.startsWith("C-")) {
        const ch = normalizedKey[2]!.toLowerCase();
        if (ch >= "a" && ch <= "z") return String.fromCharCode(ch.charCodeAt(0) - 96);
      }
      // #399: an Alt key — `M-<byte>`, the editor's name for Escape and a printable byte
      // — goes to the shell as those two bytes, the way a terminal sends an Alt chord.
      // Bound in a keymap or not: the shell decides what the key means there.
      const alt = /^M-(.)$/.exec(normalizedKey);
      if (alt) return "\x1b" + alt[1];
      return null;
  }
}

/**
 * Handle a key in terminal mode. Routes it to the active terminal's PTY.
 * C-\ exits terminal mode (back to normal editor mode).
 */
export async function handleTerminalMode(editor: EditorDispatchPort, key: string, normalizedKey: string): Promise<void> {
  const interp = editor.getInterpreter();

  // C-\ is the escape hatch — exit terminal mode
  if (normalizedKey === "C-\\") {
    // Clear the active terminal reference + return to normal mode
    interp.execute("(shell-exit)");
    return;
  }

  // Get the active terminal ID from shell.tlisp's exported getter
  // (#201: boundp is not a builtin — this lookup ALWAYS errored before, so
  // keys never reached the PTY).
  const result = interp.execute("(shell-active-terminal-id)") as any;
  const terminalId = result?._tag === "Right" && result.right?.type === "string" ? result.right.value : null;

  if (!terminalId || typeof terminalId !== "string") {
    // No active terminal — bail to normal mode
    editor.applyUpdate({ type: "SetMode", mode: "normal" });
    return;
  }

  // Map key to PTY bytes
  const bytes = keyToPtyBytes(normalizedKey, key);
  if (bytes !== null) {
    // Send to PTY via the shell-send primitive
    const escaped = bytes.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    interp.execute(`(shell-send "${terminalId}" "${escaped}")`);
  }
}
