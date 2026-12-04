import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { getVisibleViewportLeft, getVisibleViewportTop } from "../../src/frontend/render/buffer-lines.ts";
import { editorStateToJson } from "../../src/server/serialize.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";

/**
 * #420 — after a capture is filed from a long buffer, `j` in the next buffer scrolls the page
 * under the cursor (the top of the view follows the cursor until `zz`).
 *
 * SPEC-420: a buffer that comes into a window by a switch is shown from its first line. The top
 * and the left of the view belong to the buffer that was shown before; they stayed, and every
 * renderer puts the cursor's line at the top when the cursor is above the top it holds.
 *
 * Three levels, each with its own proof:
 * 1. THE REAL PATH (V-1): the terminal client in a pseudo-terminal of 93 by 41, on a daemon of
 *    this process: the keys of the issue, written to the terminal.
 * 2. THE REPRODUCTION IN AN EDITOR (V-2): the same keys in an editor of 80 by 24; the top the
 *    editor holds, the first row a client receives, the first row every renderer shows.
 * 3. THE RULE AT EVERY DOOR (V-3 to V-5): each way another buffer comes into a window, and what
 *    the rule does not touch.
 */

// An editor of 80 by 24 (the size of the terminal of the fixture).
const COLS = 80;
const ROWS = 24;
/** The rows the terminal client gives the buffer in normal mode, without a tab bar and without
 *  a minibuffer (src/client/tui-client.ts: the height of the terminal, less its status line). */
const WINDOW_ROWS = ROWS - 1;
/** A pseudo-terminal of 93 by 41: the size of the reproduction of the issue. */
const PTY_COLS = 93;
const PTY_ROWS = 41;
const CLEAR_SCREEN = "\x1b[2J\x1b[H"; // every frame the client draws opens with it
const MODE_LINE = /--(?:[A-Z]+|M-X)--/;
const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
const REPO = join(TUI, "../../..");

/** One line of a buffer of the tests: its name, its number, and padding past the fortieth column,
 *  so that a view scrolled to the right by twenty columns has text to show. */
const line = (prefix: string, n: number): string => `${prefix} ${n} ${"x".repeat(44)}`;
const lines = (prefix: string, count: number): string => Array.from({ length: count }, (_, i) => line(prefix, i + 1)).join("\n") + "\n";
const LONG = lines("long", 60);
const SHORT = lines("short", 10);

/** A T-Lisp form evaluated in the editor, its answer as text. */
const tl = (ed: Editor, form: string): string => {
  const value = executeTlisp(ed, form) as { value?: unknown };
  return String(value && typeof value === "object" && "value" in value ? value.value : value);
};

/** The scrolled setup of the rows: the cursor is inside the view and is a line of both buffers
 *  of the fixture (the buffer of 60 lines and the buffer of 10 lines shown next). The constants
 *  and the assertions below give the place; each row asserts it before its door opens. */
const SCROLLED = { top: 4, left: 20 };
const SCROLLED_LINE = 5;
/** The scrolled view as the four readers see it: held, shown, and the first row on the wire. */
const SCROLLED_VIEW = { top: 4, left: 20, shownTop: 4, shownLeft: 20 };
const scrollAsTheKeysLeaveIt = (ed: Editor): void => {
  executeTlisp(ed, "(progn (cursor-move 4 25) (viewport-top-set 4) (viewport-left-set 20))");
};
type View = { top: number; left: number };
/** The top and the left the editor holds (what `viewport-top-get` and `viewport-left-get` read). */
const held = (ed: Editor): View => ({ top: ed.getModel().viewportTop, left: ed.getModel().viewportLeft ?? 0 });
/** The first row every renderer shows: the one clamp, with the rows of the window. */
const shownTop = (ed: Editor): number => getVisibleViewportTop(ed.getState(), WINDOW_ROWS);
/** The first column the renderer shows for the line of the cursor. */
const shownLeft = (ed: Editor): number => getVisibleViewportLeft(ed.getState(), COLS);
/** The first row a client receives: the rows on the wire are counted from the top the editor holds. */
const firstWireRow = (ed: Editor): string => editorStateToJson(ed.getState(), WINDOW_ROWS, COLS).visibleLines[0] ?? "";
/** The first line of the buffer shown. */
const firstLine = (ed: Editor): string => tl(ed, "(buffer-get-line 0)");
/** The whole view as the four readers above see it. */
const view = (ed: Editor): View & { shownTop: number; shownLeft: number; firstWireRow: string } =>
  ({ ...held(ed), shownTop: shownTop(ed), shownLeft: shownLeft(ed), firstWireRow: firstWireRow(ed) });
