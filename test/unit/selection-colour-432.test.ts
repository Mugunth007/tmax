/**
 * @file selection-colour-432.test.ts
 * @description #432 / SPEC-432: the colour of the selected region is a dark blue (`#264F78`), in place of the
 * grey `#3e4451`. A match of a search has the colour of the selection (the rule of SPEC-422), and the match
 * the cursor is on is one step lighter (`#335D8A`).
 *
 * Two levels: the cells of the rows of the capture, of the row the terminal client writes and of the page, in
 * an editor (S-1 to S-4); THE REAL PATH (S-7): the terminal client in a pseudo-terminal of 80 by 24. The rows
 * of the issues before read the new codes (S-5, S-6): they are in their own files.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { cells, has, plainText, type Cell } from "../helpers/terminal-screen.ts";
import { restoreClientEnv, startTuiInPty } from "../helpers/tui-client-pty.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { RemoteEditor } from "../../src/editor/remote-editor.ts";
// A namespace import: the row the terminal client writes is read through the client's own `render`.
import * as tui from "../../src/client/tui-client.ts";

/** The code of the background of the selection — and of a match of a search: `#264F78`. */
const SELECTED = "\x1b[48;2;38;79;120m";
/** The code of the background of the match the cursor is on: `#335D8A`. */
const CURRENT = "\x1b[48;2;51;93;138m";
/** The background and the foreground of the block cursor: black on white. */
const CURSOR_BG = "\x1b[48;5;231m";
const CURSOR_FG = "\x1b[38;5;16m";
/** The codes the change replaces: the grey of the selection and of a match, and the grey of the current match. */
const OLD_SELECTED = "\x1b[48;2;62;68;81m";
const OLD_CURRENT = "\x1b[48;2;75;82;99m";

/** A T-Lisp file of six lines: a keyword on lines 1 and 4, a string on line 2, a comment on line 3. */
const LINES = ['(defun one ()', '  "two words")', ";; defun comment", "(defun two ())", "x", "z"];
const FILE = LINES.join("\n");
/** The line of the row of S-1 and S-2: the string, with `wo` twice (columns 4 and 5, and 7 and 8). */
const STRING = LINES[1]!;
const WIDTH = 40;
const HEIGHT = 8;

/** A line of marks, BUILT from its cells: the mark of each column that has one, in a line of LENGTH cells; a
 *  column not named is `.`. (No mark-string is counted by hand.) */
const row = (marks: Record<number, string>, length: number): string => [...Array(length).keys()].map((c) => marks[c] ?? ".").join("");
/** A line of the screen, a cell a mark: C the block cursor, U the match the cursor is on, M a match or a selected cell (they have one
 *  colour: the rule of SPEC-422), . nothing. */
const marksOf = (line: Cell[]): string => line.map((c) => (has(c, CURSOR_BG) ? "C" : has(c, CURRENT) ? "U" : has(c, SELECTED) ? "M" : ".")).join("");

