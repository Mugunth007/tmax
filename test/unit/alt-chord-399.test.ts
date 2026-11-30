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

/**
 * #399 — an Alt chord can be typed from a terminal.
 *
 * The decision of the user (K6, 2026-11-30): Escape followed by a key in the SAME piece of
 * input is one Alt key — that is how a terminal sends an Alt chord. A lone Escape stays
 * Escape and acts at once, with no delay and no window. Two keys sent apart are Escape,
 * then the key.
 *
 * Three doors, each with its own proof:
 * 1. THE REAL PATH. The TUI client in a pseudo-terminal, reading the bytes a terminal
 *    writes. This is the door that was broken.
 * 2. THE DECODER. Every byte, against every shape of the piece it comes in.
 * 3. THE EDITOR. What the keys the decoder makes do in normal, insert and visual mode.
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
    // Every frame from the key on: the eval prompt must come, and the command line never.
    const open = await waitForFrame((f) => evalPromptIsOpen(f), "eval-expression to open", since);
    expect(commandLineIsOpen(open)).toBe(false);
    // Let later frames land too: none of them may be the command line.
    await sleep(500);
    const frames = raw.slice(since).split(CLEAR_SCREEN).slice(1).map((r) => screenOf(r).join("\n")).filter((t) => MODE_LINE.test(t));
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

describe("#399 door 2 — the decoder: every byte, every shape of the piece", () => {
  /** How the decoder names a byte that is a key of its own. */
  const alone = (byte: string): string[] => tokenizeTerminalInput(byte).keys;

  test("red first: Escape and a printable byte in one piece are ONE key, the Alt chord", () => {
    for (const byte of CHORD_BYTES) {
      expect(tokenizeTerminalInput(`${ESC}${byte}`).keys).toEqual([`${ESC}${byte}`]);
    }
  });

  test("red first: text, chords and sequences in one piece keep their order", () => {
    expect(tokenizeTerminalInput("a\x1b:1\x1b;").keys).toEqual(["a", "\x1b:", "1", "\x1b;"]);
    expect(tokenizeTerminalInput("\x1b[A\x1b:x").keys).toEqual(["Up", "\x1b:", "x"]);
    expect(tokenizeTerminalInput("\x1b\x1b:").keys).toEqual([ESC, "\x1b:"]);
    expect(tokenizeTerminalInput("\x1b:\x1b").keys).toEqual(["\x1b:", ESC]);
    // Several chords in a row, each with its own byte — the Shift-ed ones too.
    expect(tokenizeTerminalInput("\x1bp\x1bn\x1bA").keys).toEqual(["\x1bp", "\x1bn", "\x1bA"]);
  });

  test("every printable byte of ASCII makes a chord; nothing else does", () => {
    for (const byte of CHORD_BYTES) {
      expect(tokenizeTerminalInput(`${ESC}${byte}`).keys).toEqual([`${ESC}${byte}`]);
    }
    for (const byte of NOT_CHORD) {
      expect(tokenizeTerminalInput(`${ESC}${byte}`).keys).toEqual([ESC, ...alone(byte)]);
    }
  });

  test("Escape and `[`: never a chord — the start of a sequence, held until its bytes come", () => {
    // The one state the decoder keeps between two pieces, as before this change.
    const held = tokenizeTerminalInput(`${ESC}[`);
    expect(held.keys).toEqual([]);
    expect(held.pending).toBe(`${ESC}[`);
    expect(tokenizeTerminalInput("A", held.pending).keys).toEqual(["Up"]);
    // …with a byte that completes no sequence of the table: the Escape, then the bytes.
    expect(tokenizeTerminalInput(`${ESC}[Z`).keys).toEqual([ESC, "[", "Z"]);
    expect(tokenizeTerminalInput(`${ESC}[1;3A`).keys).toEqual([ESC, "[", "1", ";", "3", "A"]);
  });

  test("Escape at the end of a piece is the Escape key at once: nothing waits", () => {
    const last = tokenizeTerminalInput("abc\x1b");
    expect(last.keys).toEqual(["a", "b", "c", ESC]);
    expect(last.pending).toBe("");
    const only = tokenizeTerminalInput(ESC);
    expect(only.keys).toEqual([ESC]);
    expect(only.pending).toBe("");
  });

  test("two pieces are two keys: Escape in one, the byte in the next", () => {
    for (const byte of [...CHORD_BYTES, ...NOT_CHORD]) {
      const first = tokenizeTerminalInput(ESC);
      const second = tokenizeTerminalInput(byte, first.pending);
      expect(first.keys).toEqual([ESC]);
      expect(second.keys).toEqual(alone(byte));
      expect(second.pending).toBe("");
    }
  });

  test("the keys that begin with an Escape by design never become Alt keys", () => {
    for (const sequence of OWN_ESCAPE_SEQUENCES) {
      const { keys } = tokenizeTerminalInput(sequence);
      // Either the key by its name, or the Escape first and its bytes after: never a key
      // that is an Escape and one more byte.
      const named = keys.length === 1 && keys[0] !== ESC;
      const split = keys[0] === ESC;
      expect(named || split).toBe(true);
      for (const key of keys) expect(key === ESC || key.length > 2 || !key.startsWith(ESC)).toBe(true);
    }
  });

  test("a sequence cut after its first byte is still that key (the state the decoder keeps)", () => {
    // Not F1 to F4: their `O` is a printable byte, so Escape and O are the chord M-O (below).
    const CSI = OWN_ESCAPE_SEQUENCES.slice(0, 35).filter((s) => !s.startsWith("\x1bO"));
    for (const sequence of CSI) {
      for (let cut = 2; cut < sequence.length; cut++) {
        const first = tokenizeTerminalInput(sequence.slice(0, cut));
        const second = tokenizeTerminalInput(sequence.slice(cut), first.pending);
        expect([...first.keys, ...second.keys]).toEqual(tokenizeTerminalInput(sequence).keys);
        expect(second.pending).toBe("");
      }
    }
  });

  test("Escape and O: F1 to F4 in one piece stay the function keys; alone, or with another byte, it is M-O", () => {
    for (const [sequence, name] of [["\x1bOP", "F1"], ["\x1bOQ", "F2"], ["\x1bOR", "F3"], ["\x1bOS", "F4"]] as const) {
      expect(tokenizeTerminalInput(sequence).keys).toEqual([name]);
      expect(tokenizeTerminalInput(`${sequence}x`).keys).toEqual([name, "x"]);
      // Their bytes in two pieces are two keys (K6): the chord, then the letter.
      const first = tokenizeTerminalInput("\x1bO");
      expect(first.keys).toEqual(["\x1bO"]);
      expect(first.pending).toBe("");
      expect(tokenizeTerminalInput(sequence.slice(2), first.pending).keys).toEqual([sequence[2]!]);
    }
    expect(tokenizeTerminalInput("\x1bO").keys).toEqual(["\x1bO"]); // alone: M-O, at once
    expect(tokenizeTerminalInput("\x1bOa\x1bOA").keys).toEqual(["\x1bO", "a", "\x1bO", "A"]);
  });

  test("K6, the other side: a sequence cut right after its Escape is Escape, then its bytes", () => {
    // The Escape was alone in a piece, so it was the Escape key at once; nothing waited
    // for the `[`. (What main does today as well.)
    for (const sequence of OWN_ESCAPE_SEQUENCES) {
      const first = tokenizeTerminalInput(ESC);
      const second = tokenizeTerminalInput(sequence.slice(1), first.pending);
      expect([JSON.stringify(sequence), first.keys, second.keys]).toEqual([JSON.stringify(sequence), [ESC], alone(sequence.slice(1))]);
    }
  });

  test("a sequence, a chord and text after one another in one piece", () => {
    expect(tokenizeTerminalInput("\x1b[A\x1b:\x1bOPz").keys).toEqual(["Up", "\x1b:", "F1", "z"]);
    // A chord after the bytes of an unknown sequence: the Escape is alone, the rest is text.
    expect(tokenizeTerminalInput("\x1b[Z\x1b:").keys).toEqual([ESC, "[", "Z", "\x1b:"]);
  });
});