/** The top and the left in the record of the focused window, as a workspace keeps them. */
const keptOfFocusedWindow = (ed: Editor): { bufferName?: string; top: number; left: number } => {
  const window = ed.exportWorkspace().windows[ed.getModel().currentWindowIndex ?? 0];
  return { bufferName: window?.bufferName, top: window?.viewportTop ?? -1, left: window?.viewportLeft ?? -1 };
};
/** The cursor of the model, zero-based (line, column). The rule moves the view and never the
 *  cursor: `buffer-switch` puts the cursor on the first line and the first column, as it did;
 *  the four other doors keep it where it was. */
type Place = { line: number; column: number };
const cursor = (ed: Editor): Place => {
  const { line, column } = ed.getModel().cursorPosition;
  return { line, column };
};
/** The cursor where `scrollAsTheKeysLeaveIt` leaves it (line 5, column 26: zero-based 4, 25). */
const SCROLLED_CURSOR: Place = { line: 4, column: 25 };
/** The cursor on the first line and the first column. */
const ORIGIN: Place = { line: 0, column: 0 };

/** A started editor on the buffer LONG of 60 lines, with the buffer SHORT of 10 lines beside it. */
const editorOnLong = async (): Promise<EditorFixture> => {
  const fixture = await createEditorFixture({ initialContent: LONG, bufferName: "long" });
  executeTlisp(fixture.editor, '(progn (buffer-create "short") (switch-to-buffer "short"))');
  executeTlisp(fixture.editor, `(buffer-insert ${JSON.stringify(SHORT)})`);
  executeTlisp(fixture.editor, '(switch-to-buffer "long")');
  return fixture;
};

describe("#420 V-2: the reproduction in an editor — SPC r d, C-c C-c, SPC r t, then j", () => {
  test("after a capture is filed from a long buffer, j in the daily note moves the cursor and the first line stays on the first row", async () => {
    const vault = mkdtempSync(join(tmpdir(), "tmax420-repro-"));
    const previousCwd = process.cwd();
    process.chdir(vault);
    // The issue: a.md of 35 lines or more, each a row of a table wider than the window.
    const table = Array.from({ length: 60 }, (_, i) => `| col one ${i + 1} | col two ${i + 1} | col three ${i + 1} | col four ${i + 1} | col five ${i + 1} | col six ${i + 1} |`).join("\n") + "\n";
    const fixture = await createEditorFixture({ initialContent: table, bufferName: "a.md" });
    const { editor: ed } = fixture;
    try {
      // Step 1: the cursor near the end of the long buffer, the view still at the top.
      executeTlisp(ed, "(progn (cursor-move (- (buffer-line-count) 1) 100000))");
      expect(tl(ed, "(+ (cursor-line) 1)")).toBe("61");
      expect(held(ed).top).toBe(0);

      // Steps 2 and 3: SPC r d, a text, C-c C-c.
      for (const key of [" ", "r", "d"]) await ed.handleKey(key);
      expect(tl(ed, "(buffer-current)")).toBe("*Capture*");
      for (const key of "a thought") await ed.handleKey(key);
      await ed.handleKey("C-c");
      await ed.handleKey("C-c");
      expect(tl(ed, "(buffer-current)")).toBe("a.md");
      expect(tl(ed, "(+ (cursor-line) 1)")).toBe("61");
      expect(tl(ed, "(editor-status)")).toContain("Captured to");

      // Step 3: SPC r t — the daily note, line 1, column 1, from its first line.
      for (const key of [" ", "r", "t"]) await ed.handleKey(key);
      const note = tl(ed, "(buffer-current)");
      expect(note).toMatch(/^daily\/\d{4}-\d\d-\d\d\.md$/);
      const first = firstLine(ed);
      expect(first).toMatch(/^# \d{4}-\d\d-\d\d$/);
      expect(tl(ed, "(buffer-text)")).toContain("- [");
      expect(cursor(ed)).toEqual(ORIGIN);
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });

      // Steps 4 and 5: j moves the cursor (line 2, column 1 — zero-based 1, 0); the view stays.
      await ed.handleKey("j");
      expect(cursor(ed)).toEqual({ line: 1, column: 0 });
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });
      await ed.handleKey("j");
      expect(cursor(ed)).toEqual({ line: 2, column: 0 });
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });
      await ed.handleKey("k");
      expect(cursor(ed)).toEqual({ line: 1, column: 0 });
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });
    } finally {
      fixture.dispose();
      process.chdir(previousCwd);
      rmSync(vault, { recursive: true, force: true });
    }
  });
});

