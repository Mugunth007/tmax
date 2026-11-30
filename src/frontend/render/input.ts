/**
 * Split batched input chunks from Ink into single-key events for T-Lisp.
 */
export const splitInputForTlisp = (input: string): string[] => Array.from(input);

const escapeSequenceMap: Readonly<Record<string, string>> = {
  // Arrows + navigation (CSI).
  "\x1b[A": "Up",
  "\x1b[B": "Down",
  "\x1b[C": "Right",
  "\x1b[D": "Left",
  "\x1b[5~": "PageUp",
  "\x1b[6~": "PageDown",
  "\x1b[3~": "\x7f",
  // Home / End (CSI + SS3 variants). #62 / BUG-50.
  "\x1b[H": "Home",
  "\x1b[F": "End",
  "\x1bOH": "Home",
  "\x1bOF": "End",
  // Ctrl-arrows (modifier 5).
  "\x1b[1;5A": "Ctrl-Up",
  "\x1b[1;5B": "Ctrl-Down",
  "\x1b[1;5C": "Ctrl-Right",
  "\x1b[1;5D": "Ctrl-Left",
  // Shift-arrows (modifier 2).
  "\x1b[1;2A": "Shift-Up",
  "\x1b[1;2B": "Shift-Down",
  "\x1b[1;2C": "Shift-Right",
  "\x1b[1;2D": "Shift-Left",
  // F-keys (F1-F4 SS3; F5-F12 CSI). #62 / BUG-50.
  "\x1bOP": "F1",
  "\x1bOQ": "F2",
  "\x1bOR": "F3",
  "\x1bOS": "F4",
  "\x1b[15~": "F5",
  "\x1b[17~": "F6",
  "\x1b[18~": "F7",
  "\x1b[19~": "F8",
  "\x1b[20~": "F9",
  "\x1b[21~": "F10",
  "\x1b[23~": "F11",
  "\x1b[24~": "F12",
};

/** The byte of Escape: the first byte of every sequence, and of an Alt chord. */
const ESCAPE = "\x1b";

/**
 * Is BYTE, when it follows an Escape in the same piece of input, the second half of an
 * Alt chord? Every printable byte of ASCII is, but `[`: it opens every sequence of the
 * table (ESC [ A is Up), so Escape and `[` is never a chord. (`O` opens F1 to F4 only:
 * those four are whole sequences, and a sequence the table knows is taken first.)
 *
 * Every other byte is a key of its own after the Escape: a control byte, another
 * Escape, and the first byte of a longer code.
 */
const isAltChordByte = (byte: string | undefined): boolean =>
  byte !== undefined && byte >= "\x20" && byte <= "\x7e" && byte !== "[";

export interface TerminalInputTokens {
  readonly keys: string[];
  readonly pending: string;
}

/**
 * Tokenize a terminal input chunk into editor keys while retaining an
 * incomplete escape sequence for the next chunk.
 */
export const tokenizeTerminalInput = (
  chunk: string,
  pending: string = "",
): TerminalInputTokens => {
  const input = pending + chunk;
  const keys: string[] = [];
  let index = 0;

  while (index < input.length) {
    const remaining = input.slice(index);
    const sequence = Object.keys(escapeSequenceMap).find(candidate =>
      remaining.startsWith(candidate)
    );
    if (sequence) {
      keys.push(escapeSequenceMap[sequence]!);
      index += sequence.length;
      continue;
    }

    // #399: an Escape and a printable byte of ASCII in the SAME piece of input are ONE
    // key — the Alt chord, which is how a terminal sends it (Escape, then the byte,
    // together). The editor names it: Escape and ":" is `M-:`. Three rules, in this order:
    // a sequence the table knows is that key (so ESC O P is F1, not M-O and P); then the
    // chord; then the start of a sequence that is no key by itself (ESC [), which waits
    // for the rest of its bytes. An Escape that is alone in its piece is the Escape key
    // at once (K6: no window), and a byte sent in another piece is a key of its own.
    if (remaining.startsWith(ESCAPE) && isAltChordByte(remaining[1])) {
      keys.push(remaining.slice(0, 2));
      index += 2;
      continue;
    }

    if (
      remaining.length > 1 &&
      Object.keys(escapeSequenceMap).some(candidate => candidate.startsWith(remaining))
    ) {
      return { keys, pending: remaining };
    }

    const codePoint = input.codePointAt(index);
    if (codePoint === undefined) break;
    const key = String.fromCodePoint(codePoint);
    index += key.length;

    if (key === "\r" || key === "\n") {
      keys.push("\n");
    } else if (key === "\b" || key === "\x7f") {
      keys.push("\x7f");
    } else {
      keys.push(key);
    }
  }

  return { keys, pending: "" };
};
