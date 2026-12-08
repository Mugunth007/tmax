/**
 * @file search-keys-431.test.ts
 * @description #431 / SPEC-431: the keys typed after `/` reach the search.
 *
 * Three levels, each with its own proof:
 * 1. THE REAL PATH (S-1, S-2): the terminal client in a pseudo-terminal of 80 by 24, on a daemon of this
 *    process and a private socket. The keys are written to the terminal of the client; no binding is made by
 *    hand; the screen is read cell by cell and the state of the editor through the daemon.
 * 2. THE KEYS IN AN EDITOR (S-3 to S-11): the same keys through `handleKey`, the state of the editor and the
 *    rows of the capture.
 * 3. THE PRIMITIVE AND ITS PAGE (S-12).
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Editor } from "../../src/editor/editor.ts";
import type { Range } from "../../src/core/contracts/primitives.ts";
import { bufferText, createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { getDocumentation } from "../../src/editor/api/documentation.ts";
import { cells, has, plainText, type Cell } from "../helpers/terminal-screen.ts";
import { restoreClientEnv, startTuiInPty, type ScreenFrame } from "../helpers/tui-client-pty.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";

/** A T-Lisp file of six lines. `d` is on the first four (column 2, 11, 4 and 2); `defun` on lines 1, 3 and 4.
 *  The last two lines are where a search starts that finds its first match elsewhere. */
const LINES = ['(defun one ()', '  "two words")', ";; defun comment", "(defun two ())", "x", "z"];
const FILE = LINES.join("\n");
const range = (line: number, from: number, to: number): Range => ({ start: { line, column: from }, end: { line, column: to } });
/** The matches of `defun`, of `de`, of `d`, of `def`. */
const DEFUN = [range(0, 1, 6), range(2, 3, 8), range(3, 1, 6)];
const DE = [range(0, 1, 3), range(2, 3, 5), range(3, 1, 3)];
const D = [range(0, 1, 2), range(1, 10, 11), range(2, 3, 4), range(3, 1, 2)];
const DEF = [range(0, 1, 4), range(2, 3, 6), range(3, 1, 4)];
const DEFU = [range(0, 1, 5), range(2, 3, 7), range(3, 1, 5)];

/** The background of a match of the search on the terminal (`#264F78` since #432), of the match the cursor is on
 *  (`#335D8A` since #432), and of the block cursor (black on white). */
const MATCH_BG = "\x1b[48;2;38;79;120m";
const CURRENT_BG = "\x1b[48;2;51;93;138m";
const CURSOR_BG = "\x1b[48;5;231m";
/** The keys as the terminal of a client delivers them to the editor: a byte for a control key (the normalizer
 *  of the editor gives it its name), a name for the arrows. */
const ENTER = "\r";
const ESCAPE = "\x1b";
const BACKSPACE = "\x7f";
const C_G = "\x07";
/** A line of the screen, a cell a mark: C the block cursor, U the match the cursor is on, M a match, . nothing. */
const marksOf = (line: Cell[]): string => line.map((c) => (has(c, CURSOR_BG) ? "C" : has(c, CURRENT_BG) ? "U" : has(c, MATCH_BG) ? "M" : ".")).join("");
/** What line N of the buffer is to show, BUILT from the matches the editor is to hold and where its cursor
 *  is to be — never counted by hand: C the block cursor; U the match the cursor is on (a match that starts
 *  at the cursor, SPEC-422); M another match; . nothing. The line has the cells of TEXT. */
const shown = (text: string, n: number, held: Range[], cursorLine: number, cursorColumn: number): string => {
  const current = held.filter((r) => r.start.line === cursorLine && r.start.column === cursorColumn);
  const from = Math.min(...current.map((r) => r.start.column));
  const to = Math.max(...current.map((r) => r.end.column));
  return [...text].map((_, c) => (n === cursorLine && c === cursorColumn ? "C" : n === cursorLine && current.length > 0 && c >= from && c < to ? "U" : held.some((r) => r.start.line === n && c >= r.start.column && c < r.end.column) ? "M" : ".")).join("");
};
/** The lines FROM to 5 (the buffer has six) as they are to show. */
const linesShown = (from: number, held: Range[], cursorLine: number, cursorColumn: number): string[] => [0, 1, 2, 3, 4, 5].filter((n) => n >= from).map((n) => shown(LINES[n]!, n, held, cursorLine, cursorColumn));

