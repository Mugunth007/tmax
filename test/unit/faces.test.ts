/**
 * @file faces.test.ts
 * @description SPEC-423, piece 1: a face on a range of a buffer. The criteria F1-1 to F1-9.
 * The primitives (`buffer-set-face`, `buffer-faces`, `buffer-face-clear`), the rule by which a
 * range follows the text, the two renderers, a face under a token, the cursor block, Enter on a
 * name in brackets, and a buffer with no face.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { EditorState, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { editorStateToJson, jsonToEditorState } from "../../src/server/serialize.ts";
import { repaintSnapshot, shouldRepaint } from "../../src/client/repaint-decision.ts";
// A namespace import: on a main without the export the one test that needs it fails, not the file.
import * as tui from "../../src/client/tui-client.ts";

/** The codes of a face as the row emits them. */
const LINK = "\x1b[38;2;97;175;239m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const UNDERLINE = "\x1b[4m";

/** One run of a row: its text and the codes that open it. */
interface Run { text: string; codes: string[] }
/** A row of ANSI as its runs of text, each with the SGR codes in force when it begins (the ones not reset). */
function runs(row: string): Run[] {
  const out: Run[] = [];
  let open: string[] = [];
  let text = "";
  for (const m of row.matchAll(/\x1b\[([0-9;]*)m|\x1b\[[0-9;]*[A-Za-z]/g)) {
    if (text) { out.push({ text, codes: [...open] }); text = ""; }
    const code = m[0]!;
    if (!code.endsWith("m")) continue;
    const params = code.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
    for (let i = 0; i < params.length; i++) {
      const p = params[i]!;
      if (p === "0" || p === "22" || p === "24") open = open.filter((c) => !(p === "0" || c === `\x1b[${p}m`));
      else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
      else open.push(`\x1b[${p}m`);
    }
  }
  if (text) out.push({ text, codes: [...open] });
  return out;
}
/** The codes in force on the CELL-th cell of a row (cells counted on the text only). */
const codesAt = (row: string, cell: number): string[] => {
  let n = 0;
  for (const r of runs(row)) {
    if (cell < n + r.text.length) return r.codes;
    n += r.text.length;
  }
  throw new Error(`no cell ${cell} on the row: ${JSON.stringify(row)}`);
};
const plainText = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const facesOf = (editor: Editor): HighlightSpan[][] | undefined => (editor.getState() as { faceSpans?: HighlightSpan[][] }).faceSpans;
const capture = (editor: Editor, width = 40, height = 6): string[] => captureFrame(editor.getState(), width, height);
/** The error of an expression that must fail, as its message. */
const errorOf = (editor: Editor, expression: string): string => {
  const r = editor.getInterpreter().execute(expression);
  if (Either.isRight(r)) throw new Error(`it did not fail: ${expression}`);
  return String((r.left as { message?: string }).message ?? r.left);
};
const setFace = (editor: Editor, range: string): void => { executeTlisp(editor, `(buffer-set-face ${range})`); };
const asRanges = (v: unknown): number[][] | string[][] => (v as { value: { value: unknown[] }[] }).value.map((l) => (l.value as { value: unknown }[]).value.map((x) => x.value)) as number[][] | string[][];
const CONFIG_NO_NUMBERS = { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false };
/** A state on the buffer of the editor, without line numbers, wrap on or off. */
const frame = (editor: Editor, wrap: boolean, filename?: string): EditorState => {
  const s = editor.getState();
  return { ...s, config: { ...s.config, ...CONFIG_NO_NUMBERS }, activeMinorModes: wrap ? ["visual-line"] : [], currentFilename: filename ?? s.currentFilename };
};

describe("SPEC-423 F1-1: buffer-set-face marks a range of the current buffer", () => {
  test("F1-1 buffer-set-face marks a range", async () => {
    const editor = await createStartedEditor("hello world\nsecond line");
    setFace(editor, '0 0 0 5 "help-heading"');
    const spans = facesOf(editor);
    expect(spans).toBeDefined();
    expect(spans![0]).toEqual([{ start: 0, end: 5, style: { bold: true } }]);
    expect(spans![1]).toEqual([]);
  });

  test("F1-1 a range over several lines gives one span a line", async () => {
    const editor = await createStartedEditor("abc\nxyz\nq\nlast");
    setFace(editor, '0 1 2 2 "help-link"');
    const spans = facesOf(editor)!;
    expect(spans[0]).toEqual([{ start: 1, end: 3, style: { fg: "#61afef" } }]);
    expect(spans[1]).toEqual([{ start: 0, end: 3, style: { fg: "#61afef" } }]);
    expect(spans[2]).toEqual([{ start: 0, end: 2, style: { fg: "#61afef" } }]);
    expect(spans[3]).toEqual([]);
  });

  test("F1-1 a range that is backwards is refused and named", async () => {
    const editor = await createStartedEditor("hello world");
    const message = errorOf(editor, '(buffer-set-face 0 5 0 1 "help-heading")');
    expect(message).toContain("0:5");
    expect(message).toContain("0:1");
    expect(facesOf(editor)).toBeUndefined();
    expect(errorOf(editor, '(buffer-set-face 1 0 0 0 "help-heading")')).toContain("1:0");
  });

  test("F1-1 a range outside the buffer is refused and named", async () => {
    const editor = await createStartedEditor("hello world\nsecond");
    expect(errorOf(editor, '(buffer-set-face 2 0 2 1 "help-heading")')).toContain("2:0");
    expect(errorOf(editor, '(buffer-set-face 0 0 0 12 "help-heading")')).toContain("0:12");
    expect(errorOf(editor, '(buffer-set-face 0 -1 0 1 "help-heading")')).toContain("0:-1");
    expect(errorOf(editor, '(buffer-set-face 0 6 1 7 "help-heading")')).toContain("1:7");
    // The end may be the cell after the last one of a line.
    executeTlisp(editor, '(buffer-set-face 0 0 0 11 "help-heading")');
    executeTlisp(editor, '(buffer-set-face 0 11 1 6 "help-link")');
    expect(facesOf(editor)).toBeDefined();
  });

  test("F1-1 wrong arguments are refused", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 1 "help-heading"'); // the primitive exists: the refusals below are its own
    expect(() => executeTlisp(editor, '(buffer-set-face 0 0 0 5)')).toThrow();
    expect(() => executeTlisp(editor, '(buffer-set-face 0 0 0 5 "help-heading" 1)')).toThrow();
    expect(() => executeTlisp(editor, '(buffer-set-face "0" 0 0 5 "help-heading")')).toThrow();
    expect(() => executeTlisp(editor, '(buffer-set-face 0 0.5 0 5 "help-heading")')).toThrow();
    expect(() => executeTlisp(editor, '(buffer-set-face 0 0 0 5 7)')).toThrow();
    expect(facesOf(editor)).toBeUndefined();
  });
});

describe("SPEC-423 F1-2: the name of a face", () => {
  test("F1-2 an unknown face is refused and named", async () => {
    const editor = await createStartedEditor("hello world");
    const message = errorOf(editor, '(buffer-set-face 0 0 0 5 "no-such-face")');
    expect(message).toContain("no-such-face");
    expect(facesOf(editor)).toBeUndefined();
  });

  test("F1-2 the four faces of the table are accepted, each with its style", async () => {
    const editor = await createStartedEditor("abcd");
    executeTlisp(editor, '(progn (buffer-face-clear) (buffer-set-face 0 0 0 1 "help-heading") (buffer-set-face 0 1 0 2 "help-link") (buffer-set-face 0 2 0 3 "help-path") (buffer-set-face 0 3 0 4 "help-count"))');
    expect(facesOf(editor)![0]!.map((s) => s.style)).toEqual([
      { bold: true }, { fg: "#61afef" }, { fg: "#61afef", underline: true }, { dim: true },
    ]);
  });
});

describe("SPEC-423 F1-3: buffer-faces and buffer-face-clear", () => {
  test("F1-3 buffer-faces gives the ranges in the order they were set", async () => {
    const editor = await createStartedEditor("one\ntwo");
    executeTlisp(editor, '(buffer-set-face 1 0 1 2 "help-count")');
    executeTlisp(editor, '(buffer-set-face 0 1 0 3 "help-link")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[1, 0, 1, 2, "help-count"], [0, 1, 0, 3, "help-link"]]);
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]); // on a buffer that never had one
  });

  test("F1-3 buffer-face-clear removes every range", async () => {
    const editor = await createStartedEditor("one\ntwo");
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-heading")');
    executeTlisp(editor, '(buffer-set-face 1 0 1 2 "help-link")');
    executeTlisp(editor, "(buffer-face-clear)");
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]);
    expect(facesOf(editor)).toBeUndefined();
  });

  test("F1-3 neither touches another buffer", async () => {
    const editor = await createStartedEditor("first\nbuffer");
    executeTlisp(editor, '(buffer-create "other")');
    executeTlisp(editor, '(buffer-set-face 0 0 0 2 "help-heading")');
    executeTlisp(editor, '(switch-to-buffer "other")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([]);       // the other buffer has none
    executeTlisp(editor, '(buffer-set-face 0 0 0 1 "help-link")');
    executeTlisp(editor, "(buffer-face-clear)");
    executeTlisp(editor, '(switch-to-buffer "test")');
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[0, 0, 0, 2, "help-heading"]]); // untouched
  });
});

