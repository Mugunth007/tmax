/**
 * @file command-docstrings-429.test.ts
 * @description #429 / SPEC-429 (RFC-052, phase 6): every command has a docstring in the list that M-x is
 * built from. The eleven commands of TypeScript without one have an entry in the hand-written table, and
 * `callable-command-details` takes the description of the table when the function has no docstring of its
 * own, as the page does. The names that a command of T-Lisp and a function of TypeScript share are left
 * to #419 (decision 9 of RFC-052).
 *
 * S-1 to S-9 of the spec, each one test. The facts of `main` are in `test/fixtures/help-429/callables-of-main.json`.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, minibufferRowText, moveCursor, type EditorFixture } from "../helpers/editor-fixture.ts";
import { getDocumentation } from "../../src/editor/api/documentation.ts";
import { KEYS_OF_429, withoutDocstringsOf429 } from "../helpers/help-pages-429.ts";

const MAIN =JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/help-429/callables-of-main.json"), "utf8")) as { commands: string[]; all: string[]; categories: string[] };
const NONE = "No documentation available";
/** The names that a command of T-Lisp and a function of TypeScript share (#419, decision 9). */
const OF_419 = ["split-window-below", "split-window-right"];
/** The names that came after the record was made: #431 added a function of T-Lisp (`isearch-dispatch-key`) and
 *  a primitive of TypeScript (`search-incremental-active-p`); neither is a command, so the 250 commands are
 *  those of the record. The callables of this source: the 1559 of the record and the two, in the order of the list. */
const OF_431 = ["isearch-dispatch-key", "search-incremental-active-p"];
/** The names of piece 2 of #423 (brought onto the main of #432): `buffer-set-languages` and `buffer-languages`. */
const OF_423_P2 = ["buffer-languages", "buffer-set-languages"];
const ALL = [...MAIN.all, ...OF_431, ...OF_423_P2].sort();

/** A T-Lisp form evaluated as a program evaluates it: in the global scope. Its answer as a plain value (a list
 *  of lists of strings becomes an array of arrays of strings), or `ERROR …` when it fails. */
const evalRaw = (ed: Editor, form: string): unknown => {
  const r = ed.getInterpreter().execute(form) as { _tag: "Left" | "Right"; left?: { variant: string; message: string }; right?: { type: string; value?: unknown } };
  if (r._tag === "Left") return `ERROR ${r.left?.variant}: ${r.left?.message}`;
  const plain = (v: unknown): unknown => {
    if (v === null || v === undefined || typeof v !== "object") return v;
    const x = v as { type?: string; value?: unknown };
    if (x.type === "list" && Array.isArray(x.value)) return x.value.map(plain);
    if (x.type === "hashmap" && x.value instanceof Map) return Object.fromEntries([...x.value.entries()].map(([k, v]) => [k, plain(v)]));
    if (x.type === "nil") return null;
    if ("value" in x) return x.value;
    return v;
  };
  return plain(r.right);
};
type Entry = { name: string; documentation: string; bindings: string[]; interactive: boolean; module?: string };
const table = (ed: Editor, interactiveOnly: boolean): Entry[] => evalRaw(ed, `(callable-command-details ${interactiveOnly ? "t" : ""})`) as Entry[];
const text = (ed: Editor): string => evalRaw(ed, "(buffer-text)") as string;
const cursor = (ed: Editor): string => { const c = ed.getState().cursorPosition; return `${c.line}:${c.column}`; };
const status = (ed: Editor): string => String(ed.getState().statusMessage ?? "");
const rows = (ed: Editor): string[] => (ed.getState().minibufferView?.rows ?? []).map(minibufferRowText);

/** The eleven commands and the description the table holds for each (the words are pinned here: a change of
 *  the table is a change of this file). KEY is a key bound to the bare cell `(name)` that the rows of S-7 ask
 *  for: `u` alone is `info-up` first in the table of the keys, and `$` is bound to a form, not to a cell. */