// ── an editor of the fixture ────────────────────────────────────────────────────────────────────────
const fixtures: EditorFixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.dispose(); });
/** An editor on FILE, in normal mode, the cursor at LINE, COLUMN (zero-based). */
const open = async (line = 0, column = 0): Promise<Editor> => {
  const fixture = await createEditorFixture({ initialContent: FILE, bufferName: "a.tlisp" });
  fixtures.push(fixture);
  executeTlisp(fixture.editor, `(cursor-move ${line} ${column})`);
  return fixture.editor;
};
/** The raw answer of one form, as a program evaluates it: the value of the Right, or `ERROR …`. */
const raw = (ed: Editor, form: string): unknown => {
  const r = ed.getInterpreter().execute(form) as { _tag: "Left" | "Right"; left?: { variant: string; message: string }; right?: { type: string; value?: unknown } };
  if (r._tag === "Left") return `ERROR ${r.left?.variant}: ${r.left?.message}`;
  const v = r.right as { type?: string; value?: unknown } | undefined;
  return v?.type === "boolean" || v?.type === "number" || v?.type === "string" ? v.value : v?.type;
};
const active = (ed: Editor): boolean => raw(ed, "(search-incremental-active-p)") === true;
const status = (ed: Editor): string => String(ed.getState().statusMessage ?? "");
const matches = (ed: Editor): Range[] => ed.getState().searchMatches ?? [];
const at = (ed: Editor): string => { const c = ed.getState().cursorPosition; return `${c.line}:${c.column}`; };
/** The text of the current buffer: `getContent` answers a string, or its Either. */
const contentOf = (ed: Editor): string => { const c = ed.getState().currentBuffer!.getContent() as unknown as string | { _tag: "Right"; right: string }; return typeof c === "string" ? c : c.right; };
const line = (ed: Editor, n: number): string => contentOf(ed).split("\n")[n] ?? "<no line>";
const press = async (ed: Editor, ...keys: string[]): Promise<void> => { for (const key of keys) await ed.handleKey(key); };
const NO_NUMBERS = { showLineNumbers: false, relativeLineNumbers: false };
/** The cells of LINE of the buffer in the rows of the capture (no gutter, no wrap). */
const cellsOfLine = (ed: Editor, n: number): Cell[] => {
  const s = ed.getState();
  const state = { ...s, activeMinorModes: (s.activeMinorModes ?? []).filter((m) => !["visual-line", "auto-fill", "line-numbers", "relative-line-numbers"].includes(m)), config: { ...s.config, ...NO_NUMBERS } };
  const row = captureFrame(state, 24, 10).find((r) => plainText(r).trimEnd() === LINES[n]);
  if (!row) throw new Error(`no row of the capture shows line ${n}`);
  return cells(row).slice(0, LINES[n]!.length);
};
/** The facts of an editor that a key changed or did not change: the text, the mode, what waits for a key. */
const facts = (ed: Editor): Record<string, unknown> => ({
  text: bufferText(ed),
  mode: ed.getState().mode,
  operator: raw(ed, "(vim-operator-pending-p)") === true,
  recording: raw(ed, "(macro-record-active)") === true,
  count: raw(ed, "(vim-count-active-p)") === true,
  commandLine: ed.getState().commandLine,
  minibuffer: raw(ed, "(minibuffer-active)"),
});
const NOTHING_PENDING = { mode: "normal", operator: false, recording: false, count: false, commandLine: "", minibuffer: false } as const;
/** The six lines of the buffer as the rows of the capture show them, a line of marks each. */
const allMarks = (ed: Editor): string[] => [0, 1, 2, 3, 4, 5].map((n) => marksOf(cellsOfLine(ed, n)));

describe("SPEC-431 S-3: the keys after `/` in an editor reach the search", () => {
  test("S-3 `/` starts a search and the mode stays normal; the letters d, e, f, u, n narrow the matches; the buffer is not changed", async () => {
    const ed = await open();
    expect({ active: active(ed), matches: matches(ed) }).toEqual({ active: false, matches: [] }); // before: no search
    await press(ed, "/");
    expect({ status: status(ed), active: active(ed), mode: ed.getState().mode, matches: matches(ed), cursor: at(ed) }).toEqual({ status: "I-search: ", active: true, mode: "normal", matches: [], cursor: "0:0" });
    const steps: [string, Range[], string][] = [["d", D, "I-search: d"], ["de", DE, "I-search: de"], ["def", DEF, "I-search: def"], ["defu", [range(0, 1, 5), range(2, 3, 7), range(3, 1, 5)], "I-search: defu"], ["defun", DEFUN, "I-search: defun"]];
    for (const [key, held, said] of steps) {
      await press(ed, key.at(-1)!);
      expect({ pattern: key, status: status(ed), matches: matches(ed), cursor: at(ed) }).toEqual({ pattern: key, status: said, matches: held, cursor: "0:1" });
    }
    expect({ ...facts(ed), text: bufferText(ed) === FILE }).toEqual({ ...NOTHING_PENDING, text: true }); // the buffer, the mode, what waits for a key: as before
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 0, 1)); // the face of #422 on every cell of every line, and on no other
  });
});