describe("SPEC-423 F1-4: a range follows the text", () => {
  const rangesAfter = async (content: string, face: string, edit: string): Promise<unknown> => {
    const editor = await createStartedEditor(content);
    executeTlisp(editor, `(buffer-set-face ${face})`);
    executeTlisp(editor, edit);
    return asRanges(executeTlisp(editor, "(buffer-faces)"));
  };

  test("F1-4 a line inserted above a range moves it down, a line deleted above moves it up", async () => {
    expect(await rangesAfter("aaa\nTITLE\nccc", '1 0 1 5 "help-heading"', '(buffer-insert-at-position 0 0 "new\\n")')).toEqual([[2, 0, 2, 5, "help-heading"]]);
    expect(await rangesAfter("aaa\nTITLE\nccc", '2 0 2 5 "help-heading"', '(buffer-delete-range 0 0 1 0)')).toEqual([[1, 0, 1, 5, "help-heading"]]);
  });

  test("F1-4 a line inserted inside a range makes it longer, a line deleted inside makes it shorter", async () => {
    expect(await rangesAfter("abc\nxyz\nqrs", '0 0 2 3 "help-link"', '(buffer-insert-at-position 1 0 "new\\n")')).toEqual([[0, 0, 3, 3, "help-link"]]);
    expect(await rangesAfter("abc\nxyz\nqrs", '0 0 2 3 "help-link"', '(buffer-delete-range 1 0 2 0)')).toEqual([[0, 0, 1, 3, "help-link"]]);
  });

  test("F1-4 text inserted strictly inside a range makes it longer", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 4 "XX")')).toEqual([[0, 2, 0, 8, "help-link"]]);
  });

  test("F1-4 text inserted at the start or at the end of a range is outside it", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 2 "XX")')).toEqual([[0, 4, 0, 8, "help-link"]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-insert-at-position 0 6 "XX")')).toEqual([[0, 2, 0, 6, "help-link"]]);
  });

  test("F1-4 text deleted at the start or at the end of a range shortens it", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 2 0 4)')).toEqual([[0, 2, 0, 4, "help-link"]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 5 0 6)')).toEqual([[0, 2, 0, 5, "help-link"]]);
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 3 0 5)')).toEqual([[0, 2, 0, 4, "help-link"]]);
  });

  test("F1-4 a range whose whole text is deleted is removed", async () => {
    expect(await rangesAfter("hello world", '0 2 0 6 "help-link"', '(buffer-delete-range 0 0 0 11)')).toEqual([]);
    expect(await rangesAfter("keep\nTITLE\nmore", '1 0 1 5 "help-heading"', '(buffer-delete-range 0 0 2 0)')).toEqual([]);
  });

  test("F1-4 a multi-line range keeps its parts on the lines that stay", async () => {
    expect(await rangesAfter("abc\nmiddle\nend", '0 1 2 2 "help-link"', '(buffer-delete-range 0 2 1 3)')).toEqual([[0, 1, 1, 2, "help-link"]]);
    expect(await rangesAfter("abc\nmiddle\nend", '0 1 2 2 "help-link"', '(buffer-insert-at-position 1 6 "tail\\nagain")')).toEqual([[0, 1, 3, 2, "help-link"]]);
  });

  test("F1-4 a refused edit changes nothing", async () => {
    const editor = await createStartedEditor("abc\nTITLE");
    setFace(editor, '1 0 1 3 "help-heading"');
    expect(errorOf(editor, "(buffer-delete-range 0 0 9 0)")).toBeTruthy();
    expect(asRanges(executeTlisp(editor, "(buffer-faces)"))).toEqual([[1, 0, 1, 3, "help-heading"]]);
  });
});

