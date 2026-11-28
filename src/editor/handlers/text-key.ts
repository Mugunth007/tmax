/**
 * @file text-key.ts
 * @description #381 — the ONE answer to "is this key text?".
 *
 * A key of text goes into a buffer, a command line, a minibuffer or a
 * terminal. A key that is not text is a COMMAND key: Enter, Escape, Tab,
 * Backspace, an arrow, a Ctrl chord — or nothing at all.
 *
 * A key is TEXT when
 *   - it has at least one code point,
 *   - no code point is a control character: below 32, 127, and the C1 range
 *     128 to 159,
 *   - and it is not a key NAME.
 *
 * The length of the key in UTF-16 code units plays no part. An emoji is two
 * code units, a family emoji eleven: before #381 the handlers took one code
 * unit for one character, so an emoji was refused ("Unbound key") and the
 * replace mode and the `:` line refused é and 中 as well.
 *
 * The input layer delivers one key per code point, so a family emoji
 * arrives as four keys and a character with a combining mark as two: each is
 * text, and they land in order. A client or a test may also hand a whole
 * string: it is text when every code point is.
 */

/**
 * The names a key can carry instead of text. The editor's normalizer gives
 * the first four to control characters and escape sequences (Enter, Escape,
 * Backspace, Tab) and `C-x` / `M-x` to the chords; the input layer gives the
 * rest to the escape sequences of a terminal. A name is never text, even
 * when it is handed over as a key of its own (a test, a client).
 */
const KEY_NAMES: ReadonlySet<string> = new Set([
  "Enter", "Escape", "Backspace", "Tab", "Space", "Return",
  "Up", "Down", "Left", "Right",
  "PageUp", "PageDown", "Home", "End", "Delete", "Insert",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
]);

/** Is this code point a control character? */
function isControlCodePoint(code: number): boolean {
  return code < 32 || code === 127 || (code >= 128 && code <= 159);
}

/**
 * Is this key text?
 *
 * @param key - The key as it arrived
 * @param normalizedKey - The same key after the editor's normalizer: a
 *   control character or an escape sequence has a NAME there (Enter, Up,
 *   C-a, M-x); a printable key is its own name
 * @returns true when the key is text and may be inserted; false when it is
 *   a command key
 */
export function isTextKey(key: string, normalizedKey: string): boolean {
  if (key.length === 0) return false;
  // The normalizer named the key: it is a control character, an escape
  // sequence or a chord — a command key.
  if (key !== normalizedKey) return false;
  // A name handed over as a key (a letter is one key at a time: the word
  // `Enter` can only arrive as five keys E, n, t, e, r, which are text).
  if (KEY_NAMES.has(key) || key.startsWith("C-") || key.startsWith("M-") || key.startsWith("S-")) return false;
  for (const character of key) {
    if (isControlCodePoint(character.codePointAt(0)!)) return false;
  }
  return true;
}