describe("SPEC-431 S-4: no binding of the normal mode runs while a search is in progress", () => {
  for (const [key, said] of [["x", "I-search: x"], ["i", "Failing I-search: i"], ["q", "Failing I-search: q"], [":", "Failing I-search: :"], ["0", "Failing I-search: 0"], ["5", "Failing I-search: 5"]] as const) {
    test(`S-4 the key ${JSON.stringify(key)} is a binding of the normal mode: after \`/\` it is text of the pattern and its binding does not run`, async () => {
      const ed = await open();
      await press(ed, "/", key);
      expect({ key, status: status(ed), active: active(ed), cursor: at(ed) }).toEqual({ key, status: said, active: true, cursor: key === "x" ? "4:0" : "0:0" }); // `x` is a word of line 5: the cursor is on it
      expect({ key, facts: facts(ed) }).toEqual({ key, facts: { ...NOTHING_PENDING, text: FILE } }); // x deleted nothing, i entered no mode, q records nothing, : opened no line, the digit is no count
    });
  }

  test("S-4 the leader and `;` (M-x): after `/` the space and the semicolon are text of the pattern and M-x does not open", async () => {
    const ed = await open();
    await press(ed, "/", " ", ";");
    expect({ status: status(ed), facts: facts(ed) }).toEqual({ status: "Failing I-search:  ;", facts: { ...NOTHING_PENDING, text: FILE } });
    expect(active(ed)).toBe(true);
  });

  test("S-4 a binding of the buffer's own keymap is not asked: the key is text of the pattern", async () => {
    const ed = await open();
    executeTlisp(ed, '(progn (buffer-set-keymap "a.tlisp" (keymap-init "local-431")) (keymap-set-key (buffer-keymap "a.tlisp") "x" "(editor-set-status \\"X-LOCAL\\")"))');
    await press(ed, "x");
    expect(status(ed)).toBe("X-LOCAL"); // the witness: the binding of the buffer runs in the normal mode
    executeTlisp(ed, '(editor-set-status "")');
    await press(ed, "/", "x");
    expect({ status: status(ed), text: bufferText(ed) === FILE }).toEqual({ status: "I-search: x", text: true }); // not X-LOCAL
  });

  test("S-4 a binding of the major mode is not asked: the key is text of the pattern", async () => {
    const ed = await open();
    executeTlisp(ed, '(progn (major-mode-set "c") (key-bind "x" "(editor-set-status \\"X-MODE\\")" "normal" "c"))');
    await press(ed, "x");
    expect(status(ed)).toBe("X-MODE"); // the witness: the binding of the mode runs in the normal mode
    executeTlisp(ed, '(editor-set-status "")');
    await press(ed, "/", "x");
    expect({ status: status(ed), text: bufferText(ed) === FILE }).toEqual({ status: "I-search: x", text: true }); // not X-MODE
  });

  test("S-4 a key that is not ASCII (a letter with an accent, a character of CJK, an emoji) and the space are text of the pattern", async () => {
    const ed = await open();
    await press(ed, "/", "é", "中", "😀");
    expect({ status: status(ed), active: active(ed), matches: matches(ed) }).toEqual({ status: "Failing I-search: é中😀", active: true, matches: [] });
    const spaced = await open();
    await press(spaced, "/", " ", "d");
    expect({ status: status(spaced), cursor: at(spaced), matches: matches(spaced) }).toEqual({ status: "I-search:  d", cursor: "2:2", matches: [range(2, 2, 4)] }); // ` d` is in `;; defun`: the cursor on that match
  });
});

describe("SPEC-431 S-5: the backspace, and a key the search does not know", () => {
  test("S-5 the backspace takes the last letter back and the matches are those of the shorter pattern; the last one puts the cursor back at the start and holds no match", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f");
    expect(matches(ed)).toEqual(DEF);
    await press(ed, BACKSPACE);
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: de", matches: DE, cursor: "0:1", active: true });
    await press(ed, BACKSPACE, BACKSPACE);
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: ", matches: [], cursor: "0:0", active: true });
    await press(ed, BACKSPACE); // nothing to take back
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: ", matches: [], cursor: "0:0", active: true });
  });

  test("S-5 a key the search does not know (Tab, an arrow, C-n) changes nothing and the search goes on", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e");
    for (const [name, key] of [["Tab", "\t"], ["Up", "Up"], ["Down", "Down"], ["Left", "Left"], ["Right", "Right"], ["C-n", "\x0e"], ["C-p", "\x10"], ["Home", "Home"]] as const) {
      await press(ed, key);
      expect({ name, status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ name, status: "I-search: de", matches: DE, cursor: "0:1", active: true });
    }
    expect({ ...facts(ed), text: bufferText(ed) === FILE }).toEqual({ ...NOTHING_PENDING, text: true });
  });
});

