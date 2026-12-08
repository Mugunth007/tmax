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

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { startTuiInPty, type ScreenFrame } from "../helpers/tui-client-pty.ts";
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

/** The background of a match of the search on the terminal (`#3e4451`), of the match the cursor is on
 *  (`#4b5263`), and of the block cursor (black on white). */
const MATCH_BG = "\x1b[48;2;62;68;81m";
const CURRENT_BG = "\x1b[48;2;75;82;99m";
const CURSOR_BG = "\x1b[48;5;231m";
/** A line of the screen, a cell a mark: C the block cursor, U the match the cursor is on, M a match, . nothing. */
const marksOf = (line: Cell[]): string => line.map((c) => (has(c, CURSOR_BG) ? "C" : has(c, CURRENT_BG) ? "U" : has(c, MATCH_BG) ? "M" : ".")).join("");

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
  operator: raw(ed, "(vim-operator-pending-p)"),
  recording: raw(ed, "(macro-record-active)"),
  count: raw(ed, "(vim-count-active-p)"),
  commandLine: ed.getState().commandLine,
  minibuffer: raw(ed, "(minibuffer-active)"),
});
const NOTHING_PENDING = { mode: "normal", operator: false, recording: false, count: false, commandLine: "", minibuffer: false } as const;
const noMatch = (ed: Editor): boolean => [0, 1, 2, 3, 4, 5].every((n) => !/M|U/.test(marksOf(cellsOfLine(ed, n))));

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
    expect({ l1: marksOf(cellsOfLine(ed, 0)), l2: marksOf(cellsOfLine(ed, 1)), l3: marksOf(cellsOfLine(ed, 2)), l4: marksOf(cellsOfLine(ed, 3)), l5: marksOf(cellsOfLine(ed, 4)), l6: marksOf(cellsOfLine(ed, 5)) })
      .toEqual({ l1: ".CUUUU.......", l2: ".".repeat(14), l3: "...MMMMM........", l4: ".MMMMM........", l5: ".", l6: "." }); // the face of #422, at each cell
  });
});

describe("SPEC-431 S-4: no binding of the normal mode runs while a search is in progress", () => {
  for (const [key, said] of [["x", "Failing I-search: x"], ["i", "Failing I-search: i"], ["q", "Failing I-search: q"], [":", "Failing I-search: :"], ["0", "Failing I-search: 0"], ["5", "Failing I-search: 5"]] as const) {
    test(`S-4 the key ${JSON.stringify(key)} is a binding of the normal mode: after \`/\` it is text of the pattern and its binding does not run`, async () => {
      const ed = await open();
      await press(ed, "/", key);
      expect({ key, status: status(ed), active: active(ed), cursor: at(ed) }).toEqual({ key, status: said, active: true, cursor: "0:0" });
      expect({ key, facts: facts(ed) }).toEqual({ key, facts: { ...NOTHING_PENDING, text: FILE } }); // x deleted nothing, i entered no mode, q records nothing, : opened no line, the digit is no count
    });
  }

  test("S-4 the leader and `;` (M-x): after `/` the space and the semicolon are text of the pattern and M-x does not open", async () => {
    const ed = await open();
    await press(ed, "/", " ", ";");
    expect({ status: status(ed), facts: facts(ed) }).toEqual({ status: "I-search:  ;", facts: { ...NOTHING_PENDING, text: FILE } });
    expect(active(ed)).toBe(true);
  });

  test("S-4 a binding of the buffer's own keymap is not asked: the key is text of the pattern", async () => {
    const ed = await open();
    executeTlisp(ed, '(progn (buffer-set-keymap "a.tlisp" (keymap-init "local-431")) (keymap-set-key (buffer-keymap "a.tlisp") "x" "(editor-set-status \\"X-LOCAL\\")"))');
    await press(ed, "x");
    expect(status(ed)).toBe("X-LOCAL"); // the witness: the binding of the buffer runs in the normal mode
    executeTlisp(ed, '(editor-set-status "")');
    await press(ed, "/", "x");
    expect({ status: status(ed), text: bufferText(ed) === FILE }).toEqual({ status: "Failing I-search: x", text: true });
  });

  test("S-4 a binding of the major mode is not asked: the key is text of the pattern", async () => {
    const ed = await open();
    executeTlisp(ed, '(progn (major-mode-set "c") (key-bind "x" "(editor-set-status \\"X-MODE\\")" "normal" "c"))');
    await press(ed, "x");
    expect(status(ed)).toBe("X-MODE"); // the witness: the binding of the mode runs in the normal mode
    executeTlisp(ed, '(editor-set-status "")');
    await press(ed, "/", "x");
    expect({ status: status(ed), text: bufferText(ed) === FILE }).toEqual({ status: "Failing I-search: x", text: true });
  });

  test("S-4 a key that is not ASCII (a letter with an accent, a character of CJK, an emoji) and the space are text of the pattern", async () => {
    const ed = await open();
    await press(ed, "/", "é", "中", "😀");
    expect({ status: status(ed), active: active(ed), matches: matches(ed) }).toEqual({ status: "I-search: é中😀", active: true, matches: [] });
    const spaced = await open();
    await press(spaced, "/", " ", "d");
    expect({ status: status(spaced), cursor: at(spaced) }).toEqual({ status: "I-search:  d", cursor: "0:0" }); // ` d`: no match, the cursor does not move
  });
});

