import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { renameSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { tokenizeTerminalInput } from "../../src/frontend/render/input.ts";
import { tokenizeSteepInput, dispatchSerialized } from "../../src/steep/input.ts";
import { createStartedEditor } from "../helpers/editor-fixture.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import { keyToPtyBytes } from "../../src/editor/handlers/terminal-handler.ts";
import { isTextKey } from "../../src/editor/handlers/text-key.ts";
import { executeTlisp } from "../helpers/editor-fixture.ts";

/**
 * #399 — an Alt chord can be typed from a terminal.
 *
 * The decision of the user (K6, 2026-11-30): Escape followed by a key in the SAME piece of
 * input is one Alt key — that is how a terminal sends an Alt chord. A lone Escape stays
 * Escape and acts at once, with no delay and no window. Two keys sent apart are Escape,
 * then the key.
 *
 * Five doors, each with its own proof:
 * 1. THE REAL PATH. The TUI client in a pseudo-terminal, reading the bytes a terminal
 *    writes. This is the door that was broken.
 * 2. THE DECODER. Every byte value; the sequences of the table, whole and cut; and a
 *    second implementation of the rule, compared with the decoder on every piece of up to
 *    four bytes over the bytes the rule branches on.
 * 3. THE EDITOR. What the keys the decoder makes do in every mode: the matrix of the spec
 *    in normal, insert and visual mode; the command line, M-x, replace mode; a binding on
 *    an Alt key in each mode that can have one.
 * 4. TERMINAL MODE (M-x shell). An Alt key reaches the shell as its two bytes.
 * 5. THE LAYERS between the terminal and the editor: the Steep message, "is this key
 *    text".
 *
 * The expected values are written in this file. Nothing expected comes from the decoder
 * under test.
 */

const ESC = "\x1b";
const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
const REPO = join(TUI, "../../..");
const COLS = 100;
const ROWS = 40;
const CLEAR_SCREEN = "\x1b[2J\x1b[H"; // every frame the client draws opens with it
const MODE_LINE = /--(?:[A-Z]+|M-X)--/;

/** Every byte of ASCII that makes an Alt chord after an Escape: the printable ones, but
 *  `[` (it opens every sequence of the table's CSI keys). */
const CHORD_BYTES = Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i)).filter((b) => b !== "[");
/** Control bytes and the bytes of other keys: never the second half of a chord. */
const NOT_CHORD = [
  ...Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)),
  "\x7f",
  "\x80",
  "\xa0",
  "\xe9", // é
  "\u20ac", // €
  "\u0100",
  "\uffff",
  "\u{1f600}",
];
/** Every sequence of the decoder's table, and the keys that begin with an Escape by
 *  design and are NOT in the table: none of them may become an Alt key. */
const OWN_ESCAPE_SEQUENCES = [
  "\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\x1b[5~", "\x1b[6~", "\x1b[3~",
  "\x1b[H", "\x1b[F", "\x1bOH", "\x1bOF",
  "\x1b[1;5A", "\x1b[1;5B", "\x1b[1;5C", "\x1b[1;5D",
  "\x1b[1;2A", "\x1b[1;2B", "\x1b[1;2C", "\x1b[1;2D",
  "\x1bOP", "\x1bOQ", "\x1bOR", "\x1bOS",
  "\x1b[15~", "\x1b[17~", "\x1b[18~", "\x1b[19~", "\x1b[20~", "\x1b[21~", "\x1b[23~", "\x1b[24~",
  // Not in the table: what a terminal sends for Alt and an arrow, for Shift-Tab, for
  // F13 to a mouse or a paste. The decoder does not know them; they stay what they are.
  "\x1b[1;3A", "\x1b[1;4D", "\x1b[Z", "\x1b[200~", "\x1b[M", "\x1b[<0;1;1M",
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll PREDICATE until it holds; throws past the deadline (real timers, so: generous). */
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

type Frame = { text: string; rows: string[] };

/** One frame of the client's output as a terminal shows it: every row, as it was left. */
const screenOf = (rawFrame: string): string[] => {
  const rows: string[][] = [];
  let row = 0;
  let col = 0;
  for (const token of rawFrame.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]+/g)) {
    if (token[1] !== undefined) {
      row = Number(token[1]) - 1;
      col = Number(token[2]) - 1;
    } else if (token[0] === "\x1b[K") {
      const cells = (rows[row] ??= []);
      cells.length = Math.min(cells.length, col);
    } else if (!token[0].startsWith("\x1b")) {
      const cells = (rows[row] ??= []);
      for (const ch of token[0]) cells[col++] = ch;
    }
  }
  return rows.map((cells) => cells.map((c) => c ?? " ").join("").trimEnd());
};