const ELEVEN = [
  { name: "line-first-non-blank", category: "cursor", key: "^", description: "Move the cursor to the first non-blank character of the current line. Takes no argument." },
  { name: "line-last-column", category: "cursor", key: "g _", description: "Move the cursor to the last non-blank character of the current line; to column 0 on a line that has none. Takes no argument." },
  { name: "undo", category: "editing", key: "SPC x u", description: 'Undo the last edit: put the buffer back as it was before that edit and the cursor where it was before it. Each call steps one edit further back; at the oldest change the status line says "Already at oldest change". Takes no argument.' },
  { name: "redo", category: "editing", key: "C-r", description: 'Redo the edit that was undone last: put the buffer back as it was after that edit and the cursor where it was after it. Each call steps one edit further; when there is nothing to redo the status line says "Already at newest change". Takes no argument.' },
  { name: "search-next", category: "search", key: "n", description: "Repeat the last search with the same pattern, forwards when the last search was forward and backwards when it was backward. An error when there was no search yet. Takes no argument." },
  { name: "search-previous", category: "search", key: "N", description: "Repeat the last search with the same pattern, backwards when the last search was forward and forwards when it was backward. An error when there was no search yet. Takes no argument." },
  { name: "word-under-cursor-next", category: "search", key: "*", description: "Search forward, as plain text, for the word under the cursor: the first occurrence after the cursor, wrapping at the end of the buffer. The word becomes the pattern of search-next and search-previous. An error when the cursor is not on a word. Takes no argument." },
  { name: "word-under-cursor-previous", category: "search", key: "#", description: "Search backward, as plain text, for the word under the cursor: the nearest occurrence before it (on the line of the cursor, an occurrence that begins in the column just left of the cursor is passed over), wrapping at the start of the buffer. The word becomes the pattern of search-next and search-previous. An error when the cursor is not on a word. Takes no argument." },
  { name: "tab-next", category: "editor", key: "gt", description: "Switch to the tab after the current one; after the last tab, the first. Does nothing when the editor has no tab." },
  { name: "tab-prev", category: "editor", key: "gT", description: "Switch to the tab before the current one; before the first tab, the last. Does nothing when the editor has no tab." },
  { name: "yank-pop", category: "editing", key: "M-y", description: "Replace the text pasted last with the next entry of the kill ring; each call takes the next entry, around the ring. Answers the text pasted, or an empty string when nothing was pasted. Refuses a read-only buffer. Takes no argument." },
] as const;
const descriptionOf = (name: string): string => getDocumentation(name)?.description ?? "";

