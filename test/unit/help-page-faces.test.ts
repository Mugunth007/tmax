/**
 * @file help-page-faces.test.ts
 * @description SPEC-423, piece 1, criterion F1-10: the help page of today sets its faces when it
 * writes the page (the title of the page and the titles of the sections bold, the path of the Source
 * line blue and underlined, every name in brackets blue); a page for a program sets no face.
 *
 * SPEC-428 (the page of a special form, RFC-052, 6.5) adds one kind of span: the line of the manual has
 * the title of its section bold and its text plain (a title followed by two cells and more).
 */

import { describe, expect, test } from "bun:test";
import { Editor } from "../../src/editor/editor.ts";
import type { EditorState, FaceSpans, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

const HEADING = { bold: true };
const LINK = { fg: "#61afef" };
const PATH = { fg: "#61afef", underline: true };

const spansOf = (editor: Editor): FaceSpans => {
  const spans = (editor.getState() as { faceSpans?: FaceSpans }).faceSpans;
  if (!spans) throw new Error("the state of the editor has no faceSpans");
  return spans;
};
/** The style a cell of a line of the page is drawn with: the style of the span that holds it, or undefined. */
function styleAt(spans: FaceSpans, line: number, column: number): unknown {
  return spans[line]?.find((s) => s.start <= column && column < s.end)?.style;
}
const line = (editor: Editor, n: number): string => String(executeTlisp(editor, `(buffer-line ${n})`).value);
const count = (editor: Editor): number => Number(executeTlisp(editor, "(buffer-line-count)").value);
/** Every `[name]` of the page with its line and column, read from the text by the same pattern as help-scan-references. */
function bracketsOf(editor: Editor): { line: number; column: number; text: string }[] {
  const out: { line: number; column: number; text: string }[] = [];
  for (let n = 0; n < count(editor); n++) {
    // the brackets of the signature of a special form (the third line of its page) name an optional part, not a
    // reference (SPEC-428): they are no name in brackets here
    if (n === 2 && line(editor, 0).startsWith("Special form: ")) continue;
    for (const m of line(editor, n).matchAll(/\[[a-zA-Z][-a-zA-Z0-9]*\]/g)) out.push({ line: n, column: m.index!, text: m[0] });
  }
  return out;
}
const openHelp = async (name: string): Promise<Editor> => {
  const editor = await createStartedEditor("");
  executeTlisp(editor, `(editor/commands/describe/describe-function "${name}")`);
  return editor;
};

describe("SPEC-423 F1-10: the help page sets its faces", () => {
  test("F1-10 the title of the page and the titles of the sections are bold", async () => {
    const editor = await openHelp("help-follow");
    const spans = spansOf(editor);
    const title = line(editor, 0);
    expect(title).toBe("Function: help-follow");
    expect(styleAt(spans, 0, 0)).toEqual(HEADING);
    expect(styleAt(spans, 0, title.length - 1)).toEqual(HEADING);
    // a line that begins with "— " and ends with "—" is the title of a section
    const titles: number[] = [];
    for (let n = 1; n < count(editor); n++) if (/^— .*—$/.test(line(editor, n))) titles.push(n);
    expect(titles.length).toBeGreaterThanOrEqual(2); // Source, Key bindings, …
    for (const n of titles) {
      expect(styleAt(spans, n, 0)).toEqual(HEADING);
      expect(styleAt(spans, n, line(editor, n).length - 1)).toEqual(HEADING);
    }
  });

  test("F1-10 the path of the Source line is blue and underlined", async () => {
    const editor = await openHelp("help-follow");
    const spans = spansOf(editor);
    const source = Array.from({ length: count(editor) }, (_, n) => n).find((n) => line(editor, n) === "— Source —");
    expect(source).toBeDefined();
    const path = line(editor, source! + 1);
    expect(path).toMatch(/describe\.tlisp:\d+$/);
    expect(styleAt(spans, source! + 1, 0)).toEqual(PATH);
    expect(styleAt(spans, source! + 1, path.length - 1)).toEqual(PATH);
  });

  test("F1-10 every name in brackets has the colour of a link, brackets included, and no other cell of the page has it", async () => {
    const editor = await openHelp("key-bind");
    const spans = spansOf(editor);
    const names = bracketsOf(editor);
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const { line: n, column, text } of names) {
      for (let i = 0; i < text.length; i++) expect(styleAt(spans, n, column + i)).toEqual(LINK);
      expect(styleAt(spans, n, column - 1)).not.toEqual(LINK);
      if (column + text.length < line(editor, n).length) expect(styleAt(spans, n, column + text.length)).not.toEqual(LINK);
    }
    // the whole page: every cell whose span has the colour of a link is inside a name in brackets,
    // and every name is covered cell by cell (the cells of a span that holds the colour of a link)
    const covered = new Set<string>();
    for (let n = 0; n < count(editor); n++) {
      const text = line(editor, n);
      for (const span of spans[n] ?? []) {
        expect(text.length).toBeGreaterThanOrEqual(span.end); // a span is inside its line
        for (let i = span.start; i < span.end; i++) {
          const style = span.style;
          const isLink = style.fg === "#61afef" && style.underline !== true;
          const inName = names.some((x) => x.line === n && x.column <= i && i < x.column + x.text.length);
          expect({ cell: `${n}:${i}`, isLink, inName }).toEqual({ cell: `${n}:${i}`, isLink: inName, inName });
          if (isLink) covered.add(`${n}:${i}`);
        }
      }
    }
    expect(covered.size).toBe(names.reduce((sum, x) => sum + x.text.length, 0)); // every cell of every name
  });

  const PAGES: [string, (editor: Editor) => void][] = [
    ["a command of T-Lisp (help-follow)", () => { /* describe-function "help-follow" */ }],
    ["a function of TypeScript (key-bind)", (editor) => executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")')],
    ["a variable", (editor) => executeTlisp(editor, '(editor/commands/describe/describe-variable "help-buffer-name")')],
    ["a special form the manual has an entry for (defun)", (editor) => executeTlisp(editor, '(editor/commands/describe/describe-function "defun")')],
    ["a special form the manual has no entry for (when)", (editor) => executeTlisp(editor, '(editor/commands/describe/describe-function "when")')],
  ];
  for (const [page, show] of PAGES) {
  test(`F1-10 every span of the page of ${page} is a title, the title of a line that goes on, the path of the Source line or a name in brackets`, async () => {
    const editor = await openHelp("help-follow");
    show(editor);
    const spans = spansOf(editor);
    const titles = new Set([0]);
    const paths = new Set<number>();
    // a line that begins with a title of a section and goes on after two cells (SPEC-428): the width of its title
    const titlesOfLines = new Map<number, number>();
    for (let n = 1; n < count(editor); n++) {
      const text = line(editor, n);
      if (/^— .*—$/.test(text)) titles.add(n);
      const followed = /^— .*?—  /.exec(text);
      if (followed) titlesOfLines.set(n, followed[0].length - 2);
      if (/^— Source —$/.test(line(editor, n - 1))) paths.add(n);
    }
    expect(paths.size).toBeLessThanOrEqual(1);
    const kinds: Record<"title" | "path" | "link", number> = { title: 0, path: 0, link: 0 };
    for (let n = 0; n < count(editor); n++) {
      const text = line(editor, n);
      for (const span of spans[n] ?? []) {
        const piece = text.slice(span.start, span.end);
        if (titles.has(n) && span.start === 0 && span.end === text.length) { expect(span.style).toEqual(HEADING); kinds.title++; }
        else if (paths.has(n) && span.start === 0 && span.end === text.length) { expect(span.style).toEqual(PATH); kinds.path++; }
        else if (/^\[[a-zA-Z][-a-zA-Z0-9]*\]$/.test(piece)) { expect(span.style).toEqual(LINK); kinds.link++; }
        else if (titlesOfLines.has(n) && span.start === 0 && span.end === titlesOfLines.get(n)) { expect(span.style).toEqual(HEADING); kinds.title++; }
        else throw new Error(`a span of another kind at ${n}:${span.start}-${span.end}: ${JSON.stringify(piece)} ${JSON.stringify(span.style)}`);
      }
    }
    expect(kinds.path).toBe(paths.size);
    expect(kinds.title).toBe(titles.size + titlesOfLines.size); // the title of the page, of every section, and of every line that goes on
    expect(kinds.link).toBe(bracketsOf(editor).length); // every name in brackets, and no other span
  });
  }

  test("F1-10 the checked lines of the body (the docstring, the module, the source, the keys) have no span, and the cell after the name in brackets has no face", async () => {
    const editor = await openHelp("help-follow");
    const spans = spansOf(editor);
    // line 3 is the signature: only the name in brackets is blue; the rest has no face
    const signature = line(editor, 2);
    expect(signature.startsWith("[help-follow] ()")).toBe(true);
    expect(styleAt(spans, 2, 12)).toEqual(LINK);         // the closing bracket
    expect(styleAt(spans, 2, 13)).toBeUndefined();       // the blank after it
    // the docstring lines (4 and 5), the module line (7) and the source lines have no face
    expect(line(editor, 9)).toBe("— Source —");
    for (const n of [1, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16]) {
      expect(spans[n] ?? []).toEqual([]);
    }
  });

  test("F1-10 the page of a variable and the page of a special form set their faces too (SPEC-428: the page of the form is titled Special form)", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-variable "help-buffer-name")');
    expect(line(editor, 0)).toBe("Variable: help-buffer-name");
    expect(styleAt(spansOf(editor), 0, 0)).toEqual(HEADING);
    executeTlisp(editor, '(editor/commands/describe/describe-function "defun")');
    expect(line(editor, 0)).toBe("Special form: defun");
    expect(styleAt(spansOf(editor), 0, 10)).toEqual(HEADING);
  });

  test("F1-10 (SPEC-428) the line of the manual has its title bold and the rest of the line plain; the page of a form without an entry has one span, the title of the page", async () => {
    const editor = await openHelp("defun");
    const spans = spansOf(editor);
    expect(line(editor, 9)).toBe("— Manual —  T-Lisp manual, node “Special Forms”");
    expect(styleAt(spans, 9, 0)).toEqual(HEADING);       // the first dash of the title
    expect(styleAt(spans, 9, 9)).toEqual(HEADING);       // the last dash of the title
    expect(styleAt(spans, 9, 10)).toBeUndefined();       // the cell after the title
    expect(styleAt(spans, 9, 12)).toBeUndefined();       // the first cell of the text
    expect(styleAt(spans, 9, line(editor, 9).length - 1)).toBeUndefined();
    expect(spans[9]!.length).toBe(1);
    // the signature, the text and the example have no face
    for (const n of [2, 4, 5, 6, 7]) expect(spans[n] ?? []).toEqual([]);
    executeTlisp(editor, '(editor/commands/describe/describe-function "when")');
    const after = spansOf(editor);
    expect(line(editor, 0)).toBe("Special form: when");
    expect(line(editor, 4)).toBe("The T-Lisp manual has no entry for this form yet.");
    expect(styleAt(after, 4, 0)).toBeUndefined();
    expect(styleAt(after, 0, 0)).toEqual(HEADING);
    // one span on the whole page: the title
    expect(count(editor)).toBe(5);
    const everySpan = Object.entries(after).flatMap(([n, spans]) => spans.map((span) => ({ line: Number(n), ...span })));
    expect(everySpan).toEqual([{ line: 0, start: 0, end: line(editor, 0).length, face: "help-heading", style: HEADING }]);
  });

  test("F1-10 (SPEC-428) a line that begins with a title and goes on after two cells has its title bold; three lines that look like one have no face", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: x" "— Note —  the text of the note\\n— One — one cell only\\n—a line—  that begins with a dash and no space\\nlast —  line")');
    const spans = spansOf(editor);
    expect(line(editor, 2)).toBe("— Note —  the text of the note");
    expect(spans[2]).toEqual([{ start: 0, end: 8, face: "help-heading", style: HEADING }]);
    expect(line(editor, 3)).toBe("— One — one cell only");
    expect(line(editor, 4)).toBe("—a line—  that begins with a dash and no space");
    expect(line(editor, 5)).toBe("last —  line");
    for (const n of [3, 4, 5]) expect({ n, spans: spans[n] ?? [] }).toEqual({ n, spans: [] });
  });

  test("F1-10 a page written again has the faces of the new page only", async () => {
    const editor = await openHelp("key-bind");
    const before = Object.keys(spansOf(editor)).length;
    executeTlisp(editor, '(buffer-set-face 10 0 10 3 "help-count")'); // by hand, on the old page (its line of related names)
    expect((editor.getState() as { faceSpans?: FaceSpans }).faceSpans?.[10]).toEqual([{ start: 0, end: 3, style: { dim: true }, face: "help-count" }]);
    executeTlisp(editor, '(editor/commands/describe/describe-function "help-follow")');
    const spans = spansOf(editor);
    expect(Object.keys(spans).length).toBeLessThanOrEqual(before); // one line more had a span: the new page has no more lines with one
    expect(spans[10] ?? []).not.toContainEqual({ start: 0, end: 3, style: { dim: true }, face: "help-count" }); // the range set by hand went with the text of the old page
    for (let n = 0; n < count(editor); n++) {
      for (const s of spans[n] ?? []) {
        const text = line(editor, n);
        const piece = text.slice(s.start, s.end);
        expect(n === 0 || /^— .*—$/.test(text) || /^\[[-a-zA-Z0-9]+\]$/.test(piece) || /:\d+$/.test(text)).toBe(true);
      }
    }
  });

  test("F1-10 a page shown again from the history (l and r) has its faces", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-function "help-follow")');
    executeTlisp(editor, '(editor/commands/describe/describe-function "key-bind")');
    expect(line(editor, 0)).toBe("Function: key-bind");
    executeTlisp(editor, "(cursor-move 0 0)");
    await editor.handleKey("l");
    expect(line(editor, 0)).toBe("Function: help-follow");
    const spans = spansOf(editor);
    expect(styleAt(spans, 0, 0)).toEqual(HEADING);
    expect(styleAt(spans, 2, 0)).toEqual(LINK);            // [help-follow] on the line of the signature
    const source = Array.from({ length: count(editor) }, (_, n) => n).find((n) => line(editor, n) === "— Source —")!;
    expect(styleAt(spans, source + 1, 0)).toEqual(PATH);
    await editor.handleKey("r");
    expect(line(editor, 0)).toBe("Function: key-bind");
    expect(styleAt(spansOf(editor), 0, 0)).toEqual(HEADING);
  });

  test("F1-10 a line that ends with a dash but does not begin with one is no title; a line of 5 cells that begins and ends with one is", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-to-help "Function: x" "a line that ends with a dash —\n\n— Source —\n/a/b.tlisp:3\nplain\n— K —\nlast\n— \nafter")');
    const spans = spansOf(editor);
    expect(line(editor, 2)).toBe("a line that ends with a dash —");
    expect(spans[2] ?? []).toEqual([]);                     // ends with a dash, begins with no one: no title
    expect(line(editor, 4)).toBe("— Source —");
    expect(styleAt(spans, 4, 0)).toEqual(HEADING);
    expect(line(editor, 5)).toBe("/a/b.tlisp:3");
    expect(styleAt(spans, 5, 0)).toEqual(PATH);             // the line after the title Source
    expect(line(editor, 6)).toBe("plain");
    expect(spans[6] ?? []).toEqual([]);
    expect(line(editor, 7)).toBe("— K —");
    expect(line(editor, 7).length).toBe(5);
    expect(styleAt(spans, 7, 0)).toEqual(HEADING);          // a title of 5 cells
    expect(line(editor, 9)).toBe("— ");
    expect(spans[9] ?? []).toEqual([]);                           // "— " alone is no title
  });

  test("F1-10 a page for a program sets no face", async () => {
    const editor = await createStartedEditor("plain text");
    const data = executeTlisp(editor, '(describe-function-data "key-bind")');
    expect(data.type).toBe("hashmap");
    expect((editor.getState() as { faceSpans?: FaceSpans }).faceSpans).toBeUndefined();
    expect((executeTlisp(editor, "(buffer-faces)") as { value: unknown[] }).value).toEqual([]);
    expect((editor.getState() as EditorState).currentBufferName ?? "test").not.toContain("Help");
  });
});