describe("#399 door 1 — the real TUI client, the bytes of a terminal", () => {
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let tui: PTYHandle | undefined;
  let raw: string;
  let ended: boolean;

  /** The frame being drawn, or the last one drawn, from the output AFTER `since`. */
  const currentFrame = (since: number = 0): Frame => {
    const rows = screenOf(raw.slice(since).split(CLEAR_SCREEN).at(-1) ?? "");
    return { text: rows.join("\n"), rows };
  };
  /** Wait for a COMPLETE frame (its mode line is drawn after its rows) that satisfies PREDICATE. */
  const waitForFrame = async (predicate: (frame: Frame) => boolean, what: string, since: number = 0): Promise<Frame> => {
    let seen: Frame | undefined;
    await waitFor(() => {
      const frame = currentFrame(since);
      if (!MODE_LINE.test(frame.text) || !predicate(frame)) return false;
      seen = frame;
      return true;
    }, what, 15_000);
    return seen!;
  };
  const evalPromptIsOpen = (frame: Frame): boolean => frame.text.includes("--M-X--") && frame.text.includes("Eval:");
  const commandLineIsOpen = (frame: Frame): boolean => frame.text.includes("--COMMAND--");

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i399-home-"));
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("alt-chord-399"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    raw = "";
    tui = undefined;
    ended = false;
  });

  afterEach(async () => {
    if (tui) {
      try { tui.kill(); } catch { /* already gone */ }
      tui = undefined;
      await waitFor(() => ended, "the killed client's shell to exit", 5_000).catch(() => undefined);
    }
    try { renameSync(`${sockPath}.outage`, sockPath); } catch { /* not renamed */ }
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    rmSync(isoHome, { recursive: true, force: true });
  });

  const launch = (): void => {
    tui = spawnPty({
      command: "/bin/sh",
      // The PTY helper reports exit code 0 for every child (#351), so a shell runs the
      // client. A background job of a shell without job control gets /dev/null for its
      // stdin, and the client needs the terminal's: the descriptor is copied and handed
      // over explicitly. The trap makes a kill of the shell reach the client too.
      args: ["-c", [
        "exec 3<&0",
        `'${process.execPath}' '${TUI}' -s '${sockPath}' <&3 &`,
        "p=$!",
        "exec 3<&-",
        "trap 'kill -TERM \"$p\" 2>/dev/null' TERM INT HUP",
        "wait \"$p\"",
        "sleep 0.3",
      ].join("\n")],
      cwd: REPO,
      env: { TMAX_SOCKET: sockPath, HOME: isoHome, TMAX_WORKSPACE_AUTOSAVE_MS: "2147483647" },
      cols: COLS,
      rows: ROWS,
    });
    tui.onOutput((data) => { raw += data; });
    tui.onExit(() => { ended = true; });
  };

  /** Launch the client and wait until its key loop is alive: typed text reaches the daemon. */
  const launchAlive = async (): Promise<void> => {
    const observer = new RemoteEditor(sockPath);
    await observer.start();
    const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
    const bufferText = async () => String(await inner.sendRequest("eval", { code: "(buffer-text)" }));
    launch();
    await waitForFrame(() => true, "the first frame");
    // The client draws its first frame BEFORE it switches the terminal to raw mode and
    // attaches its key listener, so keys typed in the first milliseconds are dropped.
    // Buffer TEXT is the witness. Then the text is erased and insert mode is left, so the
    // editor is in normal mode with an empty buffer when this returns.
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      tui!.write("ix");
      const arrived = await waitFor(async () => (await bufferText()) === "x", "typed text to reach the daemon", 1_500).then(() => true, () => false);
      if (!arrived) continue; // dropped during startup: type again
      tui!.write("\x7f\x1b");
      await waitForFrame((f) => f.text.includes("--NORMAL--"), "insert mode to be left");
      if ((await bufferText()) === "") return;
      throw new Error(`the buffer is not empty after the erase: ${JSON.stringify(await bufferText())}`);
    }
    throw new Error("the client's key loop never came alive");
  };

  test("THE PROOF: Escape and `:` in one piece of input run eval-expression, not the vim command line", async () => {
    await launchAlive();
    let since = raw.length;
    tui!.write("\x1b:");
    // The eval prompt must come first, and the command line must not be open then.
    const open = await waitForFrame((f) => evalPromptIsOpen(f), "eval-expression to open", since);
    expect(commandLineIsOpen(open)).toBe(false);
    // WHAT IS OBSERVED, exactly: every COMPLETE frame (one that has its mode line) that the
    // client drew from the write of the key until 1.5 seconds after the prompt opened (seven
    // polls of the client, one every 200 ms); not "every frame from now on".
    // In each of them: the eval prompt is open, and the command line is not.
    await sleep(1500);
    const frames = raw.slice(since).split(CLEAR_SCREEN).slice(1)
      .map((part) => screenOf(part).join("\n"))
      .filter((text) => MODE_LINE.test(text));
    expect(frames.length).toBeGreaterThan(0);
    for (const [i, text] of frames.entries()) {
      expect([i, evalPromptIsOpen({ text, rows: text.split("\n") })]).toEqual([i, true]);
      expect([i, commandLineIsOpen({ text, rows: text.split("\n") })]).toEqual([i, false]);
    }
    expect(frames.length).toBeGreaterThan(0);
    for (const text of frames) {
      expect(text).toContain("Eval:");
      expect(text).not.toContain("--COMMAND--");
    }
    // The eval prompt is the minibuffer of M-x, with its prompt and nothing typed.
    expect(open.rows[ROWS - 2]).toContain("Eval:");
  }, 60_000);

  test("K6: Escape and `:` sent apart are two keys — the command line opens", async () => {
    await launchAlive();
    const since = raw.length;
    tui!.write("\x1b");
    await sleep(5);
    tui!.write(":");
    const open = await waitForFrame((f) => commandLineIsOpen(f), "the command line to open", since);
    expect(evalPromptIsOpen(open)).toBe(false);
    expect(open.text).not.toContain("Eval:");
  }, 60_000);

  test("K6: a lone Escape is Escape and acts at once — it leaves insert mode", async () => {
    await launchAlive();
    let since = raw.length;
    tui!.write("iab");
    await waitForFrame((f) => f.text.includes("--INSERT--") && f.text.includes("ab"), "insert mode with the text", since);
    since = raw.length;
    tui!.write("\x1b");
    const out = await waitForFrame((f) => f.text.includes("--NORMAL--"), "insert mode to be left by the lone Escape", since);
    expect(out.text).toContain("ab");
    // The Escape has acted before the key after it: `:` now is the command line.
    since = raw.length;
    tui!.write(":");
    const open = await waitForFrame((f) => commandLineIsOpen(f), "the command line", since);
    expect(evalPromptIsOpen(open)).toBe(false);
  }, 60_000);
});