/** One door: from the long buffer scrolled as the keys leave it, another buffer comes into the window. */
type Door = {
  /** The row of the table: the door and the primitive or the method that goes through it. */
  readonly door: string;
  /** Makes the editor reach the door with LONG shown and scrolled; leaves nothing else to do. */
  readonly prepare?: (ed: Editor) => void;
  /** The door itself. */
  readonly open: (ed: Editor) => void;
  /** The name of the buffer shown next. */
  readonly shown: string;
  /** Where the door leaves the cursor: the rule moves the view and never the cursor. */
  readonly cursorAfter: Place;
  /** The same, for the title of the row. */
  readonly cursorSaid: string;
  /** The first line of the buffer shown, when it is a line of the fixture; absent, the row
   *  takes the first line of the buffer as it is (a buffer of log lines). */
  readonly firstShown?: string;
};

const DOORS: readonly Door[] = [
  {
    door: "buffer-switch, the primitive under switch-to-buffer, :e and find-file-open",
    open: (ed) => { executeTlisp(ed, '(switch-to-buffer "short")'); },
    shown: "short",
    cursorAfter: ORIGIN,
    cursorSaid: "puts the cursor on line 1",
  },
  {
    door: "buffer-switch-silent, the primitive under next-buffer and previous-buffer",
    open: (ed) => { executeTlisp(ed, '(buffer-switch-silent "short")'); },
    shown: "short",
    cursorAfter: SCROLLED_CURSOR,
    cursorSaid: "keeps the cursor where it was",
  },
  {
    // The survivor of a kill is the most recent other buffer that is not special: short was
    // shown before long.
    door: "buffer-kill of the buffer that is in the window: the survivor is shown",
    prepare: (ed) => { executeTlisp(ed, '(progn (switch-to-buffer "short") (switch-to-buffer "long"))'); },
    open: (ed) => { executeTlisp(ed, '(buffer-kill "long")'); },
    shown: "short",
    cursorAfter: SCROLLED_CURSOR,
    cursorSaid: "keeps the cursor where it was",
  },
  {
    // A tab holds a buffer of its own: tab-new makes it (an empty buffer under the name), the
    // text is put in it, then long is shown again, scrolled, and tab-next goes to the tab.
    door: "a tab: tab-next shows the buffer of another tab",
    prepare: (ed) => {
      executeTlisp(ed, `(progn (tab-new "tabshort") (buffer-insert ${JSON.stringify(lines("tabshort", 10))}) (switch-to-buffer "long"))`);
    },
    open: (ed) => { executeTlisp(ed, "(tab-next)"); },
    shown: "tabshort",
    cursorAfter: SCROLLED_CURSOR,
    cursorSaid: "keeps the cursor where it was",
  },
  {
    door: "createBuffer while a window exists: the method under openFile and tab-new",
    open: (ed) => { ed.createBuffer("made", lines("made", 10)); },
    shown: "made",
    cursorAfter: SCROLLED_CURSOR,
    cursorSaid: "keeps the cursor where it was",
  },
  // observability-buffer puts a buffer of log lines in the window through the setter of the
  // editor (the door of buffer-switch too): one row for each category it knows.
  ...([
    ["messages", "*Messages*"],
    ["daemon", "*daemon*"],
    ["shell", "*Shell Output*"],
    ["process", "*Async Output*"],
    ["test", "*Tests*"],
  ] as const).map(([category, buffer]): Door => ({
    door: `observability-buffer, the primitive that shows a buffer of log lines (${buffer})`,
    open: (ed) => { executeTlisp(ed, `(observability-buffer "${category}")`); },
    shown: buffer,
    cursorAfter: SCROLLED_CURSOR,
    cursorSaid: "keeps the cursor where it was",
  })),
];