describe("SPEC-423 F1-5: both renderers draw a face", () => {
  test("F1-5 the capture draws a face on the cells of its range and nowhere else", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 5 "help-link"');
    const row = capture(editor)[0]!;
    expect(codesAt(row, 0)).toContain(LINK);
    expect(codesAt(row, 4)).toContain(LINK);
    expect(codesAt(row, 5)).not.toContain(LINK);
    expect(codesAt(row, 10)).not.toContain(LINK);
    expect(plainText(row).trim()).toBe("hello world");
  });

  test("F1-5 the terminal client draws the same face", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 5 "help-link"');
    const render = (tui as unknown as { renderFrame?: (state: EditorState) => void }).renderFrame;
    expect(typeof render).toBe("function");
    const written: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    const { columns, rows } = process.stdout;
    (process.stdout as { write: unknown }).write = (chunk: string) => { written.push(chunk); return true; };
    (process.stdout as { columns: number }).columns = 40;
    (process.stdout as { rows: number }).rows = 6;
    try {
      render!(frame(editor, false));
    } finally {
      (process.stdout as { write: unknown }).write = original;
      (process.stdout as { columns: number }).columns = columns;
      (process.stdout as { rows: number }).rows = rows;
    }
    // the rows of the buffer: each write is `ESC[row;1H` + the row
    const first = written.find((w) => w.includes("hello"))!;
    expect(first).toBeDefined();
    expect(codesAt(first.slice(first.indexOf("H") + 1), 0)).toContain(LINK);
    expect(codesAt(first.slice(first.indexOf("H") + 1), 6)).not.toContain(LINK);
  });

  test("F1-5 the page of a capture draws the four faces", async () => {
    const editor = await createStartedEditor("heading link path count rest");
    executeTlisp(editor, '(progn (buffer-set-face 0 0 0 7 "help-heading") (buffer-set-face 0 8 0 12 "help-link") (buffer-set-face 0 13 0 17 "help-path") (buffer-set-face 0 18 0 23 "help-count"))');
    const html = ansiLinesToHtmlDocument(capture(editor, 40, 3), undefined);
    const row = html.split("\n").find((l) => l.includes("heading"))!;
    expect(row).toContain('font-weight:bold">heading');
    expect(row).toContain("color:rgb(97,175,239)\">link");
    expect(row).toMatch(/text-decoration:underline[^>]*>path/);
    expect(row).toContain('opacity:0.6">count');
    expect(row).toMatch(/"> rest/);
  });

  test("F1-5 under a wrapped line the face covers exactly its cells on every row", async () => {
    const line = "0123456789".repeat(10); // 100 cells
    const editor = await createStartedEditor(line);
    setFace(editor, '0 10 0 90 "help-link"');
    for (const width of [20, 32]) {
      const rows = captureFrame(frame(editor, true), width, 8);
      const textRows = rows.filter((r) => plainText(r).trim().length > 0 && plainText(r).includes("0"));
      expect(textRows.length).toBeGreaterThanOrEqual(4);
      let cell = 0;
      for (const row of textRows) {
        const text = plainText(row).replace(/ +$/, "");
        for (let i = 0; i < text.length; i++, cell++) {
          const has = codesAt(row, i).includes(LINK);
          expect({ width, cell, has }).toEqual({ width, cell, has: cell >= 10 && cell < 90 });
        }
      }
      expect(cell).toBe(100);
    }
    // wrap off: the row is cut at the window and the face covers what is shown
    const flat = captureFrame(frame(editor, false), 40, 4)[0]!;
    expect(codesAt(flat, 9)).not.toContain(LINK);
    expect(codesAt(flat, 10)).toContain(LINK);
    expect(codesAt(flat, 39)).toContain(LINK);
  });

  test("F1-5 the face spans ride the wire, and a change of face asks for a frame", async () => {
    const editor = await createStartedEditor("hello world");
    setFace(editor, '0 0 0 5 "help-link"');
    const json = editorStateToJson(editor.getState(), 40, 6);
    const back = jsonToEditorState(JSON.parse(JSON.stringify(json)));
    expect(back.faceSpans).toEqual([{ start: 0, end: 5, style: { fg: "#61afef" } }]);
    const before = repaintSnapshot({ ...editor.getState(), faceSpans: undefined }, 1, 1);
    const after = repaintSnapshot(editor.getState(), 1, 1);
    expect(shouldRepaint(before, after)).toBe(true);
  });
});