describe("SPEC-429 S-1: the table has an entry for each of the eleven commands", () => {
  test("S-1 name, a category of main, the signature (name), one line that ends with a period, a call of the name as every example, at least one related name, the type function", () => {
    for (const { name, category } of ELEVEN) {
      const entry = getDocumentation(name);
      expect({ name, entry: entry !== null }).toEqual({ name, entry: true });
      expect({ name, name_: entry!.name }).toEqual({ name, name_: name });
      expect({ name, category: entry!.category }).toEqual({ name, category });
      expect({ name, signature: entry!.signature }).toEqual({ name, signature: `(${name})` });
      expect({ name, lines: entry!.description.split("\n").length, end: entry!.description.endsWith(".") }).toEqual({ name, lines: 1, end: true });
      expect({ name, examples: entry!.examples, every: entry!.examples.length > 0 && entry!.examples.every((e) => e.trim() === `(${name})`) }).toEqual({ name, examples: entry!.examples, every: true });
      expect({ name, related: entry!.related.length > 0 }).toEqual({ name, related: true });
      expect({ name, type: entry!.type }).toEqual({ name, type: "function" });
    }
  });

  test("S-1 every name of related is a callable of the editor, is not the name of its own entry and is written once; documentation-categories answers the twelve names of main", async () => {
    const fixture = await createEditorFixture({ initialContent: "" });
    try {
      const callables = new Set(table(fixture.editor, false).map((entry) => entry.name));
      for (const { name } of ELEVEN) {
        const related = getDocumentation(name)!.related;
        expect({ name, notCallable: related.filter((r) => !callables.has(r)), itself: related.includes(name), twice: new Set(related).size !== related.length }).toEqual({ name, notCallable: [], itself: false, twice: false });
      }
      expect({ count: MAIN.categories.length }).toEqual({ count: 12 });
      expect(evalRaw(fixture.editor, "(documentation-categories)")).toEqual(MAIN.categories);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-429 the helper of the delta of the page of the current mode (test/helpers/help-pages-429.ts)", () => {
  const table_ = getDocumentation("undo")!.description;
  const withUndo = `u  →  [(undo)]  ; ${table_}`;
  /** The problems the helper names when it refuses a page (the texts of its `problems`), or what it answers. */
  const of = (lines: string[], documented: boolean, every = true): unknown => {
    try { return withoutDocstringsOf429(lines, documented, every); }
    catch (error) { return `REFUSED: ${[...String(error).matchAll(/"[^"]*(?:no entry|entries|bare, without its docstring|with a docstring on the record of main)[^"]*"/g)].filter((m) => !m[0].includes("REFUSED")).map((m) => m[0].slice(1, -1)).join(" | ")}`; }
  };
  // a page with two keys that are not of #429 and the entry of `u`: on both codes the same two lines
  const page = (undoLine: string): string[] => ["SPC h m  →  [(describe-mode)]  ; Show the keys of the current mode.", undoLine, `q  →  [(editor-quit)]  ; ${getDocumentation("editor-quit")!.description}`];

  test("the helper cuts the entry with its docstring on this code and writes it as main did; every key must be there when asked", () => {
    expect(of(page(withUndo), true, false)).toEqual(page("u  →  [(undo)]"));
    expect(of(page("u  →  [(undo)]"), false, false)).toEqual(page("u  →  [(undo)]"));
    // the other thirteen keys are missing: each one is named
    expect(of([withUndo], true, true)).toBe(`REFUSED: ${KEYS_OF_429.filter(([key]) => key !== "u").map(([key]) => `${key}: no entry`).join(" | ")}`);
  });

  test("the helper refuses a bare entry on this code, an entry with a docstring on the record of main, and the entry twice; a text it does not name is left as it is", () => {
    expect(of(page("u  →  [(undo)]"), true, false)).toBe("REFUSED: u: bare, without its docstring");
    expect(of(page(withUndo), false, false)).toBe("REFUSED: u: with a docstring on the record of main");
    expect(of(page(withUndo).concat([withUndo]), true, false)).toBe("REFUSED: u: 2 entries");
    expect(of(page(`u  →  [(undo)]  ; another text`), true, false)).toEqual(page(`u  →  [(undo)]  ; another text`));
    expect(of(["v  →  [(visual-enter-char-mode)]", "SPC x u  →  [(undo)]  ; nothing of these keys"], true, false)).toEqual(["v  →  [(visual-enter-char-mode)]", "SPC x u  →  [(undo)]  ; nothing of these keys"]); // a page that lists none of the keys: nothing is cut
  });
});

describe("SPEC-429 S-2, S-3, S-9: the list of the commands", () => {
  let fixture: EditorFixture | undefined;
  afterEach(() => { fixture?.dispose(); fixture = undefined; });

  test("S-2 M1: the commands whose documentation is empty are the two names of #419, and no other", async () => {
    fixture = await createEditorFixture({ initialContent: "" });
    const commands = table(fixture.editor, true);
    expect(commands.filter((entry) => entry.documentation === "").map((entry) => entry.name).sort()).toEqual(OF_419);
    for (const { name, description } of ELEVEN) expect({ name, documentation: commands.find((entry) => entry.name === name)?.documentation }).toEqual({ name, documentation: description });
  });

  test("S-3 the list answers the names of main, in the same order: the 250 commands and the 1563 callables (the 1559 of the record, the two of #431 and the two of piece 2 of #423)", async () => {
    fixture = await createEditorFixture({ initialContent: "" });
    expect(table(fixture.editor, true).map((entry) => entry.name)).toEqual(MAIN.commands);
    expect(table(fixture.editor, false).map((entry) => entry.name)).toEqual(ALL);
  });

  test("S-9 the page of each of the two names of #419 says that there is no documentation, as on main", async () => {
    fixture = await createEditorFixture({ initialContent: "" });
    for (const name of OF_419) {
      expect({ name, page: evalRaw(fixture.editor, `(hashmap-get (describe-function-data "${name}") "docstring")`) }).toEqual({ name, page: NONE });
      expect({ name, doc: evalRaw(fixture.editor, `(documentation '${name})`) }).toEqual({ name, doc: null });
    }
  });
});

describe("SPEC-429 S-4, S-5: the list and the page agree", () => {
  let fixture: EditorFixture | undefined;
  afterEach(() => { fixture?.dispose(); fixture = undefined; });

  test("S-4 for each of the 1563 names the line of the list is the first line of the page, or empty when the page says there is no documentation", async () => {
    fixture = await createEditorFixture({ initialContent: "" });
    const callables = table(fixture.editor, false);
    expect(callables.length).toBe(ALL.length);
    const wrong: string[] = [];
    for (const entry of callables) {
      const page = evalRaw(fixture.editor, `(hashmap-get (describe-function-data "${entry.name}") "docstring")`);
      expect({ name: entry.name, page: typeof page }).toEqual({ name: entry.name, page: "string" }); // every callable of the list has a page
      const expected = page === NONE ? "" : String(page).split("\n")[0];
      if (entry.documentation !== expected) wrong.push(`${entry.name}: list ${JSON.stringify(entry.documentation)} / page ${JSON.stringify(expected)}`);
    }
    expect(wrong).toEqual([]);
    expect(callables.filter((entry) => entry.documentation === "").length).toBeGreaterThan(0); // the witness: pages without documentation are in the list, and their line is empty
  }, 60_000);

  test("S-5 a function with a docstring of its own under a name of the table keeps it, in the list (its first line) and on the page (whole); without one, both show the description of the table", async () => {
    fixture = await createEditorFixture({ initialContent: "" });
    const lineOf = (name: string): string | undefined => table(fixture!.editor, false).find((entry) => entry.name === name)?.documentation;
    const TABLE = getDocumentation("editor-quit")!.description;
    /** A definition evaluated in the global scope; the row fails when it is refused. */
    const define = (form: string): void => { expect({ form, refused: String(evalRaw(fixture!.editor, form)).startsWith("ERROR") }).toEqual({ form, refused: false }); };
    expect(lineOf("editor-quit")).toBe(TABLE); // a function of TypeScript: the table speaks for it
    define('(defun editor-quit () "first line\\nsecond line" nil)');
    expect(lineOf("editor-quit")).toBe("first line");
    define("(defun editor-quit () nil)");
    expect(lineOf("editor-quit")).toBe(TABLE); // the same function, without a docstring
    define('(defun editor-quit () "" nil)');
    expect(lineOf("editor-quit")).toBe(TABLE); // an empty docstring is none
    define("(defun no-such-entry-429 () \"its own\" nil)");
    expect(lineOf("no-such-entry-429")).toBe("its own");
    define("(defun no-such-entry-429 () nil)");
    expect(lineOf("no-such-entry-429")).toBe(""); // no docstring and no entry: an empty line, never the placeholder of the page
    // the page of the same functions: the same precedence
    const pageOf = (name: string): unknown => evalRaw(fixture!.editor, `(hashmap-get (describe-function-data "${name}") "docstring")`);
    define('(defun editor-quit () "first line\\nsecond line" nil)');
    expect(pageOf("editor-quit")).toBe("first line\nsecond line"); // whole, where the list keeps its first line
    define("(defun editor-quit () nil)");
    expect(pageOf("editor-quit")).toBe(TABLE);
    define("(defun editor-quit () \"\" nil)");
    expect(pageOf("editor-quit")).toBe(TABLE); // an empty docstring is none, on the page too
    define('(defun no-such-entry-429 () "its own" nil)');
    expect(pageOf("no-such-entry-429")).toBe("its own");
    define("(defun no-such-entry-429 () nil)");
    expect(pageOf("no-such-entry-429")).toBe(NONE); // the page has a placeholder where the list has an empty line
  });
});

describe("SPEC-429 S-6: each description says what the code does", () => {
  let fixture: EditorFixture | undefined;
  afterEach(() => { fixture?.dispose(); fixture = undefined; });
  const open = async (content: string): Promise<Editor> => { fixture = await createEditorFixture({ initialContent: content }); return fixture.editor; };
  const at = (ed: Editor, line: number, column: number): void => moveCursor(ed, line, column);
  const current = (ed: Editor): unknown => evalRaw(ed, "(buffer-current)");

  test(`S-6 ${ELEVEN[0].name}: ${ELEVEN[0].description}`, async () => {
    const ed = await open("    four\n  two\nlast");
    at(ed, 0, 6); evalRaw(ed, "(line-first-non-blank)"); expect(cursor(ed)).toBe("0:4");
    at(ed, 1, 2); evalRaw(ed, "(line-first-non-blank)"); expect(cursor(ed)).toBe("1:2"); // already there: stays
    at(ed, 2, 2); evalRaw(ed, "(line-first-non-blank)"); expect(cursor(ed)).toBe("2:0"); // no blank before the first character
    expect(String(evalRaw(ed, "(line-first-non-blank 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[1].name}: ${ELEVEN[1].description}`, async () => {
    const ed = await open("one two  \n   \n\nlast");
    at(ed, 0, 1); evalRaw(ed, "(line-last-column)"); expect(cursor(ed)).toBe("0:6"); // on the last non-blank character
    at(ed, 1, 0); evalRaw(ed, "(line-last-column)"); expect(cursor(ed)).toBe("1:0"); // a line of blanks only
    at(ed, 2, 0); evalRaw(ed, "(line-last-column)"); expect(cursor(ed)).toBe("2:0"); // an empty line
    expect(String(evalRaw(ed, "(line-last-column 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[2].name}: ${ELEVEN[2].description}`, async () => {
    const ed = await open("one\ntwo\nthree");
    // each edit moves the cursor to another line after the insert, before it is committed: where the cursor was
    // before the edit, where it was after it and where it is when undo is called are three different places
    at(ed, 0, 1); evalRaw(ed, '(progn (undo-begin) (buffer-insert "X") (cursor-move 2 2) (undo-commit "edit one"))');
    at(ed, 1, 0); evalRaw(ed, '(progn (undo-begin) (buffer-insert "Y") (cursor-move 2 3) (undo-commit "edit two"))');
    expect([text(ed), cursor(ed)]).toEqual(["oXne\nYtwo\nthree", "2:3"]);
    expect(evalRaw(ed, "(undo)")).toBe(null);
    expect([text(ed), cursor(ed)]).toEqual(["oXne\ntwo\nthree", "1:0"]); // the text before the edit, the cursor before the edit
    expect(evalRaw(ed, "(undo)")).toBe("Already at oldest change");
    expect([text(ed), cursor(ed), status(ed)]).toEqual(["one\ntwo\nthree", "0:1", "Already at oldest change"]);
    expect(evalRaw(ed, "(undo)")).toBe("Already at oldest change"); // one more: nothing to undo, the same words
    expect(String(evalRaw(ed, "(undo 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[3].name}: ${ELEVEN[3].description}`, async () => {
    const ed = await open("one\ntwo\nthree");
    expect(evalRaw(ed, "(redo)")).toBe("Already at newest change"); // nothing was undone
    // as in the row of undo: the cursor is on another line before the edit, after it, and when redo is called
    at(ed, 0, 1); evalRaw(ed, '(progn (undo-begin) (buffer-insert "X") (cursor-move 2 2) (undo-commit "edit one"))');
    at(ed, 1, 0); evalRaw(ed, '(progn (undo-begin) (buffer-insert "Y") (cursor-move 2 3) (undo-commit "edit two"))');
    evalRaw(ed, "(undo)"); evalRaw(ed, "(undo)");
    expect([text(ed), cursor(ed)]).toEqual(["one\ntwo\nthree", "0:1"]);
    expect(evalRaw(ed, "(redo)")).toBe(null);
    expect([text(ed), cursor(ed)]).toEqual(["oXne\ntwo\nthree", "2:2"]); // the text after the edit, the cursor after the edit
    expect(evalRaw(ed, "(redo)")).toBe(null);
    expect([text(ed), cursor(ed)]).toEqual(["oXne\nYtwo\nthree", "2:3"]);
    expect(evalRaw(ed, "(redo)")).toBe("Already at newest change");
    expect(status(ed)).toBe("Already at newest change");
    expect(String(evalRaw(ed, "(redo 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[4].name}: ${ELEVEN[4].description}`, async () => {
    const fresh = await open("ab ab ab\nab");
    expect(String(evalRaw(fresh, "(search-next)"))).toMatch(/^ERROR/); // no search yet
    fixture!.dispose();
    const ed = await open("ab ab ab\nab");
    at(ed, 0, 0); evalRaw(ed, '(search-forward "ab")'); expect(cursor(ed)).toBe("0:3");
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("0:6");
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("1:0");
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("0:0"); // the last pattern, forward again, around the end of the buffer
    at(ed, 0, 0); evalRaw(ed, '(search-backward "ab")'); expect(cursor(ed)).toBe("1:0"); // backwards, around the start of the buffer
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("0:6"); // the last search was backward: backwards again
    expect(String(evalRaw(ed, "(search-next 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[5].name}: ${ELEVEN[5].description}`, async () => {
    const fresh = await open("ab ab ab\nab");
    expect(String(evalRaw(fresh, "(search-previous)"))).toMatch(/^ERROR/); // no search yet
    fixture!.dispose();
    const ed = await open("ab ab ab\nab");
    at(ed, 0, 0); evalRaw(ed, '(search-forward "ab")'); expect(cursor(ed)).toBe("0:3");
    evalRaw(ed, "(search-previous)"); expect(cursor(ed)).toBe("0:0"); // the last search was forward: backwards
    at(ed, 0, 0); evalRaw(ed, '(search-backward "ab")'); expect(cursor(ed)).toBe("1:0");
    evalRaw(ed, "(search-previous)"); expect(cursor(ed)).toBe("0:0"); // the last search was backward: forwards, around the end of the buffer
    at(ed, 0, 6); evalRaw(ed, '(search-backward "ab")'); expect(cursor(ed)).toBe("0:3");
    evalRaw(ed, "(search-previous)"); expect(cursor(ed)).toBe("0:6");
    // NOT here: a second search-previous right after one. On main it goes the other way (search-ops.ts:387 gives the
    // last pattern to search-forward, which sets the direction again). The spec says so under Open; it is not of #429.
    expect(String(evalRaw(ed, "(search-previous 1)"))).toMatch(/^ERROR/);
  });

  test(`S-6 ${ELEVEN[6].name}: ${ELEVEN[6].description}`, async () => {
    const ed = await open("ab cd ab\nab");
    at(ed, 0, 1);
    evalRaw(ed, "(word-under-cursor-next)"); expect(cursor(ed)).toBe("0:6"); // the first occurrence after the cursor
    evalRaw(ed, "(word-under-cursor-next)"); expect(cursor(ed)).toBe("1:0");
    evalRaw(ed, "(word-under-cursor-next)"); expect(cursor(ed)).toBe("0:0"); // after the last one: from the start of the buffer
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("0:6"); // the word is the pattern of search-next
    evalRaw(ed, "(search-previous)"); expect(cursor(ed)).toBe("0:0"); // and of search-previous
    at(ed, 0, 2); expect(evalRaw(ed, "(word-under-cursor-next)")).toMatch(/^ERROR/); // a space is no word
    at(ed, 0, 9); expect(evalRaw(ed, "(word-under-cursor-next)")).toMatch(/^ERROR/); // past the end of the line
    at(ed, 0, 1); expect(String(evalRaw(ed, "(word-under-cursor-next 1)"))).toMatch(/^ERROR/);
    fixture!.dispose();
    const plain = await open("cat concat"); // plain text, not a whole word: the next `cat` is inside `concat`
    at(plain, 0, 1);
    evalRaw(plain, "(word-under-cursor-next)"); expect(cursor(plain)).toBe("0:7");
  });

  test(`S-6 ${ELEVEN[7].name}: ${ELEVEN[7].description}`, async () => {
    const ed = await open("ab cd ab\nab");
    at(ed, 1, 1);
    // the nearest occurrence before the cursor. The word under the cursor begins at 1:0, one column left of it:
    // on the line of the cursor that occurrence is passed over (search-ops.ts, findPreviousMatch starts one
    // column left of the cursor and keeps a match only when it begins before that), and the search goes on
    evalRaw(ed, "(word-under-cursor-previous)"); expect(cursor(ed)).toBe("0:6");
    evalRaw(ed, "(word-under-cursor-previous)"); expect(cursor(ed)).toBe("0:0");
    evalRaw(ed, "(word-under-cursor-previous)"); expect(cursor(ed)).toBe("1:0"); // before the first one: from the end of the buffer
    evalRaw(ed, "(search-next)"); expect(cursor(ed)).toBe("0:6"); // the word is the pattern of search-next
    evalRaw(ed, "(search-previous)"); expect(cursor(ed)).toBe("1:0"); // and of search-previous
    at(ed, 0, 2); expect(evalRaw(ed, "(word-under-cursor-previous)")).toMatch(/^ERROR/); // a space is no word
    at(ed, 0, 1); expect(String(evalRaw(ed, "(word-under-cursor-previous 1)"))).toMatch(/^ERROR/);
    fixture!.dispose();
    const plain = await open("concat cat"); // plain text, not a whole word: the previous `cat` is inside `concat`
    at(plain, 0, 8);
    evalRaw(plain, "(word-under-cursor-previous)"); expect(cursor(plain)).toBe("0:3");
  });

  test(`S-6 ${ELEVEN[8].name}: ${ELEVEN[8].description}`, async () => {
    const none = await open("x");
    expect(evalRaw(none, "(tab-list)")).toEqual([]);
    evalRaw(none, "(tab-next)"); expect(current(none)).toBe("test"); // no tab: nothing happens
    fixture!.dispose();
    const ed = await open("x");
    evalRaw(ed, '(tab-new "b")'); evalRaw(ed, '(tab-new "c")'); evalRaw(ed, '(tab-new "d")');
    expect(current(ed)).toBe("d");
    evalRaw(ed, "(tab-next)"); expect(current(ed)).toBe("b"); // after the last tab, the first
    evalRaw(ed, "(tab-next)"); expect(current(ed)).toBe("c"); // the tab after the current one
  });

  test(`S-6 ${ELEVEN[9].name}: ${ELEVEN[9].description}`, async () => {
    const none = await open("x");
    evalRaw(none, "(tab-prev)"); expect(current(none)).toBe("test"); // no tab: nothing happens
    fixture!.dispose();
    const ed = await open("x");
    evalRaw(ed, '(tab-new "b")'); evalRaw(ed, '(tab-new "c")'); evalRaw(ed, '(tab-new "d")');
    evalRaw(ed, "(tab-next)"); expect(current(ed)).toBe("b");
    evalRaw(ed, "(tab-prev)"); expect(current(ed)).toBe("d"); // before the first tab, the last
    evalRaw(ed, "(tab-prev)"); expect(current(ed)).toBe("c"); // the tab before the current one
  });

  test(`S-6 ${ELEVEN[10].name}: ${ELEVEN[10].description}`, async () => {
    const none = await open("x");
    expect(evalRaw(none, "(yank-pop)")).toBe(""); // nothing was pasted
    expect(text(none)).toBe("x");
    fixture!.dispose();
    const ed = await open("one\ntwo\nthree\nfour"); // the keys: three lines yanked, the last one pasted
    for (const key of ["y", "y", "j", "y", "y", "j", "y", "y", "p"]) await ed.handleKey(key);
    expect(text(ed)).toBe("one\ntwo\nthree\nthree\nfour");
    expect(evalRaw(ed, "(yank-pop)")).toBe("two\n");
    expect(text(ed)).toBe("one\ntwo\nthree\ntwo\nfour"); // the text pasted last is replaced by the entry before it in the ring
    expect(evalRaw(ed, "(yank-pop)")).toBe("one\n");
    expect(text(ed)).toBe("one\ntwo\nthree\none\nfour");
    expect(evalRaw(ed, "(yank-pop)")).toBe("three\n"); // around the ring: the entry pasted at first
    expect(text(ed)).toBe("one\ntwo\nthree\nthree\nfour");
    evalRaw(ed, "(buffer-set-read-only t)");
    expect(evalRaw(ed, "(yank-pop)")).toMatch(/^ERROR/); // a read-only buffer refuses
    expect(text(ed)).toBe("one\ntwo\nthree\nthree\nfour");
    evalRaw(ed, "(buffer-set-read-only nil)");
    expect(String(evalRaw(ed, "(yank-pop 1)"))).toMatch(/^ERROR/);
  });
});

describe("SPEC-429 S-7: the other readers of the table, for each of the eleven", () => {
  test("S-7 documentation, the page, describe-key-data, describe-mode-data, documentation-get, documentation-search, documentation-by-category, documentation-list; and the page of the current mode shows it beside the key", async () => {
    const fixture = await createEditorFixture({ initialContent: "" });
    try {
      const ed = fixture.editor;
      const modeBindings = (evalRaw(ed, '(hashmap-get (describe-mode-data "normal") "bindings")') as string[][]);
      for (const { name, key, category, description } of ELEVEN) {
        expect({ name, key, bound: table(ed, true).find((entry) => entry.name === name)?.bindings.includes(key) }).toEqual({ name, key, bound: true });
        expect({ name, documentation: evalRaw(ed, `(documentation '${name})`) }).toEqual({ name, documentation: description });
        expect({ name, page: evalRaw(ed, `(hashmap-get (describe-function-data "${name}") "docstring")`) }).toEqual({ name, page: description });
        const byKey = evalRaw(ed, `(describe-key-data "${key}" "normal")`) as { command: string; docstring: string };
        expect({ name, key, command: byKey?.command }).toEqual({ name, key, command: `(${name})` });
        expect({ name, key, docstring: byKey?.docstring }).toEqual({ name, key, docstring: description });
        const inMode = modeBindings.filter(([k, command]) => k === key && command === `(${name})`);
        expect({ name, key, docstrings: [...new Set(inMode.map(([, , , docstring]) => docstring))], count: inMode.length }).toEqual({ name, key, docstrings: [description], count: inMode.length });
        expect(inMode.length > 0).toBe(true);
        expect({ name, get: String(evalRaw(ed, `(documentation-get "${name}")`)).includes(description) }).toEqual({ name, get: true });
        const bySearch = evalRaw(ed, `(documentation-search "${name}")`) as string[][];
        expect({ name, search: bySearch.some(([n]) => n === name) }).toEqual({ name, search: true });
        const byCategory = evalRaw(ed, `(documentation-by-category "${category}")`) as string[][];
        expect({ name, byCategory: byCategory.some(([n]) => n === name) }).toEqual({ name, byCategory: true });
        const listed = evalRaw(ed, "(documentation-list)") as string[][];
        expect({ name, listed: listed.some(([n]) => n === name) }).toEqual({ name, listed: true });
      }
      expect(modeBindings.length).toBeGreaterThan(0);
      // the page of the current mode: the description beside each key of the eleven (the one delta of the
      // pages that the tests of #424, #425 and #428 compare with the record of main)
      evalRaw(ed, '(progn (editor/commands/describe/describe-mode) (buffer-switch "*Help*"))');
      const page = (executeTlisp(ed, "(buffer-text)") as { value?: unknown }).value as string;
      expect(KEYS_OF_429.filter(([key, name]) => !page.split("\n").includes(`${key}  →  [(${name})]  ; ${descriptionOf(name)}`)).map(([, name]) => name)).toEqual([]);
    } finally { fixture.dispose(); }
  }, 60_000);
});

describe("SPEC-429 S-8: by the keys", () => {
  let fixture: EditorFixture | undefined;
  afterEach(() => { fixture?.dispose(); fixture = undefined; });
  const open = async (): Promise<Editor> => { fixture = await createEditorFixture({ initialContent: "one" }); return fixture.editor; };

  test("S-8 SPC ; then undo: a row of the prompt of M-x holds [u] and the description of undo", async () => {
    const ed = await open();
    for (const key of [" ", ";"]) await ed.handleKey(key);
    expect(ed.getState().minibufferView?.prompt).toBe("M-x ");
    for (const ch of "undo") await ed.handleKey(ch);
    const description = descriptionOf("undo");
    expect(description.length).toBeGreaterThan(0); // the witness: an empty description is in every row
    const shown = rows(ed).filter((row) => row.includes("undo"));
    expect(shown.filter((row) => row.includes("[u] ")).map((row) => row.includes(description))).toEqual([true]);
  }, 30_000);

  test("S-8 SPC h f, undo, Enter: the *Help* buffer shows the description and does not say that there is no documentation", async () => {
    const ed = await open();
    for (const key of [" ", "h", "f"]) await ed.handleKey(key);
    for (const ch of "undo") await ed.handleKey(ch);
    await ed.handleKey("\r");
    expect(evalRaw(ed, "(buffer-current)")).toBe("*Help*");
    const page = executeTlisp(ed, '(buffer-text)') as { value?: unknown };
    const pageText = String(page.value);
    expect(pageText.includes(descriptionOf("undo"))).toBe(true);
    expect(pageText.includes(NONE)).toBe(false);
  }, 30_000);

  test("the limit of the cache of M-x: a function defined again after the prompt was opened keeps the line of the cache in the prompt (until a module is registered), while the list read again and its page show its new docstring", async () => {
    const ed = await open();
    /** `SPC ;`, `undo`, the rows of the prompt that name undo, then Escape. */
    const promptOf = async (): Promise<string[]> => {
      for (const key of [" ", ";"]) await ed.handleKey(key);
      for (const ch of "undo") await ed.handleKey(ch);
      const found = rows(ed).filter((row) => row.includes("[u] "));
      await ed.handleKey("\x1b");
      expect(evalRaw(ed, "(editor-mode)")).toBe("normal");
      return found;
    };
    expect((await promptOf()).map((row) => row.includes(descriptionOf("undo")))).toEqual([true]);
    // a function of the user under the name of a command: its own docstring, in the list read again and on its page
    evalRaw(ed, '(defun undo () "the words of the user for undo" nil)');
    expect(evalRaw(ed, '(hashmap-get (car (filter (lambda (d) (string= (hashmap-get d "name") "undo")) (callable-command-details t))) "documentation")')).toBe("the words of the user for undo");
    expect(evalRaw(ed, '(hashmap-get (describe-function-data "undo") "docstring")')).toBe("the words of the user for undo");
    // the prompt of M-x is built from a snapshot of the list that is kept until a module loads (BUG-78)
    expect((await promptOf()).map((row) => row.includes(descriptionOf("undo")))).toEqual([true]);
    // the cache is dropped when a module is registered (the generation of the registry moves): the prompt shows the words of the user
    evalRaw(ed, "(defmodule zz-429-cache-429 (export zz-429-nothing) (defun zz-429-nothing () nil))");
    expect((await promptOf()).map((row) => row.includes("the words of the user for undo"))).toEqual([true]);
  }, 30_000);
});