describe("#420 V-3: the rule at every door — another buffer in the window is shown from its first line and its first column", () => {
  for (const { door, prepare, open, shown, cursorAfter, cursorSaid, firstShown } of DOORS) {
    test(`${door}: the view of the buffer shown starts at its first line and its first column, the door ${cursorSaid}, and a pane split off afterwards takes that view`, async () => {
      const fixture = await editorOnLong();
      const { editor: ed } = fixture;
      try {
        prepare?.(ed);
        scrollAsTheKeysLeaveIt(ed);
        expect(tl(ed, "(buffer-current)")).toBe("long");
        // The setup made the scrolled view: held, shown and on the wire; the cursor is in it.
        expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: line("long", SCROLLED_LINE) });
        expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
        // The record of the focused pane holds the scroll too (a record is written when the
        // focus leaves its pane: a split, the focus down and back up), so that a workspace
        // that kept the record instead of the model could not pass for one that keeps the model.
        executeTlisp(ed, '(progn (split-window-below) (window-move-focus "down") (window-move-focus "up"))');
        expect(tl(ed, "(window-current)")).toBe("0");
        expect(keptOfFocusedWindow(ed)).toEqual({ bufferName: "long", top: SCROLLED.top, left: SCROLLED.left });

        open(ed);

        expect(tl(ed, "(buffer-current)")).toBe(shown);
        // The first line of the buffer shown: a line of the fixture, or the first log line.
        const first = firstLine(ed);
        if (firstShown !== undefined) expect(first).toBe(firstShown);
        expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });
        expect(cursor(ed)).toEqual(cursorAfter);
        // What a workspace keeps of the focused window: the buffer shown and its new view.
        expect(keptOfFocusedWindow(ed)).toEqual({ bufferName: shown, top: 0, left: 0 });
        // A pane split off after the door takes the view of the buffer shown now, not the one
        // the record of the pane held: the focus goes to the new pane.
        executeTlisp(ed, "(split-window-below)");
        executeTlisp(ed, '(window-move-focus "down")');
        expect(tl(ed, "(window-current)")).toBe("1");
        expect(tl(ed, "(buffer-current)")).toBe(shown);
        expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: first });
      } finally {
        fixture.dispose();
      }
    });
  }

  test("V-3: a workspace saved and loaded after a switch: the pane that takes the focus back shows the first line of its buffer", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      executeTlisp(ed, "(split-window-below)");
      executeTlisp(ed, '(window-move-focus "down")');
      expect(tl(ed, "(window-current)")).toBe("1");
      // The record of the pane below holds a scroll of its own (written when the focus
      // leaves it): long, from its seventh line and its twenty-first column — the pane
      // was split off a view scrolled to the right.
      executeTlisp(ed, '(progn (cursor-move 8 10) (viewport-top-set 6))');
      executeTlisp(ed, "(window-next)");
      executeTlisp(ed, "(window-next)");
      expect(tl(ed, "(window-current)")).toBe("1");
      expect(held(ed)).toEqual({ top: 6, left: 20 });
      // Another buffer comes into the pane: buffer-switch.
      executeTlisp(ed, '(switch-to-buffer "short")');
      expect(keptOfFocusedWindow(ed)).toEqual({ bufferName: "short", top: 0, left: 0 });
      // Saved, loaded (the focus is on the first pane again), and the focus comes back.
      ed.applyWorkspace(ed.exportWorkspace());
      expect(tl(ed, "(window-current)")).toBe("0");
      executeTlisp(ed, "(window-next)");
      expect(tl(ed, "(window-current)")).toBe("1");
      expect(tl(ed, "(buffer-current)")).toBe("short");
      // The cursor is not read here: a record keeps the cursor it had, and the cursor is not
      // of this spec (section 3 of the spec).
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: line("short", 1) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-4: buffer-switch to the buffer already in the window puts the cursor on line 1 and the view with it", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      expect(held(ed)).toEqual(SCROLLED);
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      executeTlisp(ed, '(switch-to-buffer "long")');
      expect(cursor(ed)).toEqual(ORIGIN);
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: line("long", 1) });
    } finally {
      fixture.dispose();
    }
  });
});