describe("SPEC-423 F1-6: a face and a token on one cell", () => {
  const KEYWORD = "\x1b[38;2;198;120;221m";

  test("F1-6 the token is drawn and the face is under it", async () => {
    const editor = await createStartedEditor("const x = 1;");
    setFace(editor, '0 0 0 12 "help-heading"');
    const row = captureFrame(frame(editor, false, "x.ts"), 40, 4)[0]!;
    expect(codesAt(row, 0)).toContain(KEYWORD);      // the token keeps its colour
    expect(codesAt(row, 0)).not.toContain(BOLD);     // and the bold of the face is not laid over it
    expect(codesAt(row, 6)).toContain(BOLD);         // the cells no token styles have the face
    expect(codesAt(row, 11)).toContain(BOLD);
    expect(codesAt(row, 12)).not.toContain(BOLD);
  });

  test("F1-6 a bold title is bold, a dim count is dim, a path is blue and underlined", async () => {
    const editor = await createStartedEditor("Title\n12 references\n/a/b.tlisp:7\nplain");
    executeTlisp(editor, '(progn (buffer-set-face 0 0 0 5 "help-heading") (buffer-set-face 1 0 1 13 "help-count") (buffer-set-face 2 0 2 12 "help-path"))');
    const rows = captureFrame(frame(editor, false), 40, 6);
    expect(codesAt(rows[0]!, 0)).toEqual([BOLD]);
    expect(codesAt(rows[1]!, 0)).toEqual([DIM]);
    expect(codesAt(rows[2]!, 0)).toEqual([UNDERLINE, LINK]);
    expect(codesAt(rows[3]!, 0)).toEqual([]);
  });
});