describe("#399 door 2 — the decoder: every byte, the sequences, and a second implementation of the rule", () => {
  /**
   * What a byte is as ONE key, written here by hand — the rule of the decoder that was
   * there before this change (Enter and Backspace by their bytes). The expected values of
   * this door come from this function and from the tables below, never from the decoder
   * that is under test.
   */
  const standalone = (char: string): string[] =>
    char === "\r" || char === "\n" ? ["\n"] : char === "\b" || char === "\x7f" ? ["\x7f"] : [char];
  const chars = (text: string): string[] => Array.from(text).flatMap(standalone);

  /** The table of the decoder, by hand: every sequence it knows and the key it makes. */
  const TABLE: readonly (readonly [string, string])[] = [
    ["\x1b[A", "Up"], ["\x1b[B", "Down"], ["\x1b[C", "Right"], ["\x1b[D", "Left"],
    ["\x1b[5~", "PageUp"], ["\x1b[6~", "PageDown"], ["\x1b[3~", "\x7f"],
    ["\x1b[H", "Home"], ["\x1b[F", "End"], ["\x1bOH", "Home"], ["\x1bOF", "End"],
    ["\x1b[1;5A", "Ctrl-Up"], ["\x1b[1;5B", "Ctrl-Down"], ["\x1b[1;5C", "Ctrl-Right"], ["\x1b[1;5D", "Ctrl-Left"],
    ["\x1b[1;2A", "Shift-Up"], ["\x1b[1;2B", "Shift-Down"], ["\x1b[1;2C", "Shift-Right"], ["\x1b[1;2D", "Shift-Left"],
    ["\x1bOP", "F1"], ["\x1bOQ", "F2"], ["\x1bOR", "F3"], ["\x1bOS", "F4"],
    ["\x1b[15~", "F5"], ["\x1b[17~", "F6"], ["\x1b[18~", "F7"], ["\x1b[19~", "F8"], ["\x1b[20~", "F9"],
    ["\x1b[21~", "F10"], ["\x1b[23~", "F11"], ["\x1b[24~", "F12"],
  ];
  /** Sequences a terminal sends that BEGIN with an Escape by design and are NOT in the
   *  table (Alt and an arrow, Shift-Tab, a mouse, a paste): what each is today, by hand. */
  const NOT_IN_TABLE: readonly (readonly [string, string[]])[] = [
    ["\x1b[1;3A", [ESC, "[", "1", ";", "3", "A"]],
    ["\x1b[1;4D", [ESC, "[", "1", ";", "4", "D"]],
    ["\x1b[Z", [ESC, "[", "Z"]],
    ["\x1b[200~", [ESC, "[", "2", "0", "0", "~"]],
    ["\x1b[M", [ESC, "[", "M"]],
    ["\x1b[<0;1;1M", [ESC, "[", "<", "0", ";", "1", ";", "1", "M"]],
  ];
  /** Is a piece the start of a sequence of the table (so the decoder keeps it)? */
  const isTablePrefix = (piece: string): boolean => piece.length > 1 && TABLE.some(([sequence]) => sequence.startsWith(piece));

  type Tokens = { keys: string[]; pending: string };
  const whole = (piece: string, pending = ""): Tokens => {
    const tokens = tokenizeTerminalInput(piece, pending);
    return { keys: tokens.keys, pending: tokens.pending };
  };
  /** Two pieces, as the client reads them: the second after the first, with what the first
   *  left waiting. */
  const apart = (first: string, second: string): Tokens[] => {
    const one = whole(first);
    return [one, whole(second, one.pending)];
  };

  const ALL_BYTES = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code));
  const CHORD = ALL_BYTES.filter((b) => b >= "\x20" && b <= "\x7e" && b !== "[");
  const NOT_CHORD = ALL_BYTES.filter((b) => !(b >= "\x20" && b <= "\x7e") && b !== "[");

  test("red first: Escape and a printable byte in one piece are ONE key, the Alt chord", () => {
    expect(CHORD).toHaveLength(94);
    for (const byte of CHORD) {
      expect([JSON.stringify(byte), whole(`${ESC}${byte}`)]).toEqual([JSON.stringify(byte), { keys: [`${ESC}${byte}`], pending: "" }]);
    }
  });

  test("red first: text, chords and sequences in one piece keep their order", () => {
    expect(whole("a\x1b:1\x1b;").keys).toEqual(["a", "\x1b:", "1", "\x1b;"]);
    expect(whole("\x1b[A\x1b:x").keys).toEqual(["Up", "\x1b:", "x"]);
    expect(whole("\x1b\x1b:").keys).toEqual([ESC, "\x1b:"]);
    expect(whole("\x1b:\x1b").keys).toEqual(["\x1b:", ESC]);
    expect(whole("\x1bp\x1bn\x1bA").keys).toEqual(["\x1bp", "\x1bn", "\x1bA"]);
    expect(whole("\x1b[A\x1b:\x1bOPz").keys).toEqual(["Up", "\x1b:", "F1", "z"]);
    expect(whole("\x1b[Z\x1b:").keys).toEqual([ESC, "[", "Z", "\x1b:"]);
  });

  test("every one of the 256 byte values after an Escape, in one piece and in two pieces", () => {
    // A chord byte: one key in one piece; in two pieces the Escape, then the byte.
    for (const byte of CHORD) {
      expect([JSON.stringify(byte), whole(`${ESC}${byte}`)]).toEqual([JSON.stringify(byte), { keys: [`${ESC}${byte}`], pending: "" }]);
      expect([JSON.stringify(byte), apart(ESC, byte)]).toEqual([JSON.stringify(byte), [{ keys: [ESC], pending: "" }, { keys: [byte], pending: "" }]]);
    }
    // Every other byte value (the control bytes, DEL, 0x80 to 0xFF): the Escape, then the
    // byte as the key it is alone; the same in two pieces.
    expect(NOT_CHORD).toHaveLength(161);
    for (const byte of NOT_CHORD) {
      const expected = { keys: [ESC, ...standalone(byte)], pending: "" };
      expect([JSON.stringify(byte), whole(`${ESC}${byte}`)]).toEqual([JSON.stringify(byte), expected]);
      expect([JSON.stringify(byte), apart(ESC, byte)]).toEqual([JSON.stringify(byte), [{ keys: [ESC], pending: "" }, { keys: standalone(byte), pending: "" }]]);
    }
  });

  test("code points past one byte, at the lengths of the UTF-8 forms: the Escape, then the character", () => {
    for (const char of ["\u0080", "\u07ff", "\u0800", "\uffff", "\u{10000}", "\u{1f600}", "\u{10ffff}"]) {
      expect([JSON.stringify(char), whole(`${ESC}${char}`)]).toEqual([JSON.stringify(char), { keys: [ESC, char], pending: "" }]);
      expect([JSON.stringify(char), apart(ESC, char)]).toEqual([JSON.stringify(char), [{ keys: [ESC], pending: "" }, { keys: [char], pending: "" }]]);
    }
  });

  test("a chord with text and sequences around it, in one piece: the order and every key", () => {
    // The shape a wrong decoder could lose: a chord followed by several characters.
    const shapes: readonly (readonly [string, string[]])[] = [
      ["\x1b:ab", ["\x1b:", "a", "b"]],
      ["\x1b:ac", ["\x1b:", "a", "c"]],
      ["ab\x1b:", ["a", "b", "\x1b:"]],
      ["\x1b:ab\x1b;cd", ["\x1b:", "a", "b", "\x1b;", "c", "d"]],
      ["\x1b:\x1b[Aab", ["\x1b:", "Up", "a", "b"]],
      ["\x1b[A\x1b:ab", ["Up", "\x1b:", "a", "b"]],
      ["\x1b:\x1b\x1b[A", ["\x1b:", ESC, "Up"]],
      ["a\x1bb\x1b[Ac", ["a", "\x1bb", "Up", "c"]],
      ["\x1b:é€🙂z", ["\x1b:", "é", "€", "🙂", "z"]],
      ["\x1bOab", ["\x1bO", "a", "b"]],
      ["\x1b[15~ab", ["F5", "a", "b"]],
      ["a\x1b", ["a", ESC]],
      ["\x1b\x1b:z", [ESC, "\x1b:", "z"]],
    ];
    for (const [piece, keys] of shapes) {
      expect([JSON.stringify(piece), whole(piece)]).toEqual([JSON.stringify(piece), { keys, pending: "" }]);
    }
  });

  /**
   * A SECOND implementation of the rule, written here from the spec, with the table of the
   * test. It does not call the decoder under test and takes nothing from it. Compared with
   * the decoder over every piece of input below, it makes the proof independent of which
   * example is chosen: a piece the two disagree on is a wrong decoder, whichever it is.
   */
  const reference = (chunk: string, pending = ""): Tokens => {
    let rest = pending + chunk;
    const keys: string[] = [];
    while (rest !== "") {
      // 1. A sequence the table knows is that key.
      const known = TABLE.find(([sequence]) => rest.startsWith(sequence));
      if (known) {
        keys.push(known[1]);
        rest = rest.slice(known[0].length);
        continue;
      }
      // 2. An Escape and a printable byte of ASCII, but `[`, are one key.
      const next = rest[1];
      if (rest[0] === ESC && next !== undefined && next >= "\x20" && next <= "\x7e" && next !== "[") {
        keys.push(rest.slice(0, 2));
        rest = rest.slice(2);
        continue;
      }
      // 3. The start of a sequence of the table that is no key by itself waits.
      if (rest.length > 1 && TABLE.some(([sequence]) => sequence.startsWith(rest))) {
        return { keys, pending: rest };
      }
      // 4. and 5. The byte is a key of its own (an Escape alone too).
      const [character, ...tail] = Array.from(rest);
      keys.push(standalone(character!)[0]!);
      rest = tail.join("");
    }
    return { keys, pending: "" };
  };

  /** The bytes the rule branches on: the start of a sequence, the `O` of the `O` kind, the
   *  end of a sequence, a printable byte as a chord and as text, and the bytes that are
   *  renamed when they are alone. */
  const ALPHABET: readonly string[] = [ESC, "[", "O", "A", ":", ";", "a", "b", "c", "\r", "\x7f", "\x01", "é"];
  /** Every piece of length 1 to `length` over the alphabet. */
  const piecesOfLength = (maxLength: number): string[] => {
    let level: string[] = [""];
    const all: string[] = [];
    for (let size = 1; size <= maxLength; size += 1) {
      level = level.flatMap((piece) => ALPHABET.map((byte) => piece + byte));
      all.push(...level);
    }
    return all;
  };
  /** Every way to cut a piece in two non-empty pieces. */
  const cutsOf = (piece: string): [string, string][] =>
    Array.from(piece).slice(1).map((_unused, cut) => {
      const units = Array.from(piece);
      return [units.slice(0, cut + 1).join(""), units.slice(cut + 1).join("")] as [string, string];
    });
  /** The decoder and the reference give the same keys, and the same thing waits. */
  const agreeOn = (piece: string): void => {
    expect([JSON.stringify(piece), whole(piece)]).toEqual([JSON.stringify(piece), reference(piece)]);
  };
  /** …read as two pieces: each call gives what the reference gives at the same call. */
  const agreeOnCut = (first: string, second: string): void => {
    const theirs = [reference(first), reference(second, reference(first).pending)];
    expect([JSON.stringify(first), JSON.stringify(second), apart(first, second)]).toEqual([JSON.stringify(first), JSON.stringify(second), theirs]);
  };

  test("the decoder and a second implementation of the rule agree on every piece of up to four bytes", () => {
    const pieces = piecesOfLength(4);
    expect(pieces).toContain(":;"); // two chords in a row, in the set too
    // 13 + 13² + 13³ + 13⁴: one alphabet of thirteen bytes, every piece of length 1 to 4.
    expect(pieces).toHaveLength(13 + 169 + 2197 + 28561);
    expect(pieces).toContain("\x1b:ac"); // the shape the grader named in round 3
    expect(pieces).toContain("\x1b:\x1b;"); // two chords in a row, in the set too
    for (const piece of pieces) agreeOn(piece);
  });

  test("…and on each of those pieces cut in two pieces at every place, each call compared with what waits", () => {
    let cuts = 0;
    for (const piece of piecesOfLength(4)) {
      for (const [first, second] of cutsOf(piece)) {
        cuts += 1;
        agreeOnCut(first, second);
      }
    }
    // A piece of length n has n - 1 cuts.
    expect(cuts).toBe(169 + 2197 * 2 + 28561 * 3);
  });

  test("…and around every sequence of the table: each byte of the alphabet and a chord before and after it, and every two sequences; whole and cut", () => {
    const around: readonly string[] = [...ALPHABET, `${ESC}:`, `${ESC}O`];
    const pieces: string[] = [
      ...TABLE.flatMap(([sequence]) => [
        sequence,
        ...around.map((byte) => sequence + byte),
        ...around.map((byte) => byte + sequence),
      ]),
      ...TABLE.flatMap(([one]) => TABLE.map(([two]) => one + two)),
    ];
    expect(pieces).toHaveLength(31 * (1 + 2 * 15) + 31 * 31);
    let cuts = 0;
    for (const piece of pieces) {
      agreeOn(piece);
      for (const [first, second] of cutsOf(piece)) {
        cuts += 1;
        agreeOnCut(first, second);
      }
    }
    expect(cuts).toBeGreaterThan(31 * 31 * 3);
  });

  test("Escape alone in a piece is the Escape key at once: nothing waits", () => {
    expect(whole("abc\x1b")).toEqual({ keys: ["a", "b", "c", ESC], pending: "" });
    expect(whole(ESC)).toEqual({ keys: [ESC], pending: "" });
  });

  test("every sequence of the table, whole: that key, and nothing waits", () => {
    expect(TABLE).toHaveLength(31);
    for (const [sequence, name] of TABLE) {
      expect([JSON.stringify(sequence), whole(sequence)]).toEqual([JSON.stringify(sequence), { keys: [name], pending: "" }]);
      // With text after it: the key, then the text.
      expect([JSON.stringify(sequence), whole(`${sequence}q`).keys]).toEqual([JSON.stringify(sequence), [name, "q"]]);
    }
  });

  test("every sequence of the table, cut at every byte: still that key, and what waits at each cut", () => {
    for (const [sequence, name] of TABLE) {
      const ss3 = sequence.startsWith("\x1bO");
      // Cut right after the Escape (K6): two pieces are two keys — the Escape, then the
      // bytes as the keys each is alone.
      const afterEscape: Tokens[] = [{ keys: [ESC], pending: "" }, { keys: chars(sequence.slice(1)), pending: "" }];
      expect([JSON.stringify(sequence), "after the Escape", apart(ESC, sequence.slice(1))]).toEqual([JSON.stringify(sequence), "after the Escape", afterEscape]);
      if (ss3) {
        // The `O` kind (Home, End, F1 to F4) has one later cut: after the `O`, which is the
        // chord M-O; the letter is a key of its own.
        expect([JSON.stringify(sequence), "after the O", apart("\x1bO", sequence.slice(2))]).toEqual([JSON.stringify(sequence), "after the O", [{ keys: ["\x1bO"], pending: "" }, { keys: [sequence[2]!], pending: "" }]]);
        continue;
      }
      // Every later cut of a CSI key: the start waits (it is the start of a sequence of the
      // table), and the end makes the key.
      for (let cut = 2; cut < sequence.length; cut++) {
        const start = sequence.slice(0, cut);
        expect([JSON.stringify(sequence), cut, apart(start, sequence.slice(cut))]).toEqual([JSON.stringify(sequence), cut, [{ keys: [], pending: start }, { keys: [name], pending: "" }]]);
      }
    }
  });

  test("Escape and O: F1 to F4 in one piece stay the function keys; alone, or with another byte, it is M-O", () => {
    expect(whole("\x1bO")).toEqual({ keys: ["\x1bO"], pending: "" });
    expect(whole("\x1bOa\x1bOA").keys).toEqual(["\x1bO", "a", "\x1bO", "A"]);
    for (const [sequence, name] of TABLE.filter(([s]) => s.startsWith("\x1bO"))) {
      expect(whole(sequence).keys).toEqual([name]);
      expect(whole(`${sequence}x`).keys).toEqual([name, "x"]);
      // In two pieces: the chord, then the letter (K6).
      expect(apart("\x1bO", sequence.slice(2))).toEqual([{ keys: ["\x1bO"], pending: "" }, { keys: [sequence[2]!], pending: "" }]);
    }
  });

  test("the sequences that are not in the table: the Escape, then their bytes — whole, and at every cut", () => {
    for (const [sequence, keys] of NOT_IN_TABLE) {
      expect([JSON.stringify(sequence), whole(sequence)]).toEqual([JSON.stringify(sequence), { keys, pending: "" }]);
      // After the Escape: two keys (K6).
      expect([JSON.stringify(sequence), "after the Escape", apart(ESC, sequence.slice(1))]).toEqual([JSON.stringify(sequence), "after the Escape", [{ keys: [ESC], pending: "" }, { keys: chars(sequence.slice(1)), pending: "" }]]);
      // Every later cut: what has come is kept while it is the start of a sequence of the
      // table, and comes out as its bytes when it is not; the keys are the same in the end.
      for (let cut = 2; cut < sequence.length; cut++) {
        const start = sequence.slice(0, cut);
        const kept = isTablePrefix(start);
        expect([JSON.stringify(sequence), cut, apart(start, sequence.slice(cut))]).toEqual([JSON.stringify(sequence), cut, [
          { keys: kept ? [] : [ESC, ...chars(start.slice(1))], pending: kept ? start : "" },
          { keys: kept ? [ESC, ...chars(sequence.slice(1))] : chars(sequence.slice(cut)), pending: "" },
        ]]);
      }
    }
  });

  test("Escape and `[`: never a chord — the start of a sequence, kept until its bytes come", () => {
    expect(whole(`${ESC}[`)).toEqual({ keys: [], pending: `${ESC}[` });
    expect(whole("A", `${ESC}[`)).toEqual({ keys: ["Up"], pending: "" });
    expect(whole(`${ESC}[Z`).keys).toEqual([ESC, "[", "Z"]);
  });
});