describe("#420 V-5: what the rule does not touch", () => {
  test("V-5a: an insertion in a scrolled buffer keeps its top and its left", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      expect(held(ed)).toEqual(SCROLLED);
      const before = line("long", SCROLLED_LINE);
      executeTlisp(ed, '(buffer-insert "x")');
      const after = `${before.slice(0, 25)}x${before.slice(25)}`;
      expect(tl(ed, `(buffer-get-line ${SCROLLED_LINE - 1})`)).toBe(after);
      expect(cursor(ed)).toEqual({ line: 4, column: 26 }); // one letter further
      expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: after });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5b: buffer-switch-silent, asked for the buffer already in the window, keeps the top and the left", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      expect(held(ed)).toEqual(SCROLLED);
      executeTlisp(ed, '(buffer-switch-silent "long")');
      expect(tl(ed, "(buffer-current)")).toBe("long");
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: line("long", SCROLLED_LINE) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5b: a tab that holds the buffer in the window, by tab-next, keeps the top and the left", async () => {
    // The buffer is made by the tab itself, so that the one tab holds it.
    const fixture = await createEditorFixture({ initialContent: "" });
    const { editor: ed } = fixture;
    try {
      executeTlisp(ed, `(progn (tab-new "long") (buffer-insert ${JSON.stringify(LONG)}))`);
      scrollAsTheKeysLeaveIt(ed);
      expect(tl(ed, "(buffer-current)")).toBe("long");
      expect(held(ed)).toEqual(SCROLLED);
      executeTlisp(ed, "(tab-next)");
      expect(tl(ed, "(buffer-current)")).toBe("long");
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: line("long", SCROLLED_LINE) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5c: buffer-kill of a buffer that is not in the window, when its survivor is the buffer shown, keeps the top, the left and the cursor", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      expect(held(ed)).toEqual(SCROLLED);
      executeTlisp(ed, '(buffer-kill "short")');
      expect(tl(ed, "(buffer-current)")).toBe("long");
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: line("long", SCROLLED_LINE) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5c: buffer-kill of a buffer that is not in the window, when its survivor is another buffer, shows that buffer from its first line and its first column", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      // The survivor of a kill is the most recent other buffer that is not special. short is
      // made the most recent, then long is shown again without a change of recency (the
      // rotation of next-buffer switches that way), and a third buffer is there to be killed.
      executeTlisp(ed, '(progn (switch-to-buffer "short") (buffer-switch-silent "long") (buffer-create "third"))');
      expect(tl(ed, "(buffer-current)")).toBe("long");
      scrollAsTheKeysLeaveIt(ed);
      expect(held(ed)).toEqual(SCROLLED);
      executeTlisp(ed, '(buffer-kill "third")');
      expect(tl(ed, "(buffer-current)")).toBe("short");
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      expect(view(ed)).toEqual({ top: 0, left: 0, shownTop: 0, shownLeft: 0, firstWireRow: line("short", 1) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5d: a scroll asked after a switch is kept", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      executeTlisp(ed, '(progn (switch-to-buffer "short") (viewport-top-set 3) (viewport-left-set 4) (cursor-move 5 10))');
      expect(tl(ed, "(buffer-current)")).toBe("short");
      expect(cursor(ed)).toEqual({ line: 5, column: 10 });
      expect(view(ed)).toEqual({ top: 3, left: 4, shownTop: 3, shownLeft: 4, firstWireRow: line("short", 4) });
    } finally {
      fixture.dispose();
    }
  });

  test("V-5e: a pane that takes the focus back shows the top of its own record", async () => {
    const fixture = await editorOnLong();
    const { editor: ed } = fixture;
    try {
      scrollAsTheKeysLeaveIt(ed);
      expect(tl(ed, "(window-current)")).toBe("0");
      executeTlisp(ed, "(split-window-below)");
      executeTlisp(ed, '(window-move-focus "down")');
      expect(tl(ed, "(window-current)")).toBe("1");
      // The pane below shows short (buffer-switch starts it at its first line, then a
      // scroll is asked), from its seventh line, the cursor on its ninth line.
      executeTlisp(ed, '(progn (switch-to-buffer "short") (cursor-move 8 10) (viewport-top-set 6))');
      expect(held(ed)).toEqual({ top: 6, left: 0 });
      // To the pane above: long, from line 5, as its record holds it.
      executeTlisp(ed, "(window-next)");
      expect(tl(ed, "(window-current)")).toBe("0");
      expect(tl(ed, "(buffer-current)")).toBe("long");
      expect(cursor(ed)).toEqual(SCROLLED_CURSOR);
      expect(view(ed)).toEqual({ ...SCROLLED_VIEW, firstWireRow: line("long", SCROLLED_LINE) });
      // And back: short, from its seventh line.
      executeTlisp(ed, "(window-next)");
      expect(tl(ed, "(window-current)")).toBe("1");
      expect(tl(ed, "(buffer-current)")).toBe("short");
      expect(firstLine(ed)).toBe(line("short", 1));
      expect(cursor(ed)).toEqual({ line: 8, column: 10 });
      expect(view(ed)).toEqual({ top: 6, left: 0, shownTop: 6, shownLeft: 0, firstWireRow: line("short", 7) });
    } finally {
      fixture.dispose();
    }
  });
});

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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll PREDICATE until it holds; throws past the deadline (real timers, so: generous). */
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