describe("SPEC-431 S-6: Enter ends the search and leaves the colour on the matches", () => {
  test("S-6 Enter: the search ends, the cursor stays, the matches stay with their backgrounds, the status line says Found, and n after it is search-next", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", ENTER);
    expect({ active: active(ed), cursor: at(ed), matches: matches(ed), status: status(ed), mode: ed.getState().mode, pattern: raw(ed, "(search-pattern-get)") })
      .toEqual({ active: false, cursor: "0:1", matches: DEFUN, status: "Found: defun", mode: "normal", pattern: "defun" });
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 0, 1)); // the same cells as while the search was in progress
    await press(ed, "n"); // a key of the normal mode again
    expect({ cursor: at(ed), status: status(ed), active: active(ed) }).toEqual({ cursor: "2:3", status: "Found: defun", active: false });
  });

  test("S-6 Enter on a pattern that finds nothing: the search ends, no match is held, and the status line does not say Found", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", "z");
    expect({ status: status(ed), matches: matches(ed) }).toEqual({ status: "Failing I-search: defunz", matches: [] });
    await press(ed, ENTER);
    expect({ active: active(ed), matches: matches(ed), status: status(ed), cursor: at(ed) }).toEqual({ active: false, matches: [], status: "Pattern 'defunz' not found", cursor: "0:1" });
    expect(status(ed).startsWith("Found")).toBe(false);
  });

  test("S-6 Enter after a program took the matches off while the search ran (search-clear-highlights): the pattern is in the buffer, so the status line says Found", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n");
    expect(matches(ed).length).toBe(3); // the witness: the search holds its matches
    executeTlisp(ed, "(search-clear-highlights)");
    expect({ matches: matches(ed), active: active(ed) }).toEqual({ matches: [], active: true }); // the search goes on; the editor holds no match
    await press(ed, ENTER);
    expect({ active: active(ed), matches: matches(ed), status: status(ed), cursor: at(ed) }).toEqual({ active: false, matches: [], status: "Found: defun", cursor: "0:1" });
  });

  test("S-6 Enter on an empty pattern: the search ends, no match is held, the status line says Search ended", async () => {
    const ed = await open();
    await press(ed, "/", ENTER);
    expect({ active: active(ed), matches: matches(ed), status: status(ed), cursor: at(ed) }).toEqual({ active: false, matches: [], status: "Search ended", cursor: "0:0" });
  });
});

describe("SPEC-431 S-7: Escape and C-g cancel the search", () => {
  for (const [name, key] of [["Escape", ESCAPE], ["C-g", C_G]] as const) {
    test(`S-7 ${name}: the cursor is back at the start, no match, Quit; x after it deletes a character`, async () => {
      const ed = await open(4, 0);
      await press(ed, "/", "d", "e", "f");
      expect({ cursor: at(ed), matches: matches(ed).length }).toEqual({ cursor: "0:1", matches: 3 }); // the witness: the search moved the cursor and holds matches
      await press(ed, key);
      expect({ name, active: active(ed), cursor: at(ed), matches: matches(ed), status: status(ed) }).toEqual({ name, active: false, cursor: "4:0", matches: [], status: "Quit" });
      expect(allMarks(ed)).toEqual(linesShown(0, [], 4, 0)); // no cell has a background; the block is back on line 5
      await press(ed, "x");
      expect({ line5: line(ed, 4), cursor: at(ed) }).toEqual({ line5: "", cursor: "4:0" }); // x is the delete of the normal mode again
    });
  }
});

describe("SPEC-431 S-8: `?` searches backward, and M-x starts a search the keys reach", () => {
  test("S-8 `?` and the letters: the cursor is on the match before the start, the status line says I-search backward; Enter ends it; n and N go the other way", async () => {
    const ed = await open(4, 0);
    await press(ed, "?");
    expect({ status: status(ed), active: active(ed) }).toEqual({ status: "I-search backward: ", active: true });
    await press(ed, "d");
    expect({ status: status(ed), cursor: at(ed), matches: matches(ed) }).toEqual({ status: "I-search backward: d", cursor: "3:1", matches: D });
    await press(ed, "e", "f", "u", "n", ENTER);
    expect({ status: status(ed), cursor: at(ed), matches: matches(ed), active: active(ed) }).toEqual({ status: "Found: defun", cursor: "3:1", matches: DEFUN, active: false });
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 3, 1));
    await press(ed, "n");
    expect(at(ed)).toBe("2:3"); // backward: the match before
    await press(ed, "N");
    expect(at(ed)).toBe("3:1"); // forward: the match after
  });

  test("S-8 M-x, isearch, Enter starts a backward search, and the letters typed after reach it", async () => {
    const ed = await open();
    await press(ed, " ", ";", "i", "s", "e", "a", "r", "c", "h", ENTER);
    expect({ mode: ed.getState().mode, status: status(ed), active: active(ed) }).toEqual({ mode: "normal", status: "I-search backward: ", active: true });
    await press(ed, "d", "e", "f", "u", "n");
    expect({ status: status(ed), cursor: at(ed), matches: matches(ed) }).toEqual({ status: "I-search backward: defun", cursor: "3:1", matches: DEFUN });
  });
});