// ── an editor of the fixture ────────────────────────────────────────────────────────────────────────
const fixtures: EditorFixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.dispose(); });
/** An editor on FILE, in normal mode, the cursor at LINE, COLUMN (zero-based). */
const open = async (line = 0, column = 0): Promise<Editor> => {
  const fixture = await createEditorFixture({ initialContent: FILE, bufferName: "a.tlisp" });
  fixtures.push(fixture);
  executeTlisp(fixture.editor, `(set-buffer-filename "a.tlisp")`);
  executeTlisp(fixture.editor, `(cursor-move ${line} ${column})`);
  return fixture.editor;
};
const press = async (ed: Editor, ...keys: string[]): Promise<void> => { for (const key of keys) await ed.handleKey(key); };
const NO_NUMBERS = { showLineNumbers: false, relativeLineNumbers: false };
/** The state of an editor as a frame carries it, without wrap and without a gutter. */
const stateOf = (ed: Editor): EditorState => {
  const s = ed.getState();
  const modes = (s.activeMinorModes ?? []).filter((m) => !["visual-line", "auto-fill", "line-numbers", "relative-line-numbers"].includes(m));
  return { ...s, activeMinorModes: modes, config: { ...s.config, ...NO_NUMBERS } };
};
/** The row of the capture that shows TEXT, as cells. */
const captureCells = (state: EditorState, text: string): Cell[] => {
  const row = captureFrame(state, WIDTH, HEIGHT).find((r) => plainText(r).trimEnd() === text);
  if (!row) throw new Error(`no row of the capture shows ${JSON.stringify(text)}`);
  return cells(row).slice(0, text.length);
};
/** The writes of the terminal client for one frame (the function of the client itself) on a terminal of WIDTH x HEIGHT. */
function clientWrites(state: EditorState): string[] {
  const render = (tui as unknown as { renderFrame?: (state: EditorState) => void }).renderFrame;
  if (!render) throw new Error("the terminal client does not export its render as renderFrame");
  const written: string[] = [];
  const out = process.stdout as unknown as { write: (chunk: string) => boolean; columns?: number; rows?: number };
  const original = out.write;
  const { columns, rows } = out;
  out.write = (chunk: string) => { written.push(chunk); return true; };
  out.columns = WIDTH;
  out.rows = HEIGHT;
  try {
    render(state);
  } finally {
    out.write = original;
    out.columns = columns;
    out.rows = rows;
  }
  return written;
}
/** The row the terminal client writes for TEXT, as cells (the codes before the text are the position). */
const clientCells = (state: EditorState, text: string): Cell[] => {
  const write = clientWrites(state).find((w) => plainText(w).includes(text));
  if (!write) throw new Error(`no row of the client shows ${JSON.stringify(text)}`);
  const row = write.slice(write.indexOf("H") + 1);
  return cells(row).slice(0, text.length);
};
/** The row of the page (the HTML of the capture) that shows TEXT, as its source. */
const pageRow = (state: EditorState, text: string): string => {
  // the text of the row is cut by its spans: the row is found by its text without them
  const row = ansiLinesToHtmlDocument(captureFrame(state, WIDTH, HEIGHT), undefined).split("\n").find((l) => l.replace(/<[^>]+>/g, "").includes(text));
  if (!row) throw new Error(`no row of the page shows ${JSON.stringify(text)}`);
  return row;
};
/** The page: every run of a style with the text it shows, in the order of the row: [style, text]. */
const spansOf = (row: string): [string, string][] => [...row.matchAll(/<span style="([^"]*)">([^<]*)<\/span>/g)].map((m) => [m[1]!, m[2]!]);
/** The relative luminance (WCAG 2.x) of a true-colour background code, as the terminal writes it: `48;2;r;g;b`. */
const luminance = (code: string): number => {
  const m = /^\x1b\[48;2;(\d+);(\d+);(\d+)m$/.exec(code);
  if (!m) throw new Error(`not a colour of a background: ${JSON.stringify(code)}`);
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** The editor of S-1 and S-2: a search for `wo` typed and ended (three matches: line 2 twice, line 4 once; the
 *  cursor was left on the first), then the cursor on the space after `two` and a selection of the character mode
 *  of two cells up to the `w` of `words`. The marks of line 2, a cell a mark: `....MMMCU.....` — the two first M the match `wo` of
 *  `two`, the third the selected space: one colour for the two. */
const ROW_OF_S1 = row({ 4: "M", 5: "M", 6: "M", 7: "C", 8: "U" }, STRING.length);
async function searched(): Promise<Editor> {
  const ed = await open();
  await press(ed, "/", "w", "o", "\r");
  expect(ed.getState().searchMatches?.length).toBe(3); // the witness: the search holds its matches after Enter
  executeTlisp(ed, "(cursor-move 1 6)");
  await press(ed, "v", "l");
  return ed;
}

describe("SPEC-432 S-1, S-2: the three colours on one row", () => {
  test("S-1 a match, the selection and the match the cursor is on: each its background, on its cells and no other, in the rows of the capture, in the row the terminal client writes and on the page", async () => {
    const ed = await searched();
    const state = stateOf(ed);
    expect({ mode: state.mode, cursor: state.cursorPosition, selection: state.visualSelection }).toEqual({ mode: "visual", cursor: { line: 1, column: 7 }, selection: { mode: "char", start: { line: 1, column: 6 }, end: { line: 1, column: 7 } } });
    const capture = captureCells(state, STRING);
    const client = clientCells(state, STRING);
    expect(marksOf(capture)).toBe(ROW_OF_S1);
    expect(marksOf(client)).toBe(ROW_OF_S1);
    // the codes: a match and the selection have ONE code; the match the cursor is on another
    for (const [name, line] of [["capture", capture], ["client", client]] as const) {
      expect({ name, match: line[4]!.codes.includes(SELECTED), otherMatchCell: line[5]!.codes.includes(SELECTED) }).toEqual({ name, match: true, otherMatchCell: true });
      expect({ name, selected: line[6]!.codes.includes(SELECTED), noCurrentThere: [4, 5, 6].some((c) => line[c]!.codes.includes(CURRENT)) }).toEqual({ name, selected: true, noCurrentThere: false });
      expect({ name, underTheBlock: line[7]!.codes.includes(CURRENT), blockLast: line[7]!.codes.slice(-2) }).toEqual({ name, underTheBlock: true, blockLast: [CURSOR_FG, CURSOR_BG] });
      expect({ name, current: line[8]!.codes.includes(CURRENT), hasSelected: line[8]!.codes.includes(SELECTED) }).toEqual({ name, current: true, hasSelected: false });
      expect({ name, outside: [0, 1, 2, 3, 9, 10, 11, 12, 13].flatMap((c) => line[c]!.codes).filter((code) => code === SELECTED || code === CURRENT || code === OLD_SELECTED || code === OLD_CURRENT) }).toEqual({ name, outside: [] });
    }
    // the page
    const row = pageRow(state, STRING);
    const spans = spansOf(row).filter(([, text]) => text !== ""); // the conversion writes empty spans before a cell of the cursor: not text
    expect(spans.some(([, text]) => text.includes("rds"))).toBe(true); // the witness: the row is that of the string
    // the match `wo` of `two` and the selected space have one background; the `o` of `words` the second; the `t` and the
    // end of the string, in neither, have none; the cursor cell is black on white
    expect({ selected: spans.filter(([style]) => style.endsWith(";background:rgb(38,79,120)")).map(([, text]) => text), current: spans.filter(([style]) => style.endsWith(";background:rgb(51,93,138)")).map(([, text]) => text) })
      .toEqual({ selected: ["wo", " "], current: ["o"] });
    expect(spans.filter(([style]) => !style.includes("background")).map(([, text]) => text).join("")).toBe('"trds")'); // no background: in no match and in no selection
    expect(spans.find(([, text]) => text === "w")?.[0]).toBe("color:rgb(0,0,0);background:rgb(255,255,255)");
    for (const old of ["rgb(62,68,81)", "rgb(75,82,99)"]) expect(row.includes(old)).toBe(false);
  });

  test("S-2 the colours are what the rule says, read from the codes: a match has the colour of the selection; the match the cursor is on is lighter and another colour; the selection is neither the page nor the block cursor", async () => {
    const ed = await searched();
    const line = clientCells(stateOf(ed), STRING);
    const backgroundOf = (cell: Cell, code: string): string => { expect(cell.codes.includes(code)).toBe(true); return code; };
    const match = backgroundOf(line[4]!, SELECTED);
    const selected = backgroundOf(line[6]!, SELECTED);
    const current = backgroundOf(line[8]!, CURRENT);
    expect(selected).toBe(match);
    expect({ match: match, current: current, same: match === current }).toEqual({ match: SELECTED, current: CURRENT, same: false });
    expect(luminance(current)).toBeGreaterThan(luminance(match)); // one step lighter
    // one step: each channel of the current is 13, 14 and 18 above those of a match, as #4b5263 was above #3e4451
    const channels = (code: string): number[] => code.slice(4, -1).split(";").slice(2).map(Number);
    expect(channels(current).map((v, i) => v - channels(match)[i]!)).toEqual([13, 14, 18]);
    expect(channels(match)).toEqual([38, 79, 120]); // #264F78
    // the selection is told from the page of a capture (#282c34) and from the block cursor (white)
    expect(match).not.toBe("\x1b[48;2;40;44;52m");
    expect(match).not.toBe(CURSOR_BG);
    expect(luminance(match)).toBeGreaterThan(luminance("\x1b[48;2;40;44;52m"));
  });
});

describe("SPEC-432 S-3, S-4: a token keeps its colour over the background of the selection; the block cursor on a selected cell", () => {
  for (const [token, line] of [["the keyword `defun`", 0], ["the string", 1], ["the comment", 2]] as const) {
    test(`S-3, S-4 ${token} on a selected line (V): every cell but the cursor's keeps its codes and takes the code of the selection, in the capture and in the row the terminal client writes; the block sits on the first cell`, async () => {
      const ed = await open(line, 0);
      const plain = await open(4, 0);
      await press(ed, "V");
      const state = stateOf(ed);
      expect(state.visualSelection?.mode).toBe("line");
      const plainCapture = captureCells(stateOf(plain), LINES[line]!);
      const plainClient = clientCells(stateOf(plain), LINES[line]!);
      expect(plainClient[5]!.codes.some((code) => code.startsWith("\x1b[38;"))).toBe(true); // the witness: the token has a colour of its own
      for (const [name, row, plainRow] of [["capture", captureCells(state, LINES[line]!), plainCapture], ["client", clientCells(state, LINES[line]!), plainClient]] as const) {
        for (const c of [...Array(LINES[line]!.length).keys()].filter((c) => c !== 0)) { // every cell of the line but the cursor's: in the token, and after it
          expect({ name, cell: c, codes: row[c]!.codes, plain: plainRow[c]!.codes }).toEqual({ name, cell: c, codes: [...new Set([...plainRow[c]!.codes, SELECTED])], plain: plainRow[c]!.codes });
        }
        expect({ name, blockLast: row[0]!.codes.slice(-2) }).toEqual({ name, blockLast: [CURSOR_FG, CURSOR_BG] });
        expect({ name, oldColours: row.some((cell) => cell.codes.includes(OLD_SELECTED) || cell.codes.includes(OLD_CURRENT)) }).toEqual({ name, oldColours: false });
      }
      // S-4, on the row the client writes (nothing is cut there): the background of the selection is under the two codes of the block
      expect(clientCells(state, LINES[line]!)[0]!.codes).toEqual([...new Set([...plainClient[0]!.codes, SELECTED]), CURSOR_FG, CURSOR_BG]);
    });
  }
});

// ── the real path ───────────────────────────────────────────────────────────────────────────────────
describe("SPEC-432 S-7: the real path — the terminal client in a pseudo-terminal of 80 by 24, the keys written to its terminal", () => {
  const COLS = 80;
  const ROWS = 24;
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let vault: string;
  let previousCwd: string;
  let tuiClient: ReturnType<typeof startTuiInPty> | undefined;

  /** The cells of the row of the screen that shows TEXT, from its first cell to its last. */
  const cellsOfText = (text: string): Cell[] => {
    const screen = tuiClient!.frame().cells;
    const row = screen.find((r) => r.some((_, i) => r.slice(i, i + text.length).map((x) => x.text).join("") === text));
    if (!row) throw new Error(`no row of the screen shows ${JSON.stringify(text)}`);
    const start = row.findIndex((_, i) => row.slice(i, i + text.length).map((x) => x.text).join("") === text);
    return row.slice(start, start + text.length);
  };
  /** A line of the file with a selection or a match, a cell a mark: S the selection (C the block on its first cell), M a match, U the current match. */
  const selectionMarks = (text: string): string => cellsOfText(text).map((c) => (has(c, CURSOR_BG) ? "C" : has(c, SELECTED) ? "S" : ".")).join("");
  /** The marks of line 2 after `/wo` from its first cell: the `wo` of `two` (columns 4 and 5) is the match the cursor
   *  is on — the block on its first cell, the second colour under it — and the `wo` of `words` (columns 7 and 8) a match. */
  const MATCH_MARKS = row({ 4: "C", 5: "U", 7: "M", 8: "M" }, STRING.length);
  /** Every cell of the screen that has one of the two new codes, or one of the two old ones. */
  const coloured = (): { selected: number; current: number; old: number } => {
    const all = tuiClient!.frame().cells.flat();
    return {
      selected: all.filter((c) => has(c, SELECTED)).length,
      current: all.filter((c) => has(c, CURRENT)).length,
      old: all.filter((c) => has(c, OLD_SELECTED) || has(c, OLD_CURRENT)).length,
    };
  };
  const envBefore = { HOME: process.env.HOME, autosave: process.env.TMAX_WORKSPACE_AUTOSAVE_MS } as const;
  afterAll(() => {
    expect({ HOME: process.env.HOME, autosave: process.env.TMAX_WORKSPACE_AUTOSAVE_MS }).toEqual({ HOME: envBefore.HOME, autosave: envBefore.autosave });
  });

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i432-home-"));
    vault = mkdtempSync(join(tmpdir(), "i432-vault-"));
    previousCwd = process.cwd();
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    process.chdir(vault);
    server = new TmaxServer(testSocketPath("selection-432-real"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    tuiClient = undefined;
  });

  afterEach(async () => {
    try {
      await tuiClient?.stop();
      tuiClient = undefined;
      if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
      process.chdir(previousCwd);
    } finally {
      // the environment of the process is put back before the private home goes, whatever the steps above answered
      restoreClientEnv(envBefore.HOME, envBefore.autosave);
      rmSync(isoHome, { recursive: true, force: true });
      rmSync(vault, { recursive: true, force: true });
    }
  });

  test("S-7 `V` gives the cells of the line the colour of the selection on the screen and no other cell; `/wo` gives the two matches the colour of a match and the one under the cursor the second", async () => {
    const observer = new RemoteEditor(sockPath);
    await observer.start();
    const evalIn = async (code: string): Promise<string> => {
      const inner = observer as unknown as { sendRequest: (m: string, p: Record<string, unknown>) => Promise<unknown> };
      return String(await inner.sendRequest("eval", { code }));
    };
    await evalIn(`(progn (buffer-create "a.tlisp") (switch-to-buffer "a.tlisp") (set-buffer-filename "a.tlisp") (buffer-insert-at-position 0 0 ${JSON.stringify(FILE)}) (cursor-move 0 0) nil)`);
    tuiClient = startTuiInPty(sockPath, isoHome, COLS, ROWS);
    await tuiClient.waitForFrame((f) => f.text.includes("defun comment"), "the buffer on the screen", tuiClient.mark());
    await tuiClient.takeKeys();
    expect(coloured()).toEqual({ selected: 0, current: 0, old: 0 }); // no selection, no search: nothing is coloured

    let mark = tuiClient.mark();
    tuiClient.write("j");
    await tuiClient.waitForFrame((f) => f.text.includes("L2 C1"), "the cursor on line 2", mark);
    mark = tuiClient.mark();
    tuiClient.write("V");
    await tuiClient.waitForFrame((f) => selectionMarks(STRING) === "C" + "S".repeat(STRING.length - 1), "line 2 selected on the screen", mark);
    expect({ marks: selectionMarks(STRING), colours: coloured(), mode: await evalIn("(editor-mode)") }).toEqual({ marks: "C" + "S".repeat(STRING.length - 1), colours: { selected: STRING.length, current: 0, old: 0 }, mode: "visual" });

    mark = tuiClient.mark();
    for (const key of ["\x1b", "/", "w", "o"]) { tuiClient.write(key); await Bun.sleep(80); }
    try {
      await tuiClient.waitForFrame((f) => f.text.includes("I-search: wo") && marksOf(cellsOfText(STRING)) === MATCH_MARKS, "the matches of wo on the screen", mark, 12_000);
    } catch (error) {
      console.log(`THE MARKS AT THE FAILURE: line 2 ${selectionMarks(STRING)} as match marks ${marksOf(cellsOfText(STRING))}; the selection on the daemon: ${await evalIn("(editor-mode)")}; the codes of the cells 4 to 8: ${JSON.stringify(cellsOfText(STRING).slice(4, 9).map((c) => c.codes))}; the screen:\n${tuiClient.frame().text.split("\n").map((r) => r.trimEnd()).filter((r) => r).join("\n")}`);
      throw error;
    }
    // three matches of two cells; the cursor block on the first cell of the first, the second background under it and on its other cell
    expect({ marks: marksOf(cellsOfText(STRING)), line4: marksOf(cellsOfText(LINES[3]!)), colours: coloured() })
      .toEqual({ marks: MATCH_MARKS, line4: row({ 8: "M", 9: "M" }, LINES[3]!.length), colours: { selected: 4, current: 2, old: 0 } }); // the `wo` of `two` on line 4: columns 8 and 9
  }, 120_000);
});
