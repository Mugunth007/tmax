/**
 * @file help-page-languages.test.ts
 * @description SPEC-423, piece 2, criterion F2-4: the Source section of the help page of TODAY
 * declares its lines T-Lisp, so they are coloured as a T-Lisp file is on main (#415: a string
 * across lines, a called function, a defined name). The oracle is the tokenizer itself: the
 * same lines in a file `x.tlisp`, drawn by the same renderer.
 */

import { describe, expect, test } from "bun:test";
import { Editor } from "../../src/editor/editor.ts";
import type { EditorState } from "../../src/core/contracts/editor.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { codesAt, plainText } from "../helpers/ansi-cells.ts";
import * as tui from "../../src/client/tui-client.ts";

const CONFIG_NO_NUMBERS = { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false };
/** A state on the buffer of the editor, without line numbers, wrap on or off, with FILE as the name of its file. */
const frame = (editor: Editor, wrap: boolean, file?: string): EditorState => {
  const s = editor.getState();
  return { ...s, config: { ...s.config, ...CONFIG_NO_NUMBERS }, activeMinorModes: wrap ? ["visual-line"] : [], currentFilename: file };
};
function clientWrites(state: EditorState, width: number, height: number): string[] {
  const render = (tui as unknown as { renderFrame?: (state: EditorState) => void }).renderFrame;
  if (!render) throw new Error("the terminal client does not export its render as renderFrame");
  const written: string[] = [];
  const out = process.stdout as unknown as { write: (chunk: string) => boolean; columns?: number; rows?: number };
  const original = out.write;
  const { columns, rows } = out;
  out.write = (chunk: string) => { written.push(chunk); return true; };
  out.columns = width;
  out.rows = height;
  try {
    render(state);
  } finally {
    out.write = original;
    out.columns = columns;
    out.rows = rows;
  }
  return written;
}
const rowOf = (write: string): string => write.slice(write.indexOf("H") + 1);
/** The rows of the buffer area, by each renderer: the capture, and the writes of the terminal client (each row of the screen is one write). */
const RENDERERS: [string, (state: EditorState, width: number, height: number) => string[]][] = [
  ["the capture", (state, width, height) => captureFrame(state, width, height)],
  // the terminal client writes the buffer rows first, each as `ESC[row;colH` and the row; the status line and the rest follow
  ["the terminal client", (state, width, height) => clientWrites(state, width, height).filter((w) => /^\x1b\[\d+;\d+H/.test(w)).map(rowOf).slice(0, height - 1)],
];

const line = (editor: Editor, n: number): string => String(executeTlisp(editor, `(buffer-line ${n})`).value);
const count = (editor: Editor): number => Number(executeTlisp(editor, "(buffer-line-count)").value);
/** `(buffer-languages)` as `[[first, last, "language"], …]`. */
const languagesOf = (editor: Editor): (number | string)[][] =>
  ((executeTlisp(editor, "(buffer-languages)") as unknown as { value: { value: { value: number | string }[] }[] }).value).map((l) => l.value.map((x) => x.value));
const openHelp = async (kind: string, name: string): Promise<Editor> => {
  const editor = await createStartedEditor("");
  executeTlisp(editor, `(editor/commands/describe/${kind} "${name}")`);
  return editor;
};
const STRING = "\x1b[38;2;152;195;121m";
const FUNCTION = "\x1b[38;2;97;175;239m";
const KEYWORD = "\x1b[38;2;198;120;221m";

describe("SPEC-423 F2-4: the Source section of the help page declares its lines T-Lisp", () => {
  test("F2-4 the page of a definition of T-Lisp declares its source lines: from the first line after the path to the last before the next section", async () => {
    const editor = await openHelp("describe-function", "help-follow");
    const [[first, last, language]] = [languagesOf(editor)[0] as [number, number, string]];
    expect(language).toBe("tlisp");
    expect(line(editor, first - 3)).toBe("— Source —");
    expect(line(editor, first - 2)).toMatch(/describe\.tlisp:\d+$/);
    expect(line(editor, first - 1)).toBe(""); // a blank between the path and the source
    expect(line(editor, last)).toMatch(/^    \(if /);
    expect(line(editor, last + 1)).toBe("");
    expect(line(editor, last + 2)).toBe("— Key bindings —");
    expect(last - first + 1).toBe(6); // the excerpt of the source is up to six lines
  });

  for (const [renderer, rows] of RENDERERS) {
    for (const wrap of [false, true]) {
      const [width, height] = wrap ? [30, 40] as const : [100, 30] as const;
      test(`F2-4 ${renderer}, wrap ${wrap ? "on" : "off"}: the six source lines are coloured as a T-Lisp file colours the same lines, cell for cell`, async () => {
        const editor = await openHelp("describe-function", "help-follow");
        executeTlisp(editor, "(cursor-move 0 0)");
        const [first, last] = languagesOf(editor)[0] as [number, number];
        const source = Array.from({ length: last - first + 1 }, (_, i) => line(editor, first + i));
        // the oracle: the same six lines as a file of T-Lisp, through the same renderer; a seventh
        // line holds the cursor of the file (the cursor of the page is on its title)
        const file = await createStartedEditor(`${source.join("\n")}\nplain`);
        executeTlisp(file, "(cursor-move 6 0)");
        const pageRows = rows(frame(editor, wrap), width, height);
        const fileRows = rows(frame(file, wrap, "x.tlisp"), width, height);
        /** The text of a row: its filler rows (`~`) read as empty. */
        const text = (r: string): string => plainText(r).trimEnd().replace(/^~+$/, "");
        /** The rows of the source on a screen: from its first row to the row before what follows (the next section on the page, the line `plain` in the file); a row of spaces at the end is not a row of the source. */
        const sourceRows = (screen: string[], firstRow: number, ends: (t: string) => boolean): string[] => {
          const out: string[] = [];
          for (const row of screen.slice(firstRow)) {
            if (ends(text(row))) break;
            out.push(row);
          }
          while (out.length > 0 && text(out[out.length - 1]!) === "") out.pop();
          return out;
        };
        const firstRow = pageRows.findIndex((r) => text(r) === source[0]!.slice(0, width - 1).trimEnd());
        expect(firstRow).toBeGreaterThan(0);            // under the title, the signature, the docstring and the Source title
        expect(text(pageRows[firstRow - 1]!)).toBe(""); // the blank between the path and the source
        const onPage = sourceRows(pageRows, firstRow, (t) => t.startsWith("— Key bindings"));
        const inFile = sourceRows(fileRows, 0, (t) => t === "plain"); // the seventh line of the file holds its cursor
        expect(onPage.length).toBeGreaterThanOrEqual(6); // six lines, more under wrap
        expect(onPage.length).toBe(inFile.length);
        // the rows of the source: the same text and the same codes, cell for cell
        for (let r = 0; r < onPage.length; r++) {
          expect({ r, text: text(onPage[r]!) }).toEqual({ r, text: text(inFile[r]!) });
          const len = text(inFile[r]!).length;
          for (let c = 0; c < len; c++) expect({ r, c, codes: codesAt(onPage[r]!, c) }).toEqual({ r, c, codes: codesAt(inFile[r]!, c) });
        }
      });
    }
    test(`F2-4 ${renderer}: on the source lines some cells have the colours of T-Lisp (a string across two lines, a called function, a defined name); on the first cell of four lines around, neither a string nor a keyword`, async () => {
      const editor = await openHelp("describe-function", "help-follow");
      executeTlisp(editor, "(cursor-move 0 0)");
      const [first] = languagesOf(editor)[0] as [number];
      const page = rows(frame(editor, false), 100, 30);
      // line 12 of the page: (defun help-follow ()  — `help-follow` is the defined name; `defun` the keyword
      expect(line(editor, first)).toBe("(defun help-follow ()");
      expect(codesAt(page[first]!, 1)).toContain(KEYWORD);
      expect(codesAt(page[first]!, 7)).toContain(FUNCTION);
      // lines 13 and 14: the docstring opens on one and closes on the other
      expect(codesAt(page[first + 1]!, 4)).toContain(STRING);
      expect(codesAt(page[first + 2]!, 10)).toContain(STRING);
      // line 16: symbol-at-point is called
      expect(codesAt(page[first + 4]!, 21)).toContain(FUNCTION);
      expect(line(editor, first + 4)).toContain("symbol-at-point");
      // the lines around the source: the title Source (bold by its face), the path (blue and underlined), the blank, the next section
      // (the path is blue by its face, and `function` is blue too: only a string or a keyword tells a token here)
      for (const n of [first - 3, first - 2, first - 1, lastOf(editor) + 1]) expect({ n, codes: codesAt(page[n]!, 0).filter((c) => c === STRING || c === KEYWORD) }).toEqual({ n, codes: [] });
    });
  }

  test("F2-4 a fresh page without a source declares none; then a page with a source declares its range; then a page without a source declares none again", async () => {
    const editor = await openHelp("describe-function", "key-bind"); // a function of TypeScript: no Source section
    expect(line(editor, 0)).toBe("Function: key-bind");
    expect(languagesOf(editor)).toEqual([]);
    expect(count(editor)).toBeGreaterThan(10);
    executeTlisp(editor, '(editor/commands/describe/describe-function "help-follow")');
    expect(languagesOf(editor)).toEqual([[12, 17, "tlisp"]]);
    executeTlisp(editor, '(editor/commands/describe/describe-function "cursor-move")'); // a page whose source is at other lines
    const [first, last] = languagesOf(editor)[0] as [number, number];
    expect(line(editor, first)).toMatch(/^\(defun cursor-move/);
    expect(last - first + 1).toBe(6);
    executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")');
    expect(line(editor, 0)).toBe("Function: key-bind");
    expect(languagesOf(editor)).toEqual([]); // a page without a source, after two with one
  });

  test("F2-4 a page shown again from the history (l and r) declares its source lines too", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-function "help-follow")');
    executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")');
    expect(languagesOf(editor)).toEqual([]);
    executeTlisp(editor, "(cursor-move 0 0)");
    await editor.handleKey("l");
    expect(line(editor, 0)).toBe("Function: help-follow");
    expect(languagesOf(editor)).toEqual([[12, 17, "tlisp"]]);
    await editor.handleKey("r");
    expect(line(editor, 0)).toBe("Function: key-bind");
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-4 a page whose source runs to the last line, then a page without a source: the second declares nothing", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: y" "sig\\n\\n— Source —\\n/a/b.tlisp:3\\n\\n(a)\\n(b)")'); // no blank line at the end
    expect(count(editor)).toBe(9);
    expect(languagesOf(editor)).toEqual([[7, 8, "tlisp"]]);
    executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")');
    expect(languagesOf(editor)).toEqual([]);
    expect(count(editor)).toBeGreaterThan(20);
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: z" "sig\\n\\n— Source —\\n/a/b.tlisp:3\\n\\n\\n— Keys —\\nx")'); // a Source section with no line of source
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-4 the source ends at the last line that is not blank before the next title, whatever the number of blank lines between", async () => {
    const editor = await createStartedEditor("");
    // no blank line between the source and the next title
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: a" "sig\\n\\n— Source —\\n/a.tlisp:3\\n\\n(x)\\n(y)\\n— Keys —\\nk")');
    expect(line(editor, 6)).toBe("");
    expect(line(editor, 7)).toBe("(x)");
    expect(line(editor, 8)).toBe("(y)");
    expect(line(editor, 9)).toBe("— Keys —");
    expect(languagesOf(editor)).toEqual([[7, 8, "tlisp"]]);
    // two blank lines between the source and the next title
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: b" "sig\\n\\n— Source —\\n/a.tlisp:3\\n\\n(x)\\n\\n\\n— Keys —\\nk")');
    expect(line(editor, 7)).toBe("(x)");
    expect(line(editor, 8)).toBe("");
    expect(line(editor, 9)).toBe("");
    expect(line(editor, 10)).toBe("— Keys —");
    expect(languagesOf(editor)).toEqual([[7, 7, "tlisp"]]);
    // three lines of source and no blank before the title
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: c" "sig\\n\\n— Source —\\n/a.tlisp:3\\n\\n(x)\\n\\n(y)\\n(z)\\n— Keys —\\nk")');
    expect(line(editor, 8)).toBe(""); // a blank INSIDE the source is part of it
    expect(languagesOf(editor)).toEqual([[7, 10, "tlisp"]]);
    // then a page without a source
    executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")');
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-4 a page with no Source section declares none (a function of TypeScript: no location is looked up for it)", async () => {
    const editor = await openHelp("describe-function", "search-forward");
    expect(line(editor, 0)).toBe("Function: search-forward");
    expect(Array.from({ length: count(editor) }, (_, n) => line(editor, n)).includes("— Source —")).toBe(false);
    expect(languagesOf(editor)).toEqual([]);
  });

  test("F2-4 the page of a variable that has a Source section declares the lines of its source T-Lisp", async () => {
    const editor = await openHelp("describe-variable", "vim-replace-char-count");
    expect(line(editor, 0)).toBe("Variable: vim-replace-char-count");
    const lines = Array.from({ length: count(editor) }, (_, n) => line(editor, n));
    const title = lines.indexOf("— Source —"); // the line of the path, then a blank, then the excerpt
    const next = lines.findIndex((l, n) => n > title + 2 && n > 0 && l.startsWith("— ") && l.endsWith("—"));
    let last = -1; // the last line that is not blank before the next title of a section
    lines.forEach((l, n) => { if (n > title + 2 && n < next && l.trim() !== "") last = n; });
    expect({ title, path: lines[title + 1]!.endsWith("vim-replace.tlisp:12"), first: lines[title + 3], last, lastLine: lines[last] }).toEqual({ title: 6, path: true, first: "(defvar vim-replace-char-count 1)", last: 13, lastLine: "  (not (null vim-pending-replace-char)))" });
    expect(languagesOf(editor)).toEqual([[title + 3, last, "tlisp"]]);
  });

  test("F2-4 a source of one line is a declared range of one line; a source that ends the page runs to its last line that is not blank", async () => {
    // pages written by hand through describe-to-help, as the test of the titles of piece 1 does
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: x" "sig\\n\\n— Source —\\n/a/b.tlisp:3\\n\\n(defun one () \\"doc\\")\\n\\n— Key bindings —\\nx")');
    expect(line(editor, 7)).toBe('(defun one () "doc")');
    expect(languagesOf(editor)).toEqual([[7, 7, "tlisp"]]);
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: y" "sig\\n\\n— Source —\\n/a/b.tlisp:3\\n\\n(a)\\n(b)\\n\\n")');
    expect(line(editor, 6)).toBe(""); // the blank between the path and the source
    expect(line(editor, 7)).toBe("(a)");
    expect(line(editor, 8)).toBe("(b)");
    expect(line(editor, count(editor) - 1)).toBe(""); // the page ends with a blank line
    expect(languagesOf(editor)).toEqual([[7, 8, "tlisp"]]);
  });

  test("F2-4 a page for a program declares no language", async () => {
    const editor = await createStartedEditor("plain text");
    executeTlisp(editor, '(describe-function-data "help-follow")');
    expect(editor.getState().bufferLanguages).toEqual([]); // the buffer of the test never declared one
    expect((executeTlisp(editor, "(buffer-languages)") as unknown as { value: unknown[] }).value).toEqual([]);
  });
});

const lastOf = (editor: Editor): number => {
  const [, last] = languagesOf(editor)[0] as [number, number];
  return last;
};