describe("SPEC-431 S-5: the backspace, and a key the search does not know", () => {
  test("S-5 the backspace takes the last letter back and the matches are those of the shorter pattern; the last one puts the cursor back at the start and holds no match", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f");
    expect(matches(ed)).toEqual(DEF);
    await press(ed, "Backspace");
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: de", matches: DE, cursor: "0:1", active: true });
    await press(ed, "Backspace", "Backspace");
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: ", matches: [], cursor: "0:0", active: true });
    await press(ed, "Backspace"); // nothing to take back
    expect({ status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ status: "I-search: ", matches: [], cursor: "0:0", active: true });
  });

  test("S-5 a key the search does not know (Tab, an arrow, C-n) changes nothing and the search goes on", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e");
    for (const key of ["Tab", "Up", "Down", "Left", "Right", "C-n", "C-p", "Home"]) {
      await press(ed, key);
      expect({ key, status: status(ed), matches: matches(ed), cursor: at(ed), active: active(ed) }).toEqual({ key, status: "I-search: de", matches: DE, cursor: "0:1", active: true });
    }
    expect({ ...facts(ed), text: bufferText(ed) === FILE }).toEqual({ ...NOTHING_PENDING, text: true });
  });
});

describe("SPEC-431 S-6: Enter ends the search and leaves the colour on the matches", () => {
  test("S-6 Enter: the search ends, the cursor stays, the matches stay with their backgrounds, the status line says Found, and n after it is search-next", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", "Enter");
    expect({ active: active(ed), cursor: at(ed), matches: matches(ed), status: status(ed), mode: ed.getState().mode, pattern: raw(ed, "(search-pattern-get)") })
      .toEqual({ active: false, cursor: "0:1", matches: DEFUN, status: "Found: defun", mode: "normal", pattern: "defun" });
    expect({ l1: marksOf(cellsOfLine(ed, 0)), l2: marksOf(cellsOfLine(ed, 1)), l3: marksOf(cellsOfLine(ed, 2)), l4: marksOf(cellsOfLine(ed, 3)) })
      .toEqual({ l1: ".CUUUU.......", l2: ".".repeat(14), l3: "...MMMMM........", l4: ".MMMMM........" });
    await press(ed, "n"); // a key of the normal mode again
    expect({ cursor: at(ed), status: status(ed), active: active(ed) }).toEqual({ cursor: "2:3", status: "Found: defun", active: false });
  });

  test("S-6 Enter on a pattern that finds nothing: the search ends, no match is held, and the status line does not say Found", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", "z");
    expect({ status: status(ed), matches: matches(ed) }).toEqual({ status: "Failing I-search: defunz", matches: [] });
    await press(ed, "Enter");
    expect({ active: active(ed), matches: matches(ed), status: status(ed), cursor: at(ed) }).toEqual({ active: false, matches: [], status: "Pattern not found: defunz", cursor: "0:1" });
    expect(status(ed).startsWith("Found")).toBe(false);
  });

  test("S-6 Enter on an empty pattern: the search ends, no match is held, the status line says Search ended", async () => {
    const ed = await open();
    await press(ed, "/", "Enter");
    expect({ active: active(ed), matches: matches(ed), status: status(ed), cursor: at(ed) }).toEqual({ active: false, matches: [], status: "Search ended", cursor: "0:0" });
  });
});