describe("SPEC-431 S-9: a program and the other modes", () => {
  test("S-9 a search started by a program takes the keys; a search ended by a program gives them back", async () => {
    const ed = await open();
    executeTlisp(ed, '(search-incremental-start "forward")');
    await press(ed, "d", "e");
    expect({ status: status(ed), matches: matches(ed) }).toEqual({ status: "I-search: de", matches: DE });
    executeTlisp(ed, "(search-incremental-finish)");
    expect({ active: active(ed), matches: matches(ed) }).toEqual({ active: false, matches: DE }); // one finish: the matches stay
    await press(ed, "x");
    expect(line(ed, 0)).toBe("(efun one ()"); // the d of defun, under the cursor: x is the delete of the normal mode again
  });

  test("S-9 in the insert mode (set by a program) a letter goes into the buffer; back in the normal mode the search takes the keys again", async () => {
    const ed = await open();
    await press(ed, "/");
    executeTlisp(ed, '(editor-set-mode "insert")');
    await press(ed, "a");
    expect({ mode: ed.getState().mode, line1: line(ed, 0), status: status(ed), active: active(ed) }).toEqual({ mode: "insert", line1: "a(defun one ()", status: "I-search: ", active: true });
    await press(ed, ESCAPE);
    expect(ed.getState().mode).toBe("normal");
    await press(ed, "d");
    expect({ mode: ed.getState().mode, status: status(ed), cursor: at(ed), line1: line(ed, 0) }).toEqual({ mode: "normal", status: "I-search: d", cursor: "0:2", line1: "a(defun one ()" });
  });
});

describe("SPEC-431 S-10: a macro keeps the keys of the search", () => {
  test("S-10 `/`, d, e, f, Enter recorded: the replay starts and ends the same search", async () => {
    const ed = await open();
    await press(ed, "q", "a", "/", "d", "e", "f", ENTER, "q");
    expect({ cursor: at(ed), matches: matches(ed), active: active(ed), recording: raw(ed, "(macro-record-active)") }).toEqual({ cursor: "0:1", matches: DEF, active: false, recording: false }); // the witness: the search ran while it was recorded
    executeTlisp(ed, "(cursor-move 5 0)");
    executeTlisp(ed, "(search-clear-highlights)");
    expect(matches(ed)).toEqual([]);
    await press(ed, "@", "a");
    expect({ cursor: at(ed), matches: matches(ed), active: active(ed), status: status(ed) }).toEqual({ cursor: "0:1", matches: DEF, active: false, status: "Found: def" });
  });
});

describe("SPEC-431 S-11: n, N, * and # hold the matches of their pattern", () => {
  test("S-11 after Enter, n and N: the cursor is on a match and the matches are held; after :nohl none is held, and n and N hold them again", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", ENTER, "n");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "2:3", matches: DEFUN });
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 2, 3)); // the second background follows the cursor
    await press(ed, ":", "n", "o", "h", "l", ENTER);
    expect({ matches: matches(ed), pattern: raw(ed, "(search-pattern-get)"), mode: ed.getState().mode }).toEqual({ matches: [], pattern: "defun", mode: "normal" });
    expect(allMarks(ed)).toEqual(linesShown(0, [], 2, 3)); // no cell has a background
    await press(ed, "n");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "3:1", matches: DEFUN }); // n, from a state that holds no match: the match after the one the cursor is on
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 3, 1));
    executeTlisp(ed, "(search-clear-highlights)"); // :nohl again: N too starts from a state that holds no match
    expect(matches(ed)).toEqual([]);
    await press(ed, "N");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "2:3", matches: DEFUN }); // N: the match before
    expect(allMarks(ed)).toEqual(linesShown(0, DEFUN, 2, 3));
  });

  test("S-11 `*` and `#`: the cursor is on a match of the word and the matches of the word are held", async () => {
    const star = await open(0, 3);
    await press(star, "*");
    expect({ cursor: at(star), matches: matches(star), pattern: raw(star, "(search-pattern-get)") }).toEqual({ cursor: "2:3", matches: DEFUN, pattern: "defun" });
    expect(allMarks(star)).toEqual(linesShown(0, DEFUN, 2, 3));
    const hash = await open(0, 3);
    await press(hash, "#");
    expect({ cursor: at(hash), matches: matches(hash) }).toEqual({ cursor: "0:1", matches: DEFUN }); // the start of the word the cursor is in: the nearest occurrence before it
    expect(allMarks(hash)).toEqual(linesShown(0, DEFUN, 0, 1));
  });

  test("S-11 search-forward and search-backward hold nothing: they are the motions", async () => {
    const ed = await open(5, 0);
    executeTlisp(ed, '(search-forward "defun")');
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "0:1", matches: [] });
    executeTlisp(ed, '(search-backward "defun")');
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "3:1", matches: [] });
  });
});