describe("SPEC-423 F1-7: the cursor block stays visible", () => {
  test("F1-7 the cursor block is drawn on a cell with a face as on a cell without one", async () => {
    const editor = await createStartedEditor("hello world");
    executeTlisp(editor, "(cursor-move 0 2)");
    const without = capture(editor)[0]!;
    setFace(editor, '0 0 0 5 "help-link"');
    const withFace = capture(editor)[0]!;
    // the cursor: a cell whose foreground is black on a white background
    const cursorCodes = (row: string): string[] => codesAt(row, 2).filter((c) => c.includes(";16m") || c.includes(";231m"));
    expect(cursorCodes(without).length).toBe(2);
    expect(cursorCodes(withFace)).toEqual(cursorCodes(without));
  });
});

describe("SPEC-423 F1-8: a face changes no key", () => {
  test("F1-8 Enter follows a name in brackets that carries a face", async () => {
    const editor = await createStartedEditor("");
    executeTlisp(editor, '(editor/commands/describe/describe-function "describe-function")');
    const lines = Number(executeTlisp(editor, "(buffer-line-count)").value);
    // the last line: "Related: [describe-mode], [describe-variable], [describe-key]"
    const last = String(executeTlisp(editor, `(buffer-line ${lines - 1})`).value);
    const at = last.indexOf("[describe-mode]");
    executeTlisp(editor, `(buffer-set-face ${lines - 1} ${at} ${lines - 1} ${at + 14} "help-link")`);
    executeTlisp(editor, `(cursor-move ${lines - 1} ${at + 2})`);
    await editor.handleKey("\r");
    expect(bufferTextOf(editor).startsWith("Function: describe-mode")).toBe(true);
  });
});

describe("SPEC-423 F1-9: nothing changes for a buffer with no face", () => {
  const files: [string, string][] = [
    ["x.tlisp", '(defun square (x)\n  "The square."\n  (* x x))\n(square 5)  ; => 25\n'],
    ["x.md", "# Title\n\nSome *bold* text and [a link](https://example.com).\n\n- one\n- two\n"],
    ["x.ts", 'const n: number = 1;\nfunction f(a: string): string {\n  return a;\n}\n'],
  ];
  for (const [name, content] of files) {
    test(`F1-9 the frames of ${name} are the frames of main`, async () => {
      const editor = await createStartedEditor(content);
      const before = captureFrame(frame(editor, false, name), 40, 6);
      const beforeWrapped = captureFrame(frame(editor, true, name), 24, 10);
      expect(before.join("\n")).toContain("\x1b[38;2;"); // the file has the colours of its tokens
      executeTlisp(editor, "(buffer-face-clear)");       // a buffer with no face
      expect((editor.getState() as { faceSpans?: unknown }).faceSpans).toBeUndefined();
      expect(captureFrame(frame(editor, false, name), 40, 6)).toEqual(before);
      expect(captureFrame(frame(editor, true, name), 24, 10)).toEqual(beforeWrapped);
    });
  }
});

const bufferTextOf = (editor: Editor): string => {
  const b = editor.getState().currentBuffer!;
  const r = b.getContent();
  return Either.isRight(r) ? r.right : "";
};

afterEach(() => {
  delete process.env.TMAX_LOG_PATH;
});