describe("#420 V-1: the real path — the terminal client in a pseudo-terminal of 93 by 41", () => {
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let vault: string;
  let previousCwd: string;
  let tui: PTYHandle | undefined;
  let raw: string;
  let ended: boolean;

  type Frame = { text: string; rows: string[] };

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

  const evalIn = async (observer: RemoteEditor, code: string): Promise<string> => {
    const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
    return String(await inner.sendRequest("eval", { code }));
  };

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i420-home-"));
    vault = mkdtempSync(join(tmpdir(), "i420-vault-"));
    previousCwd = process.cwd();
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    // The daily note is a path relative to the working folder of the daemon (daily/<date>.md).
    process.chdir(vault);
    server = new TmaxServer(testSocketPath("view-420"), true);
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
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    process.chdir(previousCwd);
    rmSync(isoHome, { recursive: true, force: true });
    rmSync(vault, { recursive: true, force: true });
  });

  test("THE PROOF: after a capture is filed from a long buffer, j in the daily note moves the cursor and the first line of the note stays on the first row", async () => {
    // a.md of 60 lines, each a row of a table wider than the window.
    const table = Array.from({ length: 60 }, (_, i) => `| col one ${i + 1} | col two ${i + 1} | col three ${i + 1} | col four ${i + 1} | col five ${i + 1} | col six ${i + 1} |`).join("\n") + "\n";
    writeFileSync(join(vault, "a.md"), table);

    const observer = new RemoteEditor(sockPath);
    await observer.start();
    await evalIn(observer, '(find-file-open "a.md")');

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
      cols: PTY_COLS,
      rows: PTY_ROWS,
    });
    tui.onOutput((data) => { raw += data; });
    tui.onExit(() => { ended = true; });

    await waitForFrame((frame) => frame.text.includes("col one 1"), "the file on the screen");
    // The client draws its first frame BEFORE it attaches its key listener, so keys typed
    // in the first milliseconds are dropped. Buffer TEXT is the witness that keys arrive;
    // the text typed for the witness is erased again.
    const bufferText = async (): Promise<string> => evalIn(observer, "(buffer-text)");
    const original = await bufferText();
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (Date.now() > deadline) throw new Error("the client's key loop never came alive");
      tui.write("ix");
      // The cursor is on line 1, column 1: the letter typed goes before the first character.
      const arrived = await waitFor(async () => (await bufferText()) === `x${original}`, "typed text to reach the daemon", 1_500).then(() => true, () => false);
      if (!arrived) continue; // dropped during startup: type again
      tui.write("\x7f\x1b");
      await waitForFrame((f) => f.text.includes("--NORMAL--"), "insert mode to be left");
      if ((await bufferText()) === original) break;
      throw new Error("the buffer is not back to its text after the erase");
    }

    // Step 1 of the issue: the cursor near the end of the long buffer, the view at the top
    // (the lead moved it through the socket).
    await evalIn(observer, "(progn (cursor-move (- (buffer-line-count) 1) 100000) nil)");

    let since = raw.length;
    tui.write(" rd"); // SPC r d
    await waitForFrame((frame) => frame.text.includes("*Capture*"), "the capture popup", since);
    since = raw.length;
    tui.write("a thought");
    // The seeded prefix is 21 characters wide ("- [YYYY-MM-DD HH:MM] "): nine letters typed put
    // the cursor on column 31.
    await waitForFrame((frame) => frame.text.includes("L2 C31"), "the text typed in the capture", since);
    since = raw.length;
    tui.write("\x03\x03"); // C-c C-c
    await waitForFrame((frame) => frame.text.includes("Captured to"), "the capture filed", since);
    since = raw.length;
    tui.write(" rt"); // SPC r t
    await waitForFrame((frame) => frame.text.includes("Daily note:"), "the daily note opened", since);

    // The first line of the note, read in the daemon: it must be on the first row of the window.
    const note = await evalIn(observer, "(buffer-current)");
    expect(note).toMatch(/^daily\/\d{4}-\d\d-\d\d\.md$/);
    const first = (await bufferText()).split("\n")[0] ?? "";
    expect(first).toMatch(/^# \d{4}-\d\d-\d\d$/);
    expect(await bufferText()).toContain("a thought");
    /** The first row of the window: the gutter of line 1 and the text after it. */
    const firstRowOf = (frame: Frame): string => frame.rows[0] ?? "";
    expect(firstRowOf(currentFrame(since))).toContain(first);

    since = raw.length;
    tui.write("j");
    const afterJ = await waitForFrame((frame) => frame.text.includes("L2 C1"), "the cursor on line 2", since);
    expect(firstRowOf(afterJ)).toContain(first);
    expect(firstRowOf(afterJ)).toContain("1"); // the number of line 1 in the gutter

    since = raw.length;
    tui.write("j");
    const afterJJ = await waitForFrame((frame) => frame.text.includes("L3 C1"), "the cursor on line 3", since);
    expect(firstRowOf(afterJJ)).toContain(first);

    since = raw.length;
    tui.write("k");
    const afterK = await waitForFrame((frame) => frame.text.includes("L2 C1"), "the cursor back on line 2", since);
    expect(firstRowOf(afterK)).toContain(first);
  }, 90_000);
});