describe("SPEC-431 S-12: the primitive that says whether a search is in progress, and its page", () => {
  const NAME = "search-incremental-active-p";
  const DESCRIPTION = "Answer t while an incremental search is in progress, from search-incremental-start until search-incremental-finish or search-incremental-cancel, and nil before and after. Takes no argument.";

  test("S-12 search-incremental-active-p answers nil, then t between the start and the finish, then nil; and between the start and the cancel", async () => {
    const ed = await open();
    expect(raw(ed, `(${NAME})`)).toBe(false);
    executeTlisp(ed, '(search-incremental-start "forward")');
    expect(raw(ed, `(${NAME})`)).toBe(true);
    executeTlisp(ed, '(search-incremental-update "d")');
    expect(raw(ed, `(${NAME})`)).toBe(true);
    executeTlisp(ed, "(search-incremental-finish)");
    expect(raw(ed, `(${NAME})`)).toBe(false);
    executeTlisp(ed, '(search-incremental-start "backward")');
    expect(raw(ed, `(${NAME})`)).toBe(true);
    executeTlisp(ed, "(search-incremental-cancel)");
    expect(raw(ed, `(${NAME})`)).toBe(false);
  });

  test("S-12 search-incremental-active-p takes no argument", async () => {
    const ed = await open();
    expect(String(raw(ed, `(${NAME} 1)`))).toBe("ERROR ConstraintViolation: search-incremental-active-p requires 0 arguments");
  });

  test("S-12 the page of the name shows the description of the table, the list has the name with that line and not as a command: the entry, in the category search", async () => {
    const ed = await open();
    expect(raw(ed, `(hashmap-get (describe-function-data "${NAME}") "docstring")`)).toBe(DESCRIPTION); // the page
    const entries = `(filter (lambda (e) (string= (hashmap-get e "name") "${NAME}")) (callable-command-details))`;
    expect(raw(ed, `(length ${entries})`)).toBe(1); // the list of the callables has the name
    expect(raw(ed, `(hashmap-get (car ${entries}) "documentation")`)).toBe(DESCRIPTION); // and its line is the first line of the page
    expect(raw(ed, `(hashmap-get (car ${entries}) "interactive")`)).toBe(false); // a predicate: not a command
    expect(raw(ed, `(length (filter (lambda (e) (string= (hashmap-get e "name") "${NAME}")) (callable-command-details t)))`)).toBe(0); // so not in the list of M-x
    const entry = getDocumentation(NAME);
    const categories = (JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/help-429/callables-of-main.json"), "utf8")) as { categories: string[] }).categories;
    expect(entry === null).toBe(false);
    expect({ name: entry!.name, category: entry!.category, signature: entry!.signature, description: entry!.description, examples: entry!.examples, type: entry!.type, related: entry!.related })
      .toEqual({ name: NAME, category: "search", signature: `(${NAME})`, description: DESCRIPTION, examples: [`(${NAME})`], type: "function", related: ["search-incremental-start", "search-incremental-finish", "search-incremental-cancel"] });
    expect(categories).toContain("search");
  });
});

// ── the real path ───────────────────────────────────────────────────────────────────────────────────
describe("SPEC-431 S-1 and S-2: the real path — the terminal client in a pseudo-terminal of 80 by 24, the keys written to its terminal", () => {
  const COLS = 80;
  const ROWS = 24;
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let vault: string;
  let previousCwd: string;
  let tui: ReturnType<typeof startTuiInPty> | undefined;

  /** The cells of the row of the screen that shows TEXT, from its first cell to its last. */
  const cellsOfText = (frame: ScreenFrame, text: string): Cell[] => {
    const row = frame.cells.find((r) => r.some((_, i) => r.slice(i, i + text.length).map((x) => x.text).join("") === text));
    if (!row) throw new Error(`no row of the screen shows ${JSON.stringify(text)}`);
    const start = row.findIndex((_, i) => row.slice(i, i + text.length).map((x) => x.text).join("") === text);
    return row.slice(start, start + text.length);
  };
  /** The four lines of a match, a line a mark-string; `M` a match, `U` the match the cursor is on, `C` the block cursor. */
  const screen = (frame: ScreenFrame): string[] => [0, 1, 2, 3].map((n) => marksOf(cellsOfText(frame, LINES[n]!)));
  /** What the four lines are to show, built (the builder of the editor rows). */
  const topShown = (held: Range[], cursorLine: number, cursorColumn: number): string[] => linesShown(0, held, cursorLine, cursorColumn).slice(0, 4);

  /** The environment of the process as these tests found it: the two variables a test changes are put back
   *  after each one, and `afterAll` fails the file when they are not. */
  const envBefore = { HOME: process.env.HOME, autosave: process.env.TMAX_WORKSPACE_AUTOSAVE_MS } as const;
  afterAll(() => {
    expect({ HOME: process.env.HOME, autosave: process.env.TMAX_WORKSPACE_AUTOSAVE_MS }).toEqual({ HOME: envBefore.HOME, autosave: envBefore.autosave });
  });

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i431-home-"));
    vault = mkdtempSync(join(tmpdir(), "i431-vault-"));
    previousCwd = process.cwd();
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    process.chdir(vault);
    server = new TmaxServer(testSocketPath("search-431-real"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    tui = undefined;
  });

  afterEach(async () => {
    try {
      await tui?.stop();
      tui = undefined;
      if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
      process.chdir(previousCwd);
    } finally {
      // the environment of the process is put back before the private home goes, whatever the steps above answered
      restoreClientEnv(envBefore.HOME, envBefore.autosave);
      rmSync(isoHome, { recursive: true, force: true });
      rmSync(vault, { recursive: true, force: true });
    }
  });

  /** The file on the daemon, the client started, the buffer on the screen. */
  const clientOnFile = async (): Promise<{ tui: ReturnType<typeof startTuiInPty>; evalIn: (code: string) => Promise<string>; matchesHeld: () => Range[] | undefined; cursor: () => string; line: (n: number) => string }> => {
    const observer = new RemoteEditor(sockPath);
    await observer.start();
    const evalIn = async (code: string): Promise<string> => {
      const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
      return String(await inner.sendRequest("eval", { code }));
    };
    const editor = (server as unknown as { editor: Editor }).editor;
    await evalIn(`(progn (buffer-create "a.tlisp") (switch-to-buffer "a.tlisp") (buffer-insert-at-position 0 0 ${JSON.stringify(FILE)}) (cursor-move 0 0) nil)`);
    tui = startTuiInPty(sockPath, isoHome, COLS, ROWS);
    await tui.waitForFrame((f) => f.text.includes("defun comment"), "the buffer on the screen", tui.mark());
    await tui.takeKeys(); // no key of the test is written before the client takes one
    return {
      tui,
      evalIn,
      matchesHeld: () => editor.getState().searchMatches,
      cursor: () => { const c = editor.getState().cursorPosition; return `${c.line}:${c.column}`; },
      line: (n: number) => line(editor, n),
    };
  };

  test("S-1 THE REPRODUCTION OF THE ISSUE: `/`, the letters defun and Enter typed on a real client reach the search; Enter leaves the colour; n and N go to a match with it; :nohl takes it off", async () => {
    const c = await clientOnFile();
    let mark = c.tui.mark();
    c.tui.write("/");
    let frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: ") && screen(f).every((l, i) => l === topShown([], 0, 0)[i]), "the search started by /", mark);
    expect({ matches: c.matchesHeld(), screen: screen(frame) }).toEqual({ matches: [], screen: topShown([], 0, 0) });

    // a letter at a time, as the pattern is typed; no binding is made by hand
    const steps: [string, Range[], string][] = [["d", D, "I-search: d"], ["e", DE, "I-search: de"], ["f", DEF, "I-search: def"], ["u", DEFU, "I-search: defu"], ["n", DEFUN, "I-search: defun"]];
    for (const [key, held, said] of steps) {
      const want = topShown(held, 0, 1);
      mark = c.tui.mark();
      c.tui.write(key);
      frame = await c.tui.waitForFrame((f) => f.text.includes(said) && screen(f).every((l, i) => l === want[i]), `the matches after the letter ${key} on the screen`, mark);
      expect(screen(frame)).toEqual(want);
    }
    expect({ matches: c.matchesHeld(), cursor: c.cursor() }).toEqual({ matches: DEFUN, cursor: "0:1" });
    expect(c.line(0)).toBe(LINES[0]!); // the buffer is not changed: `d` opened no operator, `n` ran no command

    // Enter: the cursor stays and the three matches keep their background
    mark = c.tui.mark();
    c.tui.write("\r");
    frame = await c.tui.waitForFrame((f) => f.text.includes("Found: defun"), "the end of the search on the screen", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: screen(frame) }).toEqual({ matches: DEFUN, cursor: "0:1", screen: topShown(DEFUN, 0, 1) });

    // n: the cursor on the second match, the second background there only; N: back on the first
    mark = c.tui.mark();
    c.tui.write("n");
    const afterN = topShown(DEFUN, 2, 3);
    frame = await c.tui.waitForFrame((f) => screen(f).every((l, i) => l === afterN[i]), "the cursor on the second match after n", mark);
    expect({ cursor: c.cursor(), matches: c.matchesHeld(), screen: screen(frame) }).toEqual({ cursor: "2:3", matches: DEFUN, screen: afterN });
    mark = c.tui.mark();
    c.tui.write("N");
    const backOnFirst = topShown(DEFUN, 0, 1);
    frame = await c.tui.waitForFrame((f) => screen(f).every((l, i) => l === backOnFirst[i]), "the cursor back on the first match after N", mark);
    expect(c.cursor()).toBe("0:1");

    // :nohl: no cell has a background
    mark = c.tui.mark();
    for (const key of [":", "n", "o", "h", "l", "\r"]) { c.tui.write(key); await Bun.sleep(40); }
    const cleared = topShown([], 0, 1);
    frame = await c.tui.waitForFrame((f) => screen(f).every((l, i) => l === cleared[i]), "the colour taken off by :nohl", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: screen(frame) }).toEqual({ matches: [], cursor: "0:1", screen: cleared });
  }, 120_000);

  test("S-2 Backspace takes a letter back, Escape cancels the search and the keys are the normal mode's again; `?` searches backward", async () => {
    const c = await clientOnFile();
    let mark = c.tui.mark();
    for (const key of ["/", "d", "e", "f"]) { c.tui.write(key); await Bun.sleep(40); }
    const ofDef = topShown(DEF, 0, 1);
    let frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: def") && screen(f).every((l, i) => l === ofDef[i]), "the matches of def on the screen", mark);
    expect({ matches: c.matchesHeld(), screen: screen(frame) }).toEqual({ matches: DEF, screen: ofDef });

    mark = c.tui.mark();
    c.tui.write("\x7f");
    const ofDe = topShown(DE, 0, 1);
    frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: de") && screen(f).every((l, i) => l === ofDe[i]), "the matches of de after Backspace", mark);
    expect({ matches: c.matchesHeld(), screen: screen(frame) }).toEqual({ matches: DE, screen: ofDe });

    mark = c.tui.mark();
    c.tui.write("\x1b");
    const cancelled = topShown([], 0, 0);
    frame = await c.tui.waitForFrame((f) => f.text.includes("Quit") && screen(f).every((l, i) => l === cancelled[i]), "the search cancelled by Escape", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: screen(frame) }).toEqual({ matches: [], cursor: "0:0", screen: cancelled });

    mark = c.tui.mark();
    c.tui.write("x");
    frame = await c.tui.waitForFrame((f) => f.text.includes("defun one ()") && !f.text.includes("(defun one"), "the character deleted by x", mark);
    expect({ line1: c.line(0), cursor: c.cursor() }).toEqual({ line1: "defun one ()", cursor: "0:0" });

    mark = c.tui.mark();
    for (const key of ["?", "d", "e", "f", "u", "n"]) { c.tui.write(key); await Bun.sleep(40); }
    // the file has changed: line 1 lost its `(`, so its match begins at its first cell
    const FIRST = "defun one ()";
    const defunAfterX = [range(0, 0, 5), range(2, 3, 8), range(3, 1, 6)];
    const backward = [shown(FIRST, 0, defunAfterX, 3, 1), linesShown(0, defunAfterX, 3, 1)[1]!, ...topShown(defunAfterX, 3, 1).slice(2)];
    frame = await c.tui.waitForFrame((f) => f.text.includes("I-search backward: defun") && marksOf(cellsOfText(f, LINES[3]!)) === backward[3] && marksOf(cellsOfText(f, FIRST)) === backward[0], "the backward search on the screen", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: [FIRST, ...LINES.slice(1, 4)].map((t) => marksOf(cellsOfText(frame, t))) }).toEqual({ matches: defunAfterX, cursor: "3:1", screen: backward });

    mark = c.tui.mark();
    c.tui.write("\r");
    await c.tui.waitForFrame((f) => f.text.includes("Found: defun"), "the end of the backward search", mark);
    expect({ cursor: c.cursor(), matches: c.matchesHeld() }).toEqual({ cursor: "3:1", matches: defunAfterX });
  }, 120_000);
});