describe("SPEC-431 S-7: Escape and C-g cancel the search", () => {
  for (const key of ["Escape", "C-g"]) {
    test(`S-7 ${key}: the cursor is back at the start, no match, Quit; x after it deletes a character`, async () => {
      const ed = await open(4, 0);
      await press(ed, "/", "d", "e", "f");
      expect({ cursor: at(ed), matches: matches(ed).length }).toEqual({ cursor: "0:1", matches: 3 }); // the witness: the search moved the cursor and holds matches
      await press(ed, key);
      expect({ key, active: active(ed), cursor: at(ed), matches: matches(ed), status: status(ed) }).toEqual({ key, active: false, cursor: "4:0", matches: [], status: "Quit" });
      expect(noMatch(ed)).toBe(true);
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
    await press(ed, "e", "f", "u", "n", "Enter");
    expect({ status: status(ed), cursor: at(ed), matches: matches(ed), active: active(ed) }).toEqual({ status: "Found: defun", cursor: "3:1", matches: DEFUN, active: false });
    expect(marksOf(cellsOfLine(ed, 3))).toBe(".CUUUU........");
    await press(ed, "n");
    expect(at(ed)).toBe("2:3"); // backward: the match before
    await press(ed, "N");
    expect(at(ed)).toBe("3:1"); // forward: the match after
  });

  test("S-8 M-x, isearch, Enter starts a backward search, and the letters typed after reach it", async () => {
    const ed = await open();
    await press(ed, " ", ";", "i", "s", "e", "a", "r", "c", "h", "Enter");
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
    expect(line(ed, 0)).toBe("defun one ()"); // x is the delete of the normal mode again
  });

  test("S-9 in the insert mode (set by a program) a letter goes into the buffer; back in the normal mode the search takes the keys again", async () => {
    const ed = await open();
    await press(ed, "/");
    executeTlisp(ed, '(editor-set-mode "insert")');
    await press(ed, "a");
    expect({ mode: ed.getState().mode, line1: line(ed, 0), status: status(ed), active: active(ed) }).toEqual({ mode: "insert", line1: "a(defun one ()", status: "I-search: ", active: true });
    await press(ed, "Escape");
    expect(ed.getState().mode).toBe("normal");
    await press(ed, "d");
    expect({ mode: ed.getState().mode, status: status(ed), cursor: at(ed), line1: line(ed, 0) }).toEqual({ mode: "normal", status: "I-search: d", cursor: "1:2", line1: "a(defun one ()" });
  });
});

describe("SPEC-431 S-10: a macro keeps the keys of the search", () => {
  test("S-10 `/`, d, e, f, Enter recorded: the replay starts and ends the same search", async () => {
    const ed = await open();
    await press(ed, "q", "a", "/", "d", "e", "f", "Enter", "q");
    expect({ cursor: at(ed), matches: matches(ed), active: active(ed), recording: raw(ed, "(macro-record-active)") }).toEqual({ cursor: "0:1", matches: DEF, active: false, recording: false }); // the witness: the search ran while it was recorded
    executeTlisp(ed, "(cursor-move 5 0)");
    executeTlisp(ed, "(search-clear-highlights)");
    expect(matches(ed)).toEqual([]);
    await press(ed, "@", "a");
    expect({ cursor: at(ed), matches: matches(ed), active: active(ed), status: status(ed) }).toEqual({ cursor: "0:1", matches: DEF, active: false, status: "Found: def" });
  });
});

describe("SPEC-431 S-11: n, N, * and # hold the matches of their pattern", () => {
  test("S-11 after Enter, n and N: the cursor is on a match and the matches are held; after :nohl none is held, and n holds them again", async () => {
    const ed = await open();
    await press(ed, "/", "d", "e", "f", "u", "n", "Enter", "n");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "2:3", matches: DEFUN });
    expect({ l1: marksOf(cellsOfLine(ed, 0)), l3: marksOf(cellsOfLine(ed, 2)) }).toEqual({ l1: ".MMMMM.......", l3: "...CUUUU........" }); // the second background follows the cursor
    await press(ed, "N");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "0:1", matches: DEFUN });
    await press(ed, ":", "n", "o", "h", "l", "Enter");
    expect({ matches: matches(ed), pattern: raw(ed, "(search-pattern-get)"), mode: ed.getState().mode }).toEqual({ matches: [], pattern: "defun", mode: "normal" });
    expect(noMatch(ed)).toBe(true);
    await press(ed, "n");
    expect({ cursor: at(ed), matches: matches(ed) }).toEqual({ cursor: "2:3", matches: DEFUN });
    expect(marksOf(cellsOfLine(ed, 2))).toBe("...CUUUU........");
  });

  test("S-11 `*` and `#`: the cursor is on a match of the word and the matches of the word are held", async () => {
    const star = await open(0, 3);
    await press(star, "*");
    expect({ cursor: at(star), matches: matches(star), pattern: raw(star, "(search-pattern-get)") }).toEqual({ cursor: "2:3", matches: DEFUN, pattern: "defun" });
    expect(marksOf(cellsOfLine(star, 2))).toBe("...CUUUU........");
    const hash = await open(0, 3);
    await press(hash, "#");
    expect({ cursor: at(hash), matches: matches(hash) }).toEqual({ cursor: "3:1", matches: DEFUN });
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

  test("S-12 the page of the name shows the description of the table: the entry, in the category search", () => {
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
  const noBackground = (frame: ScreenFrame): boolean => screen(frame).every((l) => !/M|U/.test(l));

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
    await tui?.stop();
    tui = undefined;
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    process.chdir(previousCwd);
    rmSync(isoHome, { recursive: true, force: true });
    rmSync(vault, { recursive: true, force: true });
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
    let frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: ") && noBackground(f), "the search started by /", mark);
    expect({ matches: c.matchesHeld(), screen: screen(frame) }).toEqual({ matches: [], screen: [".C...........", ".".repeat(14), "...".padEnd(16, "."), ".".repeat(14)] });

    // a letter at a time, as the pattern is typed; no binding is made by hand
    const steps: [string, string[], string][] = [
      ["d", [".C...........", "..........M...", "...M............", ".M............"], "I-search: d"],
      ["e", [".CU..........", ".".repeat(14), "...MM...........", ".MM..........."], "I-search: de"],
      ["f", [".CUU.........", ".".repeat(14), "...MMM..........", ".MMM.........."], "I-search: def"],
      ["u", [".CUUU........", ".".repeat(14), "...MMMM.........", ".MMMM........."], "I-search: defu"],
      ["n", [".CUUUU.......", ".".repeat(14), "...MMMMM........", ".MMMMM........"], "I-search: defun"],
    ];
    for (const [key, lines, said] of steps) {
      mark = c.tui.mark();
      c.tui.write(key);
      frame = await c.tui.waitForFrame((f) => f.text.includes(said) && screen(f).every((l, i) => l === lines[i]), `the matches after the letter ${key} on the screen`, mark);
      expect(screen(frame)).toEqual(lines);
    }
    expect({ matches: c.matchesHeld(), cursor: c.cursor() }).toEqual({ matches: DEFUN, cursor: "0:1" });
    expect(c.line(0)).toBe(LINES[0]); // the buffer is not changed: `d` opened no operator, `n` ran no command

    // Enter: the cursor stays and the three matches keep their background
    mark = c.tui.mark();
    c.tui.write("\r");
    frame = await c.tui.waitForFrame((f) => f.text.includes("Found: defun"), "the end of the search on the screen", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: screen(frame).slice(0, 4).filter((_, i) => i !== 1) })
      .toEqual({ matches: DEFUN, cursor: "0:1", screen: [".CUUUU.......", "...MMMMM........", ".MMMMM........"] });

    // n: the cursor on the second match, the second background there only; N: back on the first
    mark = c.tui.mark();
    c.tui.write("n");
    frame = await c.tui.waitForFrame((f) => marksOf(cellsOfText(f, LINES[2]!)) === "...CUUUU........", "the cursor on the second match after n", mark);
    expect({ cursor: c.cursor(), matches: c.matchesHeld(), screen: [marksOf(cellsOfText(frame, LINES[0]!)), marksOf(cellsOfText(frame, LINES[2]!)), marksOf(cellsOfText(frame, LINES[3]!))] })
      .toEqual({ cursor: "2:3", matches: DEFUN, screen: [".MMMMM.......", "...CUUUU........", ".MMMMM........"] });
    mark = c.tui.mark();
    c.tui.write("N");
    frame = await c.tui.waitForFrame((f) => marksOf(cellsOfText(f, LINES[0]!)) === ".CUUUU.......", "the cursor back on the first match after N", mark);
    expect(c.cursor()).toBe("0:1");

    // :nohl: no cell has a background
    mark = c.tui.mark();
    for (const key of [":", "n", "o", "h", "l", "\r"]) { c.tui.write(key); await Bun.sleep(40); }
    frame = await c.tui.waitForFrame((f) => noBackground(f) && marksOf(cellsOfText(f, LINES[0]!)) === ".C...........", "the colour taken off by :nohl", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), screen: screen(frame).slice(0, 4).filter((_, i) => i !== 1) }).toEqual({ matches: [], cursor: "0:1", screen: [".C...........", "...".padEnd(16, "."), ".".repeat(14)] });
  }, 120_000);

  test("S-2 Backspace takes a letter back, Escape cancels the search and the keys are the normal mode's again; `?` searches backward", async () => {
    const c = await clientOnFile();
    let mark = c.tui.mark();
    for (const key of ["/", "d", "e", "f"]) { c.tui.write(key); await Bun.sleep(40); }
    let frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: def") && marksOf(cellsOfText(f, LINES[2]!)) === "...MMM..........", "the matches of def on the screen", mark);
    expect(c.matchesHeld()).toEqual(DEF);

    mark = c.tui.mark();
    c.tui.write("\x7f");
    frame = await c.tui.waitForFrame((f) => f.text.includes("I-search: de") && marksOf(cellsOfText(f, LINES[2]!)) === "...MM...........", "the matches of de after Backspace", mark);
    expect({ matches: c.matchesHeld(), l1: marksOf(cellsOfText(frame, LINES[0]!)) }).toEqual({ matches: DE, l1: ".CU..........." });

    mark = c.tui.mark();
    c.tui.write("\x1b");
    frame = await c.tui.waitForFrame((f) => f.text.includes("Quit") && noBackground(f), "the search cancelled by Escape", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), l1: marksOf(cellsOfText(frame, LINES[0]!)) }).toEqual({ matches: [], cursor: "0:0", l1: ".C..........." });

    mark = c.tui.mark();
    c.tui.write("x");
    frame = await c.tui.waitForFrame((f) => f.text.includes("defun one ()") && !f.text.includes("(defun one"), "the character deleted by x", mark);
    expect({ line1: c.line(0), cursor: c.cursor() }).toEqual({ line1: "defun one ()", cursor: "0:0" });

    mark = c.tui.mark();
    for (const key of ["?", "d", "e", "f", "u", "n"]) { c.tui.write(key); await Bun.sleep(40); }
    frame = await c.tui.waitForFrame((f) => f.text.includes("I-search backward: defun") && marksOf(cellsOfText(f, LINES[3]!)) === ".CUUUU........", "the backward search on the screen", mark);
    expect({ matches: c.matchesHeld(), cursor: c.cursor(), l1: marksOf(cellsOfText(frame, "defun one ()")) }).toEqual({ matches: DEFUN, cursor: "3:1", l1: "MMMMM......." });

    mark = c.tui.mark();
    c.tui.write("\r");
    await c.tui.waitForFrame((f) => f.text.includes("Found: defun"), "the end of the backward search", mark);
    expect({ cursor: c.cursor(), matches: c.matchesHeld() }).toEqual({ cursor: "3:1", matches: DEFUN });
  }, 120_000);
});