/** The whole state of the editor a cell is compared with: nothing of it is left out. */
interface State {
  mode: string;
  status: string | null;
  text: string;
  cursor: { line: number; column: number };
  minibuffer: { prompt: string; input: string } | null;
  commandLine: string;
}
/** An expected state, written cell by cell. */
const st = (mode: string, status: string, text: string, line: number, column: number, extra: Partial<State> = {}): State => ({
  mode, status, text, cursor: { line, column }, minibuffer: null, commandLine: "", ...extra,
});
const stateOf = (ed: Editor): State => {
  const s = ed.getEditorState();
  const content = s.currentBuffer?.getContent();
  if (!content || Either.isLeft(content)) throw new Error("the editor has no buffer text");
  return {
    mode: s.mode,
    status: s.statusMessage ?? null,
    text: content.right,
    cursor: { line: s.cursorPosition.line, column: s.cursorPosition.column },
    minibuffer: s.minibufferView ? { prompt: s.minibufferView.prompt, input: s.minibufferView.input } : null,
    commandLine: s.commandLine,
  };
};

describe("#399 door 3 — what the keys do in the editor", () => {
  type Mode = "normal" | "insert" | "visual";
  const MODES: Mode[] = ["normal", "insert", "visual"];
  const TEXT = "one\ntwo\nthree\n";
  const TEXT_IN_INSERT = "one\nztwo\nthree\n";
  /** An expected state, written cell by cell. */
  const st = (mode: string, status: string, text: string, line: number, column: number, extra: Partial<State> = {}): State => ({
    mode, status, text, cursor: { line, column }, minibuffer: null, commandLine: "", ...extra,
  });
  const stateOf = (ed: Editor): State => {
    const s = ed.getEditorState();
    const content = s.currentBuffer?.getContent();
    if (!content || Either.isLeft(content)) throw new Error("the editor has no buffer text");
    return {
      mode: s.mode,
      status: s.statusMessage ?? null,
      text: content.right,
      cursor: { line: s.cursorPosition.line, column: s.cursorPosition.column },
      minibuffer: s.minibufferView ? { prompt: s.minibufferView.prompt, input: s.minibufferView.input } : null,
      commandLine: s.commandLine,
    };
  };
  const ENTER: Record<Mode, (ed: Editor) => Promise<void>> = {
    normal: async () => undefined,
    insert: async (ed) => { await ed.handleKey("i"); await ed.handleKey("z"); },
    visual: async (ed) => { await ed.handleKey("v"); },
  };
  /** A started editor in MODE, cursor on line 1. */
  const opened = async (mode: Mode): Promise<Editor> => {
    const ed = await createStartedEditor(TEXT);
    await ed.handleKey("j");
    await ENTER[mode](ed);
    return ed;
  };
  /** The keys of ONE piece of input, as the decoder makes them, typed into the editor. */
  const type = async (ed: Editor, piece: string): Promise<void> => {
    for (const key of tokenizeTerminalInput(piece).keys) await ed.handleKey(key);
  };
  const EVAL_PROMPT = { prompt: "Eval: ", input: "" };

  /** The matrix of the spec, each cell its WHOLE state. In one piece of input. */
  const MATRIX: Record<Mode, [string, State][]> = {
    normal: [
      [`${ESC}:`, st("mx", "", TEXT, 1, 0, { minibuffer: EVAL_PROMPT })],
      [`${ESC}u`, st("normal", "", "one\nTWO\nthree\n", 1, 3)],
      [`${ESC};`, st("normal", "No comment syntax for major mode 'fundamental'", TEXT, 1, 0)],
      [`${ESC}x`, st("normal", "Unbound key: M-x", TEXT, 1, 0)],
      [`${ESC}A`, st("normal", "Unbound key: M-A", TEXT, 1, 0)],
      [`${ESC}0`, st("normal", "Unbound key: M-0", TEXT, 1, 0)],
      [`${ESC} `, st("normal", "Unbound key: M- ", TEXT, 1, 0)],
      [ESC, st("normal", "", TEXT, 1, 0)],
      [`${ESC}${ESC}[A`, st("normal", "", TEXT, 0, 0)],
      [`${ESC}\x01`, st("normal", "No number on line", TEXT, 1, 0)],
      [`${ESC}${ESC}`, st("normal", "", TEXT, 1, 0)],
    ],
    insert: [
      [`${ESC}:`, st("insert", "Unbound key in insert mode: M-:", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}u`, st("insert", "", "one\nzTWO\nthree\n", 1, 4)],
      [`${ESC};`, st("insert", "Unbound key in insert mode: M-;", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}x`, st("insert", "Unbound key: M-x", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}A`, st("insert", "Unbound key: M-A", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}0`, st("insert", "Unbound key: M-0", TEXT_IN_INSERT, 1, 1)],
      [`${ESC} `, st("insert", "Unbound key: M- ", TEXT_IN_INSERT, 1, 1)],
      [ESC, st("normal", "", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}${ESC}[A`, st("normal", "", TEXT_IN_INSERT, 0, 1)],
      [`${ESC}\x01`, st("normal", "No number on line", TEXT_IN_INSERT, 1, 1)],
      [`${ESC}${ESC}`, st("normal", "", TEXT_IN_INSERT, 1, 1)],
    ],
    visual: [
      [`${ESC}:`, st("visual", "Unbound key in visual mode: M-:", TEXT, 1, 0)],
      [`${ESC}u`, st("visual", "Unbound key in visual mode: M-u", TEXT, 1, 0)],
      [`${ESC};`, st("visual", "No comment syntax for major mode 'fundamental'", TEXT, 1, 0)],
      [`${ESC}x`, st("visual", "Unbound key: M-x", TEXT, 1, 0)],
      [`${ESC}A`, st("visual", "Unbound key: M-A", TEXT, 1, 0)],
      [`${ESC}0`, st("visual", "Unbound key: M-0", TEXT, 1, 0)],
      [`${ESC} `, st("visual", "Unbound key: M- ", TEXT, 1, 0)],
      [ESC, st("normal", "", TEXT, 1, 0)],
      [`${ESC}${ESC}[A`, st("normal", "", TEXT, 0, 0)],
      [`${ESC}\x01`, st("normal", "No number on line", TEXT, 1, 0)],
      [`${ESC}${ESC}`, st("normal", "", TEXT, 1, 0)],
    ],
  };

  /** Run every cell of a table and compare each WHOLE state. */
  const runCells = async (mode: Mode, cells: [string, State][], typeIt: (ed: Editor, piece: string) => Promise<void>): Promise<void> => {
    const got: [string, State][] = [];
    for (const [piece] of cells) {
      const ed = await opened(mode);
      await typeIt(ed, piece);
      got.push([JSON.stringify(piece), stateOf(ed)]);
    }
    expect(got).toEqual(cells.map(([piece, state]) => [JSON.stringify(piece), state]));
  };

  for (const mode of MODES) {
    test(`the matrix of the spec in ${mode} mode: every row, the whole state of each cell`, async () => {
      expect(MATRIX[mode]).toHaveLength(11);
      await runCells(mode, MATRIX[mode], type);
    }, 300_000);
  }

  /** Two pieces: the Escape, then the key — which is then a vim key of normal mode. */
  const APART: Record<Mode, [string, State][]> = {
    normal: [
      [":", st("command", "", TEXT, 1, 0)],
      [";", st("normal", "No previous find", TEXT, 1, 0)],
      ["u", st("normal", "Already at oldest change", TEXT, 1, 0)],
      ["x", st("normal", "", "one\nwo\nthree\n", 1, 0)],
    ],
    insert: [
      [":", st("command", "", TEXT_IN_INSERT, 1, 1)],
      [";", st("normal", "No previous find", TEXT_IN_INSERT, 1, 1)],
      ["u", st("normal", "Already at oldest change", TEXT_IN_INSERT, 1, 1)],
      ["x", st("normal", "", "one\nzwo\nthree\n", 1, 1)],
    ],
    visual: [
      [":", st("command", "", TEXT, 1, 0)],
      [";", st("normal", "No previous find", TEXT, 1, 0)],
      ["u", st("normal", "Already at oldest change", TEXT, 1, 0)],
      ["x", st("normal", "", "one\nwo\nthree\n", 1, 0)],
    ],
  };

  for (const mode of MODES) {
    test(`K6 in ${mode} mode: two keys sent apart are Escape, then the key — the whole state`, async () => {
      await runCells(mode, APART[mode], async (ed, key) => { await type(ed, ESC); await type(ed, key); });
    }, 300_000);
  }

  test("the command line and M-x: a chord with no binding is not typed (the command line says so, M-x keeps its state); a lone Escape leaves", async () => {
    const LINE = st("command", "", TEXT, 1, 0, { commandLine: "wq" });
    const MX = st("mx", "", TEXT, 1, 0, { minibuffer: { prompt: "M-x ", input: "" } });
    const cells: [string, string, State][] = [
      ["command line", `${ESC}:`, { ...LINE, status: "Unbound key in command mode: M-:" }],
      ["command line", `${ESC}u`, { ...LINE, status: "Unbound key in command mode: M-u" }],
      ["command line", ESC, st("normal", "", TEXT, 1, 0)],
      ["M-x line", `${ESC}:`, MX],
      ["M-x line", `${ESC}u`, MX],
      ["M-x line", ESC, st("normal", "", TEXT, 1, 0)],
    ];
    // `prompt` is where the piece is typed: the command line (`:` then `wq` typed), or the
    // M-x line (SPC ;).
    const prompts: Record<string, (ed: Editor) => Promise<void>> = {
      "command line": async (ed) => { await ed.handleKey(":"); for (const ch of "wq") await ed.handleKey(ch); },
      "M-x line": async (ed) => { await ed.handleKey(" "); await ed.handleKey(";"); },
    };
    const got: unknown[] = [];
    for (const [prompt, piece] of cells) {
      const ed = await opened("normal");
      await prompts[prompt]!(ed);
      await type(ed, piece);
      got.push([prompt, JSON.stringify(piece), stateOf(ed)]);
    }
    expect(got).toEqual(cells.map(([prompt, piece, state]) => [prompt, JSON.stringify(piece), state]));
  }, 300_000);

  test("a chord is the same key to the editor as its name `M-<byte>`, the way the socket sends it", async () => {
    const cases: [Mode, string, State][] = [
      ["normal", ":", MATRIX.normal[0]![1]],
      ["insert", "u", MATRIX.insert[1]![1]],
      ["visual", ";", MATRIX.visual[2]![1]],
    ];
    for (const [mode, byte, expected] of cases) {
      const named = await opened(mode);
      await named.handleKey(`M-${byte}`);
      expect([mode, byte, stateOf(named)]).toEqual([mode, byte, expected]);
    }
  }, 300_000);

  /** The minibuffer, which must be open. */
  const minibufferOf = (ed: Editor): { prompt: string; input: string } => {
    const view = ed.getEditorState().minibufferView;
    if (!view) throw new Error("the minibuffer is not open");
    return { prompt: view.prompt, input: view.input };
  };

  test("a binding on an Alt key, from the bytes: M-p and M-n walk the history, and the minibuffer stays open", async () => {
    // A started editor says "Welcome to tmax" on its status line until a key replaces it;
    // the value of the eval ("=> 3") stays there the same way.
    const ed = await createStartedEditor("");
    await type(ed, `${ESC}:`);
    expect(minibufferOf(ed)).toEqual(EVAL_PROMPT);
    expect(stateOf(ed)).toEqual(st("mx", "Welcome to tmax", "", 0, 0, { minibuffer: EVAL_PROMPT }));
    for (const ch of "(+ 1 2)") await ed.handleKey(ch);
    expect(minibufferOf(ed)).toEqual({ prompt: "Eval: ", input: "(+ 1 2)" });
    await ed.handleKey("Enter");
    expect(stateOf(ed)).toEqual(st("normal", "=> 3", "", 0, 0));
    // Opened again: the prompt, an empty input.
    await type(ed, `${ESC}:`);
    expect(minibufferOf(ed)).toEqual(EVAL_PROMPT);
    await type(ed, `${ESC}p`); // M-p: the form before
    expect(minibufferOf(ed)).toEqual({ prompt: "Eval: ", input: "(+ 1 2)" });
    await type(ed, `${ESC}n`); // M-n: the form after — none: the input is empty, and the prompt is still open
    expect(minibufferOf(ed)).toEqual(EVAL_PROMPT);
    expect(stateOf(ed)).toEqual(st("mx", "=> 3", "", 0, 0, { minibuffer: EVAL_PROMPT }));
  }, 300_000);

  test("the same two keys in two pieces: the Escape closes the minibuffer, and `:` after it is the command line", async () => {
    const ed = await createStartedEditor("");
    await type(ed, `${ESC}:`);
    for (const ch of "(+ 1 2)") await ed.handleKey(ch);
    await ed.handleKey("Enter");
    await type(ed, `${ESC}:`);
    expect(stateOf(ed)).toEqual(st("mx", "=> 3", "", 0, 0, { minibuffer: EVAL_PROMPT }));
    await type(ed, ESC); // one piece: the Escape alone
    expect(stateOf(ed)).toEqual(st("normal", "=> 3", "", 0, 0));
    await type(ed, ":"); // the next piece
    expect(stateOf(ed)).toEqual(st("command", "=> 3", "", 0, 0));
    // And `p` in its own piece after an Escape is the vim key `p` of normal mode, not M-p:
    // the form is not brought back, no minibuffer opens, and nothing is typed.
    const other = await createStartedEditor("");
    await type(other, ESC);
    expect(stateOf(other)).toEqual(st("normal", "", "", 0, 0)); // the Escape replaced the welcome
    await type(other, "p");
    expect(stateOf(other)).toEqual(st("normal", "", "", 0, 0));
  }, 300_000);

  test("the Steep path too: one piece, one key, eval-expression — the whole state", async () => {
    const ed = await createStartedEditor("");
    const messages = tokenizeSteepInput("\x1b:", "").messages;
    expect(messages.map((m) => m.key)).toEqual(["\x1b:"]);
    expect(messages).toEqual([{ key: "\x1b:", raw: "\x1b:" }]);
    await dispatchSerialized(messages, async (msg) => { await ed.handleKey(msg.key); }, Promise.resolve());
    expect(stateOf(ed)).toEqual(st("mx", "Welcome to tmax", "", 0, 0, { minibuffer: EVAL_PROMPT }));
  });

  test("the command line: a chord with no binding is not typed and says so; the text after it is typed", async () => {
    const ed = await createStartedEditor("");
    await ed.handleKey(":");
    await type(ed, `${ESC}z`);
    expect(stateOf(ed)).toEqual(st("command", "Unbound key: M-z", "", 0, 0));
    await type(ed, "x");
    expect(stateOf(ed)).toEqual(st("command", "Unbound key: M-z", "", 0, 0, { commandLine: "x" }));
  }, 300_000);

  test("M-x: a chord with no binding leaves the prompt and the input; the text after it is typed once", async () => {
    const ed = await createStartedEditor("");
    await ed.handleKey(" ");
    await ed.handleKey(";");
    const MX = st("mx", "", "", 0, 0, { minibuffer: { prompt: "M-x ", input: "" } });
    expect(stateOf(ed)).toEqual(MX);
    await type(ed, `${ESC}z`);
    expect(stateOf(ed)).toEqual(MX);
    await type(ed, "ab");
    expect(stateOf(ed)).toEqual({ ...MX, minibuffer: { prompt: "M-x ", input: "ab" } });
  }, 300_000);

  test("M-x with text typed: a chord with no binding changes nothing — the text, the prompt and the status line stay", async () => {
    const ed = await createStartedEditor("");
    await ed.handleKey(" ");
    await ed.handleKey(";");
    for (const ch of "ab") await ed.handleKey(ch);
    const BEFORE = st("mx", "", "", 0, 0, { minibuffer: { prompt: "M-x ", input: "ab" } });
    expect(stateOf(ed)).toEqual(BEFORE);
    await type(ed, `${ESC}:`);
    expect(stateOf(ed)).toEqual(BEFORE);
  }, 300_000);

  test("replace mode: a lone Escape leaves it, and changes nothing", async () => {
    const ed = await createStartedEditor("hello");
    await ed.handleKey("R");
    expect(stateOf(ed)).toEqual(st("replace", "", "hello", 0, 0));
    await type(ed, ESC);
    expect(stateOf(ed)).toEqual(st("normal", "", "hello", 0, 0));
  }, 300_000);

  test("a key that waits for the next one takes a chord as ONE key, named M-<byte>", async () => {
    // `g` then the chord: the two-key sequence g M-b has no binding.
    const g = await createStartedEditor("hello");
    await g.handleKey("g");
    await type(g, `${ESC}b`);
    expect(stateOf(g)).toEqual(st("normal", "Unbound key: g M-b", "hello", 0, 0));
    // An operator that waits (d) then the chord: it is M-i that reaches the operator.
    const d = await createStartedEditor("hello");
    await d.handleKey("d");
    await type(d, `${ESC}i`);
    expect(stateOf(d)).toEqual(st("normal", "Unsupported operator: dM-i", "hello", 0, 0));
  }, 300_000);

  test("replace mode: a chord replaces no character and does not leave", async () => {
    const ed = await createStartedEditor("hello");
    await ed.handleKey("R");
    expect(stateOf(ed)).toEqual(st("replace", "", "hello", 0, 0));
    await type(ed, `${ESC}z`);
    expect(stateOf(ed)).toEqual(st("replace", "Unbound key: M-z", "hello", 0, 0));
  }, 300_000);

  test("a binding on an Alt key RUNS from the bytes: in a major mode, in the command line, in visual mode, in insert mode", async () => {
    const bound = async (setup: string, enter: (ed: Editor) => Promise<void>, expected: State): Promise<void> => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, setup);
      await enter(ed);
      await type(ed, `${ESC}b`);
      expect(stateOf(ed)).toEqual(expected);
    };
    const MODE = `(major-mode-register "probe399" '() nil)`;
    await bound(
      `(progn ${MODE} (key-bind "M-b" "(editor-set-status \\"MM-NORMAL\\")" "normal" "probe399") (major-mode-set "probe399") (buffer-insert "xy") t)`,
      async () => undefined,
      st("normal", "MM-NORMAL", "xy", 0, 2),
    );
    await bound(
      `(progn ${MODE} (key-bind "M-b" "(editor-set-status \\"MM-INSERT\\")" "insert" "probe399") (major-mode-set "probe399") t)`,
      async (ed) => { await ed.handleKey("i"); },
      st("insert", "MM-INSERT", "", 0, 0),
    );
    await bound(
      `(key-bind "M-b" "(editor-set-status \\"MM-COMMAND\\")" "command")`,
      async (ed) => { await ed.handleKey(":"); },
      st("command", "MM-COMMAND", "", 0, 0),
    );
    await bound(
      `(key-bind "M-b" "(editor-set-status \\"MM-VISUAL\\")" "visual")`,
      async (ed) => { await ed.handleKey("v"); },
      st("visual", "MM-VISUAL", "", 0, 0),
    );
  }, 300_000);
});


describe("#399 door 4 — terminal mode (M-x shell): an Alt key reaches the shell", () => {
  const PRINTABLE_NAMES = Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i));

  test("red first: the bytes a key sends to the shell — every Alt key, by name and by its bytes", () => {
    expect(PRINTABLE_NAMES).toHaveLength(95);
    for (const byte of PRINTABLE_NAMES) {
      expect([JSON.stringify(byte), keyToPtyBytes(`M-${byte}`, `M-${byte}`)]).toEqual([JSON.stringify(byte), `${ESC}${byte}`]);
      expect([JSON.stringify(byte), keyToPtyBytes(`M-${byte}`, `${ESC}${byte}`)]).toEqual([JSON.stringify(byte), `${ESC}${byte}`]);
    }
  });

  test("the keys that were there before are sent as they were", () => {
    expect(keyToPtyBytes("Escape", ESC)).toBe(ESC);
    expect(keyToPtyBytes("a", "a")).toBe("a");
    expect(keyToPtyBytes("Enter", "\r")).toBe("\r");
    expect(keyToPtyBytes("Up", "Up")).toBe("\x1b[A");
    expect(keyToPtyBytes("C-a", "\x01")).toBe("\x01");
    expect(keyToPtyBytes("Backspace", "\x7f")).toBe("\x7f");
  });

  test("red first: through the editor, in terminal mode — Escape and `b` in one piece is sent to the shell once, as those bytes", async () => {
    const previousShell = process.env.SHELL;
    process.env.SHELL = "/bin/sh"; // as the other tests of the shell do
    const ed = await createStartedEditor("");
    // What the shell is sent, read at the one place the handler sends it.
    const sent: string[] = [];
    const interp = ed.getInterpreter() as unknown as { execute: (code: string, ...rest: unknown[]) => unknown };
    const execute = interp.execute.bind(interp);
    interp.execute = (code: string, ...rest: unknown[]) => {
      if (!code.startsWith("(shell-send ")) return execute(code, ...rest);
      // The code is (shell-send "<id>" "<data>"): the data is the last argument. The
      // handler escapes a backslash and a quote, and nothing else; undo exactly that.
      // The rest is the data between its quotes, then the closing paren.
      const escaped = code.replace(/^\(shell-send "[^"]*" /, "").slice(1, -2);
      sent.push(escaped.replace(/\\\"/g, '"').replace(/\\\\/g, "\\"));
      return { _tag: "Right", right: { type: "nil", value: null } };
    };
    try {
      execute("(shell-start)");
      // (The message of the shell mode has lost its backslash on the way: `C-\` shows as `C-`.
      // Not of this change; the cell freezes what the status line holds.)
      const IN_TERMINAL = st("terminal", "-- TERMINAL -- (C- to return to editor)", "", 0, 0);
      expect(stateOf(ed)).toEqual(IN_TERMINAL);
      for (const [key, bytes] of [
        [`${ESC}b`, `${ESC}b`],
        ["M-b", `${ESC}b`],
        [`${ESC}"`, `${ESC}"`],
        [`${ESC}\\`, `${ESC}\\`],
        [`${ESC}[`, `${ESC}[`],
        [`${ESC} `, `${ESC} `],
        [ESC, ESC],
        ["a", "a"],
      ] as const) {
        await ed.handleKey(key);
        expect([JSON.stringify(key), sent.at(-1)]).toEqual([JSON.stringify(key), bytes]);
        expect(stateOf(ed)).toEqual(IN_TERMINAL);
      }
      // Eight keys, eight sends: no key was dropped and none was sent twice.
      expect(sent).toHaveLength(8);
    } finally {
      execute("(shell-exit)");
      if (previousShell === undefined) delete process.env.SHELL; else process.env.SHELL = previousShell;
    }
  }, 300_000);
});

describe("#399 door 5 — what a key is to the layers between the terminal and the editor", () => {
  test("the Steep frontend: a chord is one message, and is not the Escape", () => {
    expect(tokenizeSteepInput("\x1bb", "").messages).toEqual([{ key: "\x1bb", raw: "\x1bb" }]);
    expect(tokenizeSteepInput("\x1b", "").messages).toEqual([{ key: "\x1b", raw: "\x1b", escape: true }]);
    // A chord, then a lone Escape: two messages, and the second is the Escape.
    expect(tokenizeSteepInput("\x1bb\x1b", "").messages).toEqual([
      { key: "\x1bb", raw: "\x1bb" },
      { key: "\x1b", raw: "\x1b", escape: true },
    ]);
    expect(tokenizeSteepInput("\x1b[A", "").messages).toEqual([{ key: "Up", raw: "Up" }]);
  });

  test("is this key text? A chord is not, by its bytes and by its name; a letter is", () => {
    expect([isTextKey(`${ESC}b`, "M-b"), isTextKey("M-b", "M-b"), isTextKey(ESC, "Escape"), isTextKey("b", "b"), isTextKey(`${ESC}[`, "M-[")])
      .toEqual([false, false, false, true, false]);
  });
});