describe("#399 door 3 — what the keys do in the editor", () => {
  type Mode = "normal" | "insert" | "visual";
  const MODES: Mode[] = ["normal", "insert", "visual"];
  const ENTER: Record<Mode, (ed: Editor) => Promise<void>> = {
    normal: async () => undefined,
    insert: async (ed) => { await ed.handleKey("i"); await ed.handleKey("z"); },
    visual: async (ed) => { await ed.handleKey("v"); },
  };
  /** What the editor shows: its mode, its status line, its text, its cursor, its minibuffer. */
  const stateOf = (ed: Editor): Record<string, unknown> => {
    const s = ed.getEditorState();
    return {
      mode: s.mode,
      status: s.statusMessage ?? null,
      text: textOf(ed),
      cursor: s.cursorPosition,
      minibuffer: s.minibufferView?.prompt ?? null,
    };
  };
  const textOf = (ed: Editor): string => {
    const content = ed.getEditorState().currentBuffer?.getContent() as unknown as { right?: string } | undefined;
    return content?.right ?? "";
  };
  const opened = async (mode: Mode, content = "one\ntwo\nthree\n"): Promise<{ ed: Editor; state: () => Record<string, unknown> }> => {
    const ed = await createStartedEditor(content);
    await ed.handleKey("j"); // cursor on line 1
    await ENTER[mode](ed);
    return { ed, state: () => stateOf(ed) };
  };
  /** The keys of ONE piece of input, as the decoder makes them, typed into the editor. */
  const type = async (ed: Editor, piece: string): Promise<void> => {
    for (const key of tokenizeTerminalInput(piece).keys) await ed.handleKey(key);
  };

  test("the key is the one the keymaps know: the editor names Escape and `:` M-:", async () => {
    const { ed, state } = await opened("normal");
    await type(ed, "\x1b:");
    expect(state()).toMatchObject({ mode: "mx", minibuffer: "Eval: " });
    // …and it is what the socket sends for the key by its name.
    const other = await opened("normal");
    await other.ed.handleKey("\x1b:");
    expect(other.state()).toEqual(state());
  });

  const MATRIX: Record<Mode, Record<string, Record<string, unknown>>> = {
    normal: {
      "\x1b:": { mode: "mx", minibuffer: "Eval: ", status: "" },
      "\x1b;": { mode: "normal", status: "No comment syntax for major mode 'fundamental'" },
      "\x1b": { mode: "normal", text: "one\ntwo\nthree\n" },
      "\x1b\x1b[A": { mode: "normal", cursor: expect.objectContaining({ line: 0 }), text: "one\ntwo\nthree\n" },
      "\x1b\x01": { mode: "normal", status: "No number on line", text: "one\ntwo\nthree\n" },
      "\x1b\x1b": { mode: "normal", text: "one\ntwo\nthree\n" },
    },
    insert: {
      "\x1b:": { mode: "insert", status: "Unbound key in insert mode: M-:" },
      "\x1b;": { mode: "insert", status: "Unbound key in insert mode: M-;" },
      "\x1b": { mode: "normal", status: "", text: "one\nztwo\nthree\n" },
      "\x1b\x1b[A": { mode: "normal", cursor: expect.objectContaining({ line: 0 }), text: "one\nztwo\nthree\n" },
      "\x1b\x01": { mode: "normal", status: "No number on line", text: "one\nztwo\nthree\n" },
      "\x1b\x1b": { mode: "normal", text: "one\nztwo\nthree\n" },
    },
    visual: {
      "\x1b:": { mode: "visual", status: "Unbound key in visual mode: M-:" },
      "\x1b;": { mode: "visual", status: "No comment syntax for major mode 'fundamental'" },
      "\x1b": { mode: "normal", status: "", text: "one\ntwo\nthree\n" },
      "\x1b\x1b[A": { mode: "normal", cursor: expect.objectContaining({ line: 0 }), text: "one\ntwo\nthree\n" },
      "\x1b\x01": { mode: "normal", status: "No number on line", text: "one\ntwo\nthree\n" },
      "\x1b\x1b": { mode: "normal", text: "one\ntwo\nthree\n" },
    },
  };

  test("the matrix of the spec: Escape with a printable key, alone, with an arrow key, with a Ctrl key", async () => {
    // Every cell runs: one report names each cell that is not what the spec says.
    const cells: [Mode, string, Record<string, unknown>, Record<string, unknown>][] = [];
    for (const mode of MODES) {
      for (const [piece, expected] of Object.entries(MATRIX[mode])) {
        const { ed, state } = await opened(mode);
        await type(ed, piece);
        cells.push([mode, JSON.stringify(piece), state(), expected]);
      }
    }
    for (const [mode, piece, state, expected] of cells) {
      expect([mode, piece, state]).toEqual([mode, piece, expect.objectContaining(expected)]);
    }
  }, 120_000);

  /** In each mode: the chords that are bound there and chords that are not. */
  const CHORDS: Record<Mode, string[]> = {
    normal: [":", ";", "u", "x", "A", "0"],
    insert: ["u", ":", "x"],
    visual: [";", ":", "x"],
  };

  test("a chord is ONE key to the editor — M-<byte>, the key the keymaps know — bound or not", async () => {
    for (const mode of MODES) {
      for (const byte of CHORDS[mode]) {
        const stream = await opened(mode);
        await type(stream.ed, `${ESC}${byte}`);
        const named = await opened(mode);
        // By its NAME, the way the socket sends it (`<M-:>`).
        await named.ed.handleKey(`M-${byte}`);
        expect([mode, JSON.stringify(byte), stream.state()]).toEqual([mode, JSON.stringify(byte), named.state()]);
      }
    }
  }, 120_000);

  test("the space: the editor names Escape and a space `M- `; no keymap has it", async () => {
    const { ed, state } = await opened("normal");
    await type(ed, `${ESC} `);
    expect(state()).toMatchObject({ mode: "normal", status: "Unbound key: M- " });
  });

  test("two keys sent apart are Escape, then the key — in every mode (K6)", async () => {
    for (const mode of MODES) {
      for (const byte of [":", ";", "u", "x"]) {
        const apart = await opened(mode);
        await apart.ed.handleKey(ESC);
        await apart.ed.handleKey(byte);
        // From normal mode the key is a vim key; from insert and visual the Escape left
        // the mode first, so the key is the same vim key.
        expect([mode, byte, apart.state()]).toEqual([mode, byte, expect.objectContaining({ mode: byte === ":" ? "command" : "normal", minibuffer: null })]);
      }
    }
  }, 120_000);

  test("the Steep path too: one piece, one key, eval-expression", async () => {
    const ed = await createStartedEditor("");
    const messages = tokenizeSteepInput("\x1b:", "").messages;
    expect(messages.map((m) => m.key)).toEqual(["\x1b:"]);
    await dispatchSerialized(messages, async (msg) => { await ed.handleKey(msg.key); }, Promise.resolve());
    expect(ed.getEditorState().mode).toBe("mx");
    expect(ed.getEditorState().minibufferView?.prompt).toBe("Eval: ");
  });

  test("a binding on an Alt key, end to end from the bytes: M-p and M-n walk the history of the minibuffer", async () => {
    const ed = await createStartedEditor("");
    const input = (): string => ed.getEditorState().minibufferView?.input ?? "";
    await type(ed, "\x1b:"); // eval-expression
    for (const ch of "(+ 1 2)") await ed.handleKey(ch);
    await ed.handleKey("Enter");
    expect(ed.getEditorState().statusMessage).toBe("=> 3");
    await type(ed, "\x1b:");
    expect(input()).toBe("");
    await type(ed, "\x1bp"); // M-p: the form before
    expect(input()).toBe("(+ 1 2)");
    await type(ed, "\x1bn"); // M-n: the form after (none: back to the empty input)
    expect(input()).toBe("");
    // Two pieces are two keys: Escape closes the minibuffer, and `p` is a vim key.
    const other = await createStartedEditor("");
    for (const ch of "(+ 1 2)") await other.handleKey(ch);
    await other.handleKey("Enter");
    await type(other, "\x1b:");
    await type(other, ESC);
    expect(other.getEditorState().minibufferView).toBeUndefined();
  });
});
