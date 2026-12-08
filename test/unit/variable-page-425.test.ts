/**
 * @file variable-page-425.test.ts
 * @description #425 / SPEC-425 (RFC-052, phase 2, section 6.3): the page of a variable. SPC h v opens its
 * prompt always (D1); a variable of a module has a page, with its docstring (D2); a long value is read
 * over several lines, and the key v puts it on one line and back (the decision of the user on how wide a
 * value is written).
 *
 * Three levels, each with its own proof:
 * 1. THE REAL PATH (V-1, V-6): the terminal client in a pseudo-terminal of 80 by 24, on a daemon of this
 *    process. `SPC h v`, then a name and Enter; then `v`, and `v` again.
 * 2. THE PRIMITIVES (V-3, V-4): the evaluator keeps the docstring of a defvar; `format-value`.
 * 3. THE PAGE AND THE KEY (V-2, V-5, V-6, V-7, V-8): in an editor with the real core bindings.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { testSocketPath } from "../fixtures/server-test-helpers.ts";
import { withoutDocstringsOf429 } from "../helpers/help-pages-429.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { spawn as spawnPty, type PTYHandle } from "../../src/core/pty.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";

const REPO = join(import.meta.dir, "../..");
const D = "editor/commands/describe";
const PAGES_OF_MAIN = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/help-424/pages-of-main.json"), "utf8")) as Record<string, string>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until PREDICATE holds, for at most DEADLINE_MS; reject with WHAT otherwise. */
const waitFor = async (predicate: () => boolean | Promise<boolean>, what: string, deadlineMs: number): Promise<void> => {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
};

/** A T-Lisp form evaluated as a program evaluates it: in the global scope. Its answer as a plain value, or `ERROR …`. */
const ev = (ed: Editor, form: string): unknown => {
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
/** The state of the editor a call must not change. */
const state = (ed: Editor): unknown => ev(ed, "(list (buffer-current) (editor-mode) (cursor-line) (cursor-column) (buffer-list) (buffer-text) (buffer-faces))");
/** An editor with the real core bindings, on a small buffer. */
const open = async (): Promise<EditorFixture> => createEditorFixture({ initialContent: "one\ntwo\nthree\n", bufferName: "a.txt" });
/** The lines of the *Help* buffer. */
const helpLines = (ed: Editor): string[] => String(ev(ed, '(progn (buffer-switch "*Help*") (buffer-text))')).split("\n");
/** The text of a page with the folder of the repository replaced by `<repo>` and the line a Source
 *  section names in describe.tlisp made anonymous (the two files of this change move its lines). */
const normal = (text: string): string => text.split(REPO).join("<repo>").replace(/describe\.tlisp:\d+/g, "describe.tlisp:<line>");
/** The page a call shows. The call must answer as a page does (`*Help*`, or `helpgrep` for helpgrep):
 *  a call that fails is not compared with the text of the page before it. */
const page = (ed: Editor, call: string): string => {
  const answer = ev(ed, call);
  expect({ call, answer }).toEqual({ call, answer: call.includes("helpgrep-run") ? "helpgrep" : "*Help*" });
  return normal(helpLines(ed).join("\n"));
};
const MAIN_PAGE = (label: string): string => normal(PAGES_OF_MAIN[label]!);
/** A page of the mode `normal` without the docstring in the entries of the keys `SPC h A` and `C-h A`,
 *  which SPEC-424 made show the docstring of the command where main showed none. */
/** The lines of a page of the mode `normal` without the docstring in the entries of the keys `SPC h A`
 *  and `C-h A`, which SPEC-424 made show the docstring of the command where main showed none. The
 *  lines are named exactly: on a page of this code (`documented`) the entry and the line of its
 *  docstring; on the record of main the entry alone. Any other text is not a page this test knows. */
const withoutDocstringsOfSpchA = (lines: string[], documented: boolean): string[] => {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const key = line.startsWith("SPC h A  →  ") ? "SPC h A" : line.startsWith("C-h A  →  ") ? "C-h A" : undefined;
    if (key === undefined) { out.push(line); continue; }
    const bare = `${key}  →  [(apropos-documentation)]`;
    if (!documented) { expect({ key, line }).toEqual({ key, line: bare }); out.push(bare); continue; }
    expect({ key, line, next: lines[i + 1] }).toEqual({ key, line: `${bare}  ; Prompt for a regex and list functions whose docstrings match in *Help*.`, next: "Searches docstring BODIES. M-x discoverable via this docstring." });
    out.push(bare);
    i++;
  }
  return out;
};
const press = async (ed: Editor, ...keys: string[]): Promise<void> => { for (const key of keys) await ed.handleKey(key); };
/** Six names whose list does not fit a window of 80 cells: 111 cells on one line. */
const SIX = ['"first-long-name"', '"second-long-name"', '"third-long-name"', '"fourth-long-name"', '"fifth-long-name"', '"sixth-long-name"'];
const SIX_ONE_LINE = `(${SIX.join(" ")})`;
const SIX_BROKEN = ['("first-long-name"', ' "second-long-name"', ' "third-long-name"', ' "fourth-long-name"', ' "fifth-long-name"', ' "sixth-long-name")'];
/** The lines of the value on the page of `zz-v425-list`: the page has its title on line 0, an empty line 1, the value from line 2. */
const sixLinesOf = (lines: string[]): string[] => [lines[2]!.slice("zz-v425-list is ".length), ...lines.slice(3, 8)];

describe("SPEC-425 V-4: format-value writes a value on one line, or broken where the width ends", () => {
  test("V-4 on one line when it fits: a list, a hashmap, a string with its quotes, a number, t, nil, a function", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      expect(ev(ed, "(format-value (list 1 2 3) 80)")).toBe("(1 2 3)");
      expect(ev(ed, "(format-value (list) 80)")).toBe("()");
      expect(ev(ed, '(format-value (hashmap "a" 1 "b" (list 2 3)) 80)')).toBe('{"a" 1 "b" (2 3)}');
      expect(ev(ed, "(format-value (hashmap) 80)")).toBe("{}");
      expect(ev(ed, `'(format-value "a \\"quoted\\" word" 80)`.slice(1))).toBe('"a \\"quoted\\" word"');
      expect(ev(ed, `'(format-value "two\\nlines\\tand a backslash \\\\" 80)`.slice(1))).toBe('"two\\nlines\\tand a backslash \\\\"');
      expect(ev(ed, "(format-value 42 80)")).toBe("42");
      expect(ev(ed, "(format-value -1.5 80)")).toBe("-1.5");
      expect(ev(ed, "(format-value t 80)")).toBe("t");
      expect(ev(ed, "(format-value nil 80)")).toBe("nil");
      executeTlisp(ed, "(defun zz-v425-fn (x) x)");
      expect(ev(ed, "(format-value (car (list zz-v425-fn)) 80)")).toBe("#<function zz-v425-fn>");
      expect(ev(ed, "(format-value (lambda (x) x) 80)")).toBe("#<function anonymous>");
      // a symbol is written as its name, alone and in a list, and is never broken
      expect(ev(ed, "(format-value 'zz-v425-symbol 80)")).toBe("zz-v425-symbol");
      expect(ev(ed, "(format-value (list 'a 'b) 80)")).toBe("(a b)");
      expect(ev(ed, "(format-value 'hello 3)")).toBe("hello");
      // the kinds no form of the language makes here: the primitive is called with the values themselves
      const format = (ed.getInterpreter().builtinsEnv.lookup("format-value") as unknown as { value: (args: TLispValue[]) => { right?: { value?: unknown } } }).value;
      const word = (value: TLispValue): unknown => format([value, { type: "number", value: 0 } as TLispValue]).right?.value;
      expect(word({ type: "boolean", value: false } as TLispValue)).toBe("nil"); // a boolean that is false is nil
      expect(word({ type: "macro", value: { name: "zz-v425-macro" } } as unknown as TLispValue)).toBe("#<function zz-v425-macro>");
      expect(word({ type: "macro", value: {} } as unknown as TLispValue)).toBe("#<function anonymous>");
      expect(word({ type: "promise", value: undefined } as unknown as TLispValue)).toBe("#<promise>");
    } finally { fixture.dispose(); }
  });

  test("V-4 the width nil, or 0, writes one line however long", async () => {
    const fixture = await open();
    try {
      expect(ev(fixture.editor, `(format-value (list ${SIX.join(" ")}) nil)`)).toBe(SIX_ONE_LINE);
      expect(ev(fixture.editor, `(format-value (list ${SIX.join(" ")}) 0)`)).toBe(SIX_ONE_LINE);
    } finally { fixture.dispose(); }
  });

  test("V-4 a list that does not fit is broken before each element; an element sits one cell right of the bracket", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // 111 cells on one line; in 40 cells it is six lines, and the last closes the list
      expect(ev(ed, `(format-value (list ${SIX.join(" ")}) 40)`)).toBe(SIX_BROKEN.join("\n"));
      // the edge: as many cells as the one line has is one line; one cell less breaks it
      expect(ev(ed, `(format-value (list ${SIX.join(" ")}) ${SIX_ONE_LINE.length})`)).toBe(SIX_ONE_LINE);
      expect(ev(ed, `(format-value (list ${SIX.join(" ")}) ${SIX_ONE_LINE.length - 1})`)).toBe(SIX_BROKEN.join("\n"));
      // a word is never broken: a string longer than the width stays on its line
      expect(ev(ed, '(format-value (list "a-word-of-ten") 3)')).toBe('("a-word-of-ten"\n)'); // the word, then its bracket below
    } finally { fixture.dispose(); }
  });

  test("V-4 an element that does not fit is broken the same way, one cell further right", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // 35 cells on one line; in 20 cells the hashmap is broken, and its list stays on one line
      expect(ev(ed, '(format-value (hashmap "a-long-key" 1 "b-long-key" (list 1 2)) 20)')).toBe('{"a-long-key"\n 1\n "b-long-key"\n (1 2)}');
      expect(ev(ed, '(format-value (list (list "aa" "bb") (list "cc" "dd")) 9)')).toBe('(("aa"\n  "bb")\n ("cc"\n  "dd"))');
    } finally { fixture.dispose(); }
  });

  test("V-4 at a nested level the edge is the same: a collection that fits exactly is one line; an empty collection is always written", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // 12 cells on one line; in 9 the list is broken, and its first element, 9 cells from its bracket, stays whole
      expect(ev(ed, "(format-value (list (list 11 2 3) 0) 9)")).toBe("((11 2 3)\n 0)");
      expect(ev(ed, "(format-value (list (list 11 2 3) 0) 8)")).toBe("((11 2 3)\n 0)".replace("((11 2 3)", "((11\n  2\n  3)"));
      // a hashmap inside: 11 cells on one line; in 8 it is broken and the hashmap stays whole
      expect(ev(ed, '(format-value (list (hashmap "a" 1) 0) 8)')).toBe('({"a" 1}\n 0)');
      // an empty collection cannot be broken, whatever the width
      expect(ev(ed, "(format-value (list) 1)")).toBe("()");
      expect(ev(ed, "(format-value (hashmap) 1)")).toBe("{}");
      expect(ev(ed, "(format-value (list (list) (list)) 3)")).toBe("(()\n ()\n)"); // each closing bracket has its own row
    } finally { fixture.dispose(); }
  });

  test("V-4 a closing bracket never crosses the edge: it has a row of its own, under the opening bracket, when the last row is full", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // the nested list fits six cells with its indentation; the bracket of the outer list does not fit after it
      expect(ev(ed, "(format-value (list 0 (list 1 2)) 6)")).toBe("(0\n (1 2)\n)");
      // a last element that fills the row: the bracket goes below it
      expect(ev(ed, "(format-value (list 0 1234) 5)")).toBe("(0\n 1234\n)");
      // the same for a hashmap
      expect(ev(ed, '(format-value (hashmap "a" (list 1 2)) 6)')).toBe('{"a"\n (1 2)\n}');
      // when the last row has room, the bracket stays on it
      expect(ev(ed, "(format-value (list 0 (list 1 2)) 7)")).toBe("(0\n (1 2))");
      // and several brackets that would not fit: a row each, under their own opening brackets
      expect(ev(ed, "(format-value (list (list 0 (list 1 2))) 6)")).toBe(["((0", "  (1", "   2))", ")"].join("\n")); // one cell further right at each level, and the bracket of the outer list below
      // a nested collection of one element: its one row begins one cell in, and its bracket is counted from there
      expect(ev(ed, "(format-value (list (list 123)) 5)")).toBe("((123\n ))");
      expect(ev(ed, "(format-value (list 0 (list 123)) 5)")).toBe("(0\n (123\n ))");
      // two levels in: each row of five cells or less
      expect(ev(ed, "(format-value (list (list (list 12))) 5)")).toBe("(((12\n  )))");
      // a string, and an empty collection, as the single element
      expect(ev(ed, '(format-value (list (list "a")) 5)')).toBe("((\"a\"\n ))");
      expect(ev(ed, "(format-value (list (list (list))) 4)")).toBe("((()\n ))");
    } finally { fixture.dispose(); }
  });

  test("V-4 at most 50 elements are written, then one part says how many are left out; nesting goes to 20 levels", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      const sixty = Array.from({ length: 60 }, (_, i) => i + 1).join(" ");
      const oneLine = String(ev(ed, `(format-value (list ${sixty}) nil)`));
      expect(oneLine).toBe("(" + Array.from({ length: 50 }, (_, i) => i + 1).join(" ") + " ... 10 more)");
      const broken = String(ev(ed, `(format-value (list ${sixty}) 5)`)).split("\n");
      expect(broken).toHaveLength(52);
      expect(broken[0]).toBe("(1");
      expect(broken[49]).toBe(" 50");
      expect(broken[50]).toBe(" ... 10 more"); // the marker itself is longer than the width: a word
      expect(broken[51]).toBe(")");
      // a hashmap counts its keys and its values: 40 pairs are 80 parts
      const pairs = Array.from({ length: 40 }, (_, i) => `"k${i}" ${i}`).join(" ");
      expect(ev(ed, `(format-value (hashmap ${pairs}) nil)`)).toBe("{" + Array.from({ length: 25 }, (_, i) => `"k${i}" ${i}`).join(" ") + " ... 30 more}");
      // 20 levels are written; a collection at the twenty-first is written as ...
      const deep = "(list 1 ".repeat(20) + "1" + ")".repeat(20);
      expect(ev(ed, `(format-value ${deep} nil)`)).toBe("(1 ".repeat(19) + "(1 1)" + ")".repeat(19));
      const deeper = "(list 1 ".repeat(21) + "1" + ")".repeat(21);
      expect(ev(ed, `(format-value ${deeper} nil)`)).toBe("(1 ".repeat(19) + "(1 ...)" + ")".repeat(19));
    } finally { fixture.dispose(); }
  });

  test("V-4 a hashmap is not read past its twenty-fifth pair: the limit is read after a pair is kept and before the next is fetched", async () => {
    const fixture = await open();
    try {
      /** A hashmap that counts the pairs the formatter reads. */
      class Counting extends Map<string, TLispValue> {
        fetched = 0;
        *[Symbol.iterator](): MapIterator<[string, TLispValue]> {
          for (const pair of super[Symbol.iterator]()) { this.fetched++; yield pair; }
        }
      }
      const format = (fixture.editor.getInterpreter().builtinsEnv.lookup("format-value") as unknown as { value: (args: TLispValue[]) => { right?: { value?: unknown } } }).value;
      const hashmap = new Counting(Array.from({ length: 80 }, (_, i) => [`key-${i}`, { type: "number", value: i } as TLispValue]));
      const answer = format([{ type: "hashmap", value: hashmap } as TLispValue, { type: "number", value: 0 } as TLispValue]);
      expect({ fetched: hashmap.fetched, tail: String(answer.right?.value).endsWith('"key-24" 24 ... 110 more}') }).toEqual({ fetched: 25, tail: true });
    } finally { fixture.dispose(); }
  });

  test("V-4 a width that is neither a number nor nil is an error; so is a call without a value or with two widths", async () => {
    const fixture = await open();
    try {
      expect(ev(fixture.editor, "(format-value (list 1) 10)")).toBe("(1)"); // the same call with a width answers
      for (const form of ['(format-value (list 1) "wide")', "(format-value)", "(format-value (list 1) 10 20)"]) {
        expect(String(ev(fixture.editor, form)).startsWith("ERROR")).toBe(true);
      }
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-425 V-3: a defvar keeps its docstring beside its value", () => {
  test("V-3 the page shows the docstring of the defvar under the value; a defvar with a new docstring replaces it, one without keeps it", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, '(defvar zz-v425-doc 1 "The first docstring.")');
      expect(ev(ed, '(hashmap-get (describe-variable-data "zz-v425-doc") "docstring")')).toBe("The first docstring.");
      expect(String(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-doc\")")).endsWith("\nDocumentation:\nThe first docstring.")).toBe(true);
      executeTlisp(ed, "(defvar zz-v425-doc 2)"); // no docstring: the first one stays
      expect(ev(ed, '(hashmap-get (describe-variable-data "zz-v425-doc") "docstring")')).toBe("The first docstring.");
      expect(ev(ed, '(hashmap-get (describe-variable-data "zz-v425-doc") "value")')).toBe(2);
      executeTlisp(ed, '(defvar zz-v425-doc 3 "The second docstring.")');
      expect(ev(ed, '(hashmap-get (describe-variable-data "zz-v425-doc") "docstring")')).toBe("The second docstring.");
      executeTlisp(ed, "(defvar zz-v425-nodoc 1)"); // a variable without one has no docstring on its page
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-nodoc\")")).toBe("Variable: zz-v425-nodoc\n\nzz-v425-nodoc is 1\n");
    } finally { fixture.dispose(); }
  });

  test("V-3 the third argument is a string as written: any other form is an error and defines nothing", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      for (const form of ["(defvar zz-v425-bad 1 :keyword)", "(defvar zz-v425-bad 1 42)", '(defvar zz-v425-bad 1 (concat "a" "b"))', "(defvar zz-v425-bad)"]) {
        expect({ form, answer: String(ev(ed, form)).startsWith("ERROR") }).toEqual({ form, answer: true });
      }
      expect(ev(ed, '(describe-variable-data "zz-v425-bad")')).toEqual({ name: "zz-v425-bad", bound: null });
      expect(ev(ed, '(defvar zz-v425-ok 1 "doc")')).toBe(1);
    } finally { fixture.dispose(); }
  });

  test("V-3 every defvar with a docstring in a loaded module of the core: the environment of its module keeps that text", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      const registry = ed.getInterpreter().moduleRegistry as { listModules(): { name: string; env: { bindings: Map<string, unknown>; variableDocstrings?: Map<string, string> }; sourcePath: string }[] };
      const CORE = join(REPO, "src/tlisp/core");
      const files = readdirSync(CORE, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tlisp"));
      /** The (name, text or nil) of every defvar of a file: its third argument when it is a string. */
      const defvarsOf = (file: string): [string, string | null][] => {
        const text = readFileSync(join(CORE, file), "utf8");
        const out: [string, string | null][] = [];
        // a loop of exec, not matchAll: the matches of matchAll carry no index here
        const pattern = /\(defvar\s+/g;
        for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
          // the arguments of the form, each as written: what sits at depth one between two spaces
          const args: string[] = [];
          let arg = "";
          let depth = 1;
          for (let i = m.index + m[0].length; i < text.length && depth > 0; i++) {
            const c = text[i]!;
            if (c === ";") { while (i < text.length && text[i] !== "\n") i++; continue; } // a comment
            if (c === '"') {
              const from = i;
              for (i++; i < text.length; i++) { if (text[i] === "\\") i++; else if (text[i] === '"') break; }
              arg += text.slice(from, i + 1);
              continue;
            }
            if (c === "(") depth++;
            if (c === ")") { depth--; if (depth > 0) arg += c; continue; }
            if (depth === 1 && /\s/.test(c)) { if (arg) args.push(arg); arg = ""; continue; }
            arg += c;
          }
          if (arg) args.push(arg);
          out.push([args[0]!, args.length >= 3 && args[2]!.startsWith('"') ? args[2]! : null]);
        }
        return out;
      };
      let checked = 0;
      let withDoc = 0;
      const wrong: string[] = [];
      for (const record of registry.listModules()) {
        const file = files.find((f) => record.sourcePath.endsWith(f.split("/").slice(-2).join("/")));
        if (!file) continue;
        for (const [name, literal] of defvarsOf(file)) {
          // every defvar of the file of a loaded module is defined there (212 of 212 on the day of the build)
          expect({ module: record.name, name, bound: record.env.bindings.has(name) }).toEqual({ module: record.name, name, bound: true });
          checked++;
          if (literal === null) continue; // a defvar of two arguments has no docstring to hold
          withDoc++;
          // what the literal says: read by the parser of T-Lisp itself (its escapes, and the liberty of
          // a quote inside a docstring), and by no other step of the evaluator
          const parsed = (ed.getInterpreter() as unknown as { parser: { parse(text: string): unknown } }).parser.parse(literal) as { _tag: string; right?: { type: string; value?: unknown } };
          expect({ literal, read: parsed._tag === "Right" && parsed.right?.type === "string" }).toEqual({ literal, read: true });
          const expected = parsed.right?.value;
          if (record.env.variableDocstrings?.get(name) !== expected) wrong.push(`${record.name}:${name}`);
        }
      }
      expect(checked).toBeGreaterThan(100); // 212 on the day of the build: every defvar in the file of a loaded module
      expect(withDoc).toBeGreaterThan(100); // 146 on that day: every one of them that has a docstring
      expect(wrong).toEqual([]);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-425 V-2: a variable of a module has a page (D2)", () => {
  test("V-2 help-buffer-name: bound, its value, its docstring and the module that defines it; the page shows them", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      expect(ev(ed, '(describe-variable-data "help-buffer-name")')).toEqual({ name: "help-buffer-name", bound: "t", value: "*Help*", docstring: expect.stringContaining("Name of the reusable help buffer"), module: "editor/commands/describe" });
      const text = String(ev(ed, '(editor/commands/describe/help-variable-text "help-buffer-name")'));
      expect(text.startsWith("Variable: help-buffer-name\n\nhelp-buffer-name is \"*Help*\"\n\nDocumentation:\n")).toBe(true);
      expect(text).toContain("\nFrom module: editor/commands/describe\n");
      expect(ev(ed, "(member \"help-buffer-name\" (describe-variables-list))") !== null).toBe(true);
      expect(ev(ed, `(${D}/describe-variable "help-buffer-name")`)).toBe("*Help*");
    } finally { fixture.dispose(); }
  });

  test("V-2 a global variable keeps its page; a name neither a module nor the global environment defines is not defined, as before", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, "(defvar zz-v425-global 42)");
      expect(ev(ed, '(describe-variable-data "zz-v425-global")')).toEqual({ name: "zz-v425-global", bound: "t", value: 42 });
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-global\")")).toBe("Variable: zz-v425-global\n\nzz-v425-global is 42\n");
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-nowhere\")")).toBe("Variable: zz-v425-nowhere\n\nzz-v425-nowhere is not defined.");
      expect(ev(ed, "(member \"zz-v425-nowhere\" (describe-variables-list))")).toBe(null);
    } finally { fixture.dispose(); }
  });

  test("V-2 a module that failed to load is not a loaded module: its variables have no page and are not in the list; it makes no other page ambiguous", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // the module defines two variables and then fails on a function that does not exist
      expect(String(ev(ed, '(defmodule zz-v425/failed (defvar zz-v425-failed-var 1 "Defined before the failure.") (defvar zz-v425-shared "from the failed one") (zz-v425-not-a-function))')).startsWith("ERROR")).toBe(true);
      const states = (ed.getInterpreter().moduleRegistry as unknown as { listModules(): { name: string; state: string }[] }).listModules();
      expect(states.find((m) => m.name === "zz-v425/failed")?.state).toBe("failed");
      expect(ev(ed, '(describe-variable-data "zz-v425-failed-var")')).toEqual({ name: "zz-v425-failed-var", bound: null });
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-failed-var\")")).toBe("Variable: zz-v425-failed-var\n\nzz-v425-failed-var is not defined.");
      expect(ev(ed, "(member \"zz-v425-failed-var\" (describe-variables-list))")).toBe(null);
      // a loaded module that defines a name the failed module defined too is the one module
      executeTlisp(ed, '(defmodule zz-v425/loaded (defvar zz-v425-shared "from the loaded one" "The doc of the loaded one."))');
      expect(ev(ed, '(describe-variable-data "zz-v425-shared")')).toEqual({ name: "zz-v425-shared", bound: "t", value: "from the loaded one", docstring: "The doc of the loaded one.", module: "zz-v425/loaded" });
    } finally { fixture.dispose(); }
  });

  test("V-2 a name that an environment above the global one defines (a builtin) keeps its value on its page", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      const data = ev(ed, '(describe-variable-data "+")') as Record<string, unknown>;
      expect({ bound: data["bound"], isFunction: typeof data["value"] === "function" || (data["value"] as { type?: string } | null)?.type === "function" }).toEqual({ bound: "t", isFunction: true });
      const page = String(ev(ed, "(editor/commands/describe/help-variable-text \"+\")"));
      expect(page.startsWith("Variable: +\n\n+ is #<function +>\n")).toBe(true);
      // and the global environment owns what it defines: a defvar of the user shadows nothing and is read there
      executeTlisp(ed, '(defvar zz-v425-shadow 7 "The doc of the user.")');
      expect(ev(ed, '(hashmap-get (describe-variable-data "zz-v425-shadow") "docstring")')).toBe("The doc of the user.");
    } finally { fixture.dispose(); }
  });

  test("V-2 two modules that define the same name: the page lists them and nothing else; the list of the prompt holds the name once", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, '(defmodule zz-v425/one (export zz-v425-one-get) (defvar zz-v425-shared "from one" "The doc of one.") (defun zz-v425-one-get () zz-v425-shared))');
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-shared\")")).toContain('zz-v425-shared is "from one"');
      executeTlisp(ed, '(defmodule zz-v425/two (export zz-v425-two-get) (defvar zz-v425-shared "from two" "The doc of two.") (defun zz-v425-two-get () zz-v425-shared))');
      expect(ev(ed, "(editor/commands/describe/help-variable-text \"zz-v425-shared\")")).toBe("Variable: zz-v425-shared\n\nzz-v425-shared is defined by more than one loaded module:\n  [zz-v425/one]\n  [zz-v425/two]");
      expect(ev(ed, '(describe-variable-data "zz-v425-shared")')).toEqual({ name: "zz-v425-shared", bound: "t", modules: ["zz-v425/one", "zz-v425/two"] });
      expect((ev(ed, "(describe-variables-list)") as string[]).filter((n) => n === "zz-v425-shared")).toEqual(["zz-v425-shared"]);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-425 V-1: the prompt opens always (D1)", () => {
  test("V-1 SPC h v opens the prompt; every name of the list is a candidate of the table", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      const names = ev(ed, "(describe-variables-list)") as string[];
      const candidates = ev(ed, "(editor/commands/describe/describe-variable-table \"\" \"\")") as { value: string; display: string; annotation: string; metadata?: unknown }[];
      expect(names.length).toBeGreaterThan(200); // the names of the loaded modules are there
      const candidateList = (): unknown[] => {
        const list = ev(ed, "(editor/commands/describe/describe-variable-table \"\" \"\")") as { value: string; display: string; annotation: string; metadata?: unknown }[];
        return list.map((c) => ({ value: c.value, display: c.display, annotation: c.annotation, metadata: c.metadata }));
      };
      const candidatesOf = (): unknown[] => (ev(ed, "(describe-variables-list)") as string[]).map((name) => ({ value: name, display: name, annotation: "", metadata: {} }));
      expect(candidateList()).toEqual(candidatesOf()); // every candidate, with every field
      executeTlisp(ed, "(defvar zz-v425-global 42)"); // and with a global variable of the user too
      expect(candidateList()).toEqual(candidatesOf()); // and with a global variable of the user too
      await press(ed, " ", "h", "v");
      expect(ev(ed, "(list (editor-mode) (minibuffer-active))")).toEqual(["mx", true]);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-425 V-5 and V-6: the page writes the value where the window ends, and v puts it on one line and back", () => {
  const withList = async (): Promise<EditorFixture> => {
    const fixture = await open();
    executeTlisp(fixture.editor, `(defvar zz-v425-list (list ${SIX.join(" ")}) "Six long names.")`);
    return fixture;
  };

  test("V-5 window-text-width: the cells of a row of text in the current window, less its gutter", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      expect(ev(ed, "(window-width (window-current))")).toBe(80);
      expect(ev(ed, "(window-text-width)")).toBe(76); // 80 less the gutter of 4 cells the fixture shows
      expect(ev(ed, "(- (window-text-width) (window-width (window-current)))")).toBe(-4);
    } finally { fixture.dispose(); }
  });

  test("V-5 a list of six names is six lines in a window of 80 cells", async () => {
    const fixture = await withList();
    try {
      executeTlisp(fixture.editor, `(${D}/describe-variable "zz-v425-list")`);
      const lines = helpLines(fixture.editor);
      expect(lines[0]).toBe("Variable: zz-v425-list");
      expect(lines[1]).toBe("");
      expect(lines[2]).toBe(`zz-v425-list is ("first-long-name"`);
      expect(lines.slice(3, 8)).toEqual(SIX_BROKEN.slice(1));
      expect(lines[8]).toBe("");
      expect(lines[9]).toBe("Documentation:");
      expect(lines[10]).toBe("Six long names.");
    } finally { fixture.dispose(); }
  });

  test("V-5 the edge of the window: a value as wide as the row is on the line of its name; one element more is broken", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // the name `zz-edge` and " is " take 11 cells: the value has 76 - 11 = 65 cells on the line of
      // its name; a list of N one-letter strings is 4N + 1 cells on one line: 16 fit (65), 17 do not (69)
      const show = (n: number): string[] => {
        executeTlisp(ed, `(defvar zz-edge (list ${Array(n).fill('"a"').join(" ")}))`);
        executeTlisp(ed, `(${D}/describe-variable "zz-edge")`);
        return helpLines(ed);
      };
      expect(show(16)[2]).toBe(`zz-edge is (${Array(16).fill('"a"').join(" ")})`);
      const lines = show(17);
      expect(lines[2]).toBe('zz-edge is ("a"');
      expect(lines.slice(3, 19)).toEqual(Array(16).fill(' "a"').map((s, i) => (i === 15 ? ' "a")' : s)));
    } finally { fixture.dispose(); }
  });

  test("V-5 the gutter is that of the help page, not of the buffer the page is opened from; a page of a thousand lines and more has a wider one", async () => {
    // a buffer of 1200 lines: its gutter has 6 cells (a number of four digits); the page shown in its
    // place has 4
    const fixture = await createEditorFixture({ initialContent: Array.from({ length: 1200 }, () => "line").join("\n"), bufferName: "long.txt" });
    try {
      const ed = fixture.editor;
      expect(ev(ed, "(window-text-width)")).toBe(74); // the buffer shown: 80 less 6
      expect(ev(ed, "(window-text-width 1)")).toBe(76); // a page of few lines: 80 less 4
      expect(ev(ed, "(window-text-width 1100)")).toBe(74); // a page of a thousand lines and more: 80 less 6
      expect(String(ev(ed, '(window-text-width "x")')).startsWith("ERROR")).toBe(true);
      const edge = (docstring: string, n: number): string[] => {
        executeTlisp(ed, `(defvar zz-edge (list ${Array(n).fill('"a"').join(" ")}) ${docstring})`);
        executeTlisp(ed, `(${D}/describe-variable "zz-edge")`);
        return helpLines(ed);
      };
      const long = JSON.stringify(Array.from({ length: 1100 }, (_, i) => `line ${i + 1} of a long docstring`).join("\n"));
      // from the long buffer: the value has 76 - 11 = 65 cells on the line of its name, as from a short one
      expect(edge('"A short docstring."', 16)[2]).toBe(`zz-edge is (${Array(16).fill('"a"').join(" ")})`);
      expect(edge('"A short docstring."', 17).slice(2, 4)).toEqual(['zz-edge is ("a"', ' "a"']);
      // a page of 1100 lines and more: its gutter has 6 cells, so the value has 74 - 11 = 63: 16 do not fit, 15 do
      expect(edge(long, 16).slice(2, 4)).toEqual(['zz-edge is ("a"', ' "a"']);
      expect(edge(long, 15)[2]).toBe(`zz-edge is (${Array(15).fill('"a"').join(" ")})`);
      expect(helpLines(ed).length).toBeGreaterThan(1100);
      // and the state of the editor is not changed by the reading of the width
      expect(ev(ed, "(buffer-current)")).toBe("*Help*");
    } finally { fixture.dispose(); }
  });

  test("V-5 a page whose second writing crosses ten thousand lines is written a third time: the widths it asks for show it", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // every call of the primitive of the width is recorded with the number of lines it was asked about:
      // the primitive of the environment of the builtins is wrapped for this editor
      const asked: unknown[] = [];
      const builtins = ed.getInterpreter().builtinsEnv as unknown as { lookup(name: string): { value: (args: TLispValue[]) => unknown }; define(name: string, value: unknown): void };
      const original = builtins.lookup("window-text-width").value;
      builtins.define("window-text-width", { type: "function", value: (args: TLispValue[]) => { asked.push(args[0]?.value); return original(args); } });
      // A: a word of 63 cells, then a list of exactly 64 cells: on one line at 65, broken at 64
      const a = JSON.stringify("a".repeat(61));
      const b = `(list ${JSON.stringify("b".repeat(13))} ${JSON.stringify("b".repeat(13))} ${JSON.stringify("b".repeat(13))} ${JSON.stringify("b".repeat(12))})`;
      const doc = JSON.stringify(Array.from({ length: 9991 }, (_, i) => `d${i}`).join("\n"));
      executeTlisp(ed, `(defvar zz-edge (list ${a} ${b}) ${doc})`);
      const text = String(ev(ed, "(editor/commands/describe/help-variable-text \"zz-edge\")"));
      const lines = text.split("\n");
      // the first writing asks twice for a page of few lines (76 cells: for the page, then for its
      // width) and has 9998 lines
      // the second asks for those 9998 lines (a gutter of 5: 75 cells), breaks the list, and has ten thousand
      // the third asks for those ten thousand lines (74 cells) and changes nothing more: the page is stable
      expect({ asked, lines: lines.length, first: lines.slice(0, 7).map((l) => l.length) }).toEqual({
        asked: [1, 1, 9998, 10000, 10000],
        lines: 10000,
        first: [17, 0, 75, 17, 17, 17, 18], // the list of 64 is on four lines; the last has the two closing brackets
      });
    } finally { fixture.dispose(); }
  });

  test("V-6 a new page begins with its value broken, whatever the page before it did with v", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, `(defvar zz-v425-other (list ${SIX.join(" ").replaceAll("long", "other")}) "Six other names.")`);
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-list")`);
      await press(ed, "v"); // one line
      // another variable: its page begins broken
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-other")`);
      expect(helpLines(ed).slice(2, 8)).toEqual([`zz-v425-other is ("first-other-name"`, ' "second-other-name"', ' "third-other-name"', ' "fourth-other-name"', ' "fifth-other-name"', ' "sixth-other-name")']);
      // the same variable again: broken
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-list")`);
      expect(sixLinesOf(helpLines(ed))).toEqual(SIX_BROKEN);
      // and after a page come back by l was left on one line, a new page begins broken
      await press(ed, "v");
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-other")`);
      expect(helpLines(ed)[2]).toBe('zz-v425-other is ("first-other-name"');
      // the page come back by l is as it was left
      await press(ed, "l");
      expect(helpLines(ed)[2]).toBe(`zz-v425-list is ${SIX_ONE_LINE}`);
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(4);
    } finally { fixture.dispose(); }
  });

  test("V-5 a name of wide characters takes the cells it takes on the screen, not its characters", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // `zz-界界 is ` is 11 cells and 9 characters. A list of 17 one-letter strings is 69 cells: it
      // does not fit the 65 cells a row of 76 leaves, nor the 67 that nine characters suggest
      const name = "zz-界界";
      (ed.getInterpreter().globalEnv as unknown as { define(name: string, value: TLispValue): void }).define(name, { type: "list", value: Array.from({ length: 17 }, () => ({ type: "string", value: "a" }) as TLispValue) });
      expect(ev(ed, `(string-display-width (concat "${name}" " is "))`)).toBe(11);
      expect(ev(ed, `(length (concat "${name}" " is "))`)).toBe(9);
      executeTlisp(ed, `(${D}/describe-variable "${name}")`);
      const lines = helpLines(ed);
      expect(lines[2]).toBe(`${name} is ("a"`);
      expect(lines.slice(3, 19)).toEqual(Array(16).fill(' "a"').map((s, i) => (i === 15 ? ' "a")' : s)));
      // the writing again after the first measures the name too: a value of 66 cells (eleven one-letter
      // strings and one of eighteen letters) does not fit the 65 cells of the row; it would fit the 67
      // that nine characters suggest
      const of66: TLispValue = { type: "list", value: [...Array.from({ length: 11 }, () => ({ type: "string", value: "a" }) as TLispValue), { type: "string", value: "b".repeat(18) } as TLispValue] };
      const globalEnv = ed.getInterpreter().globalEnv as unknown as { define(name: string, value: TLispValue): void };
      globalEnv.define("zz-v425-of66", of66);
      expect(ev(ed, "(string-display-width (format-value zz-v425-of66 nil))")).toBe(66);
      globalEnv.define(name, of66);
      executeTlisp(ed, `(${D}/describe-variable "${name}")`);
      expect(helpLines(ed).slice(2, 5)).toEqual([`${name} is ("a"`, ' "a"', ' "a"']);
      // the same list under a name of two characters fits on one line: with its prefix of 6 cells it takes 75 of the 76
      (ed.getInterpreter().globalEnv as unknown as { define(name: string, value: TLispValue): void }).define("zz", { type: "list", value: Array.from({ length: 17 }, () => ({ type: "string", value: "a" }) as TLispValue) });
      executeTlisp(ed, `(${D}/describe-variable "zz")`);
      expect(helpLines(ed)[2]).toBe(`zz is (${Array(17).fill('"a"').join(" ")})`);
    } finally { fixture.dispose(); }
  });

  test("V-6 v puts the value on one line, and v again breaks it; the history does not grow", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-list")`);
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(1);
      await press(ed, "v");
      let lines = helpLines(ed);
      expect(lines[2]).toBe(`zz-v425-list is ${SIX_ONE_LINE}`);
      expect(lines[3]).toBe("");
      expect(lines[4]).toBe("Documentation:");
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(1);
      await press(ed, "v");
      lines = helpLines(ed);
      expect(sixLinesOf(lines)).toEqual(SIX_BROKEN);
      expect(lines[8]).toBe("");
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(1);
      // the page is still a page of the help
      expect(ev(ed, "(list (buffer-current) (editor-mode) (> (length (buffer-faces)) 0))")).toEqual(["*Help*", "normal", true]);
    } finally { fixture.dispose(); }
  });

  test("V-6 on another page v changes nothing and says so", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, `(${D}/describe-function "help-follow")`);
      const before = helpLines(ed).join("\n");
      await press(ed, "v");
      expect(helpLines(ed).join("\n")).toBe(before);
      expect(String(ev(ed, "(editor-status)"))).toContain("no value of a variable");
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(1);
    } finally { fixture.dispose(); }
  });

  test("V-6 l gives v the page it shows: on the page come back by l, before any toggle, v puts the value on one line and back", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-list")`);
      executeTlisp(ed, `(${D}/describe-function "help-follow")`); // a second page; l goes back to the first
      await press(ed, "l");
      expect(sixLinesOf(helpLines(ed))).toEqual(SIX_BROKEN); // the page as it was left
      await press(ed, "v"); // the page come back by l is still the page of the variable: v works on it
      expect(helpLines(ed)[2]).toBe(`zz-v425-list is ${SIX_ONE_LINE}`);
      await press(ed, "v");
      expect(sixLinesOf(helpLines(ed))).toEqual(SIX_BROKEN);
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(2);
    } finally { fixture.dispose(); }
  });

  test("V-6 a page come back by l is toggled from the state it was shown in", async () => {
    const fixture = await withList();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, `(${D}/describe-variable "zz-v425-list")`);
      await press(ed, "v"); // one line
      executeTlisp(ed, `(${D}/describe-function "help-follow")`);
      await press(ed, "l");
      expect(helpLines(ed)[2]).toBe(`zz-v425-list is ${SIX_ONE_LINE}`); // as it was left
      await press(ed, "v"); // broken again, from the state it was shown in
      expect(sixLinesOf(helpLines(ed))).toEqual(SIX_BROKEN);
      expect(ev(ed, "(editor/commands/describe/help-history-length)")).toBe(2);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-425 V-7 and V-8: a program reads the page; the other pages do not change", () => {
  test("V-7 help-variable-text answers a string and changes nothing: a variable of a module, a global one, a shared one, a name nowhere", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, "(defvar zz-v425-global (list 1 2 3))");
      executeTlisp(ed, '(defmodule zz-v425/one (defvar zz-v425-shared "from one" "The doc of one."))');
      executeTlisp(ed, '(defmodule zz-v425/two (defvar zz-v425-shared "from two" "The doc of two."))');
      const before = state(ed);
      const answers: Record<string, unknown> = {};
      for (const name of ["help-buffer-name", "zz-v425-global", "zz-v425-shared", "zz-v425-nowhere"]) {
        answers[name] = ev(ed, `(editor/commands/describe/help-variable-text "${name}")`);
      }
      for (const [name, text] of Object.entries(answers)) {
        expect({ name, string: typeof text === "string" && !text.startsWith("ERROR"), begins: typeof text === "string" && text.startsWith(`Variable: ${name}\n\n`) }).toEqual({ name, string: true, begins: true });
      }
      expect(state(ed)).toEqual(before);
    } finally { fixture.dispose(); }
  });

  test("V-8 the eleven pages this phase does not touch are those recorded on the source of main; apropos for a word of the new primitive has its one row; the page of the current mode has the one new key", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      executeTlisp(ed, '(defvar help-pages-probe-var 42 "The docstring of a variable made for the record.")');
      const calls: Record<string, string> = {
        "describe-variable no-such-variable": '(describe-variable "no-such-variable")',
        "describe-mode help": `(editor/commands/describe/describe-mode "help")`,
        "describe-function help-follow": '(describe-function "help-follow")',
        "describe-function key-bind (a function of TypeScript with an entry in the table)": '(describe-function "key-bind")',
        "describe-function split-window-below (a name shared with a function of TypeScript)": '(describe-function "split-window-below")',
        "describe-function no-such-name": '(describe-function "no-such-name")',
        "describe-key C-w s (by the module name of the command)": `(editor/commands/describe/describe-key "C-w s")`,
        "describe-key C-x zzz, unbound (by the module name of the command)": `(editor/commands/describe/describe-key "C-x zzz")`,
        "apropos-run zzzz-no-match": `(editor/commands/describe/apropos-run "zzzz-no-match")`,
        "helpgrep-run key-bind": `(editor/commands/describe/helpgrep-run "key-bind")`,
        "helpgrep-run zzzz-no-match": `(editor/commands/describe/helpgrep-run "zzzz-no-match")`,
      };
      // the page of a mode names the major mode of the buffer shown: as in the record, *Help* is shown
      executeTlisp(ed, '(describe-function "help-follow")');
      for (const [label, call] of Object.entries(calls)) {
        if (label === "describe-mode help") executeTlisp(ed, '(describe-function "help-follow")');
        expect({ label, same: page(ed, call) === MAIN_PAGE(label) }).toEqual({ label, same: true });
      }
      // the page of apropos for a word of the new primitive: the record of main and one row more
      const apropos = page(ed, `(editor/commands/describe/apropos-run "window")`).split("\n");
      const row = apropos.indexOf("[window-text-width]");
      expect(apropos.slice(row, row! + 3)).toEqual(["[window-text-width]", "  No documentation available", ""]); // a row is three lines: its name, its docstring, an empty line
      expect(apropos.filter((_, i) => i < row! || i > row! + 2).join("\n")).toBe(MAIN_PAGE("apropos-run window")); // a row is three lines: its name, its docstring, an empty line
      // the page of the current mode: the record of main and one entry more, that of the key v (it is
      // bound in the editor mode normal, for the major mode help). The key `v` of the normal mode
      // itself is still there: the page lists both.
      {
        const [label, call] = ["describe-mode (the current mode)", "(describe-mode)"] as const;
        // SPEC-429: the page of the current mode shows the docstring of each of the eleven commands beside its key
        const lines = withoutDocstringsOf429(withoutDocstringsOfSpchA(page(ed, call).split("\n"), true), true);
        const at = lines.findIndex((l) => l.startsWith("v  →  [(help-value-toggle)]  ; In *Help*, on the page of a variable"));
        // the entry is four lines: the key with the first line of the docstring, then three
        expect({ label, found: at >= 0 }).toEqual({ label, found: true });
        expect({ label, entry: lines.slice(at, at + 4) }).toEqual({ label, entry: [
          "v  →  [(help-value-toggle)]  ; In *Help*, on the page of a variable: put its value on one line, however",
          "long, when it is broken where the window ends; and break it again. The page is",
          "written again in its place: nothing is added to the history. On another page, a",
          "message. Bound to v in help-mode.",
        ] });
        // the page lists the keys in the order of the editor's table, and the two bindings of the key
        // `v` one after the other: the binding that was there on main now follows the new entry
        expect({ label, old: lines[at + 4] }).toEqual({ label, old: "v  →  [(visual-enter-char-mode)]" });
        const golden = withoutDocstringsOf429(withoutDocstringsOfSpchA(MAIN_PAGE(label).split("\n"), false), false);
        const oldAt = golden.indexOf("v  →  [(visual-enter-char-mode)]");
        expect(oldAt).toBeGreaterThan(at);
        // without the five lines of the key `v`, the page is the record of main in its order
        expect(lines.filter((_, i) => i < at || i > at + 4)).toEqual(golden.filter((_, i) => i !== oldAt));
      }
      // the two pages of a variable, exactly
      expect(MAIN_PAGE("describe-variable help-buffer-name (a variable of a module)")).toBe("Variable: help-buffer-name\n\nhelp-buffer-name is not defined.");
      expect(page(ed, '(describe-variable "help-buffer-name")')).toBe([
        "Variable: help-buffer-name",
        "",
        'help-buffer-name is "*Help*"',
        "",
        "Documentation:",
        "Name of the reusable help buffer describe-* commands render into. Not a",
        "reserved buffer (src/editor/CLAUDE.md reserves only *scratch*/*Messages*/*daemon*),",
        "so it can be killed and is recreated on the next describe call.",
        "From module: editor/commands/describe",
        "",
        "— Source —",
        "<repo>/src/tlisp/core/commands/describe.tlisp:<line>",
        "",
        '(defvar help-buffer-name "*Help*"',
        '  "Name of the reusable help buffer describe-* commands render into. Not a',
        "reserved buffer (src/editor/CLAUDE.md reserves only *scratch*/*Messages*/*daemon*),",
        "so it can be killed and is recreated on the next describe call.\")",
        "",
        "(defvar help-return-id nil",
        "",
        "— References —",
        "editor/commands/describe",
      ].join("\n"));
      expect(MAIN_PAGE("describe-variable help-pages-probe-var (a defvar made for the record)")).toBe("Variable: help-pages-probe-var\n\nhelp-pages-probe-var is 42\n");
      expect(page(ed, '(describe-variable "help-pages-probe-var")')).toBe("Variable: help-pages-probe-var\n\nhelp-pages-probe-var is 42\n\nDocumentation:\nThe docstring of a variable made for the record.");

    } finally { fixture.dispose(); }
  });
});

// ── THE REAL PATH ─────────────────────────────────────────────────────────

describe("#425 — the real path: the terminal client in a pseudo-terminal of 80 by 24", () => {
  const COLS = 80;
  const ROWS = 24;
  const CLEAR_SCREEN = "\x1b[2J\x1b[H";
  const MODE_LINE = /--(?:[A-Z]+|M-X)--/;
  const TUI = join(import.meta.dir, "../../src/client/tui-client.ts");
  let server: TmaxServer | undefined;
  let sockPath: string;
  let isoHome: string;
  let previousHome: string | undefined;
  let tuiHandle: PTYHandle | undefined;
  let raw: string;
  let ended: boolean;

  const screen = (since: number): string => (raw.slice(since).split(CLEAR_SCREEN).at(-1) ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const waitForFrame = async (predicate: (text: string) => boolean, what: string, since: number): Promise<string> => {
    let seen = "";
    await waitFor(() => {
      const text = screen(since);
      if (!MODE_LINE.test(text) || !predicate(text)) return false;
      seen = text;
      return true;
    }, what, 15_000);
    return seen;
  };
  /** One request to the daemon of this test, answered in the editor it owns. */
  const rpc = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => {
    const sock = connect(sockPath, () => { sock.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"); });
    let buf = "";
    sock.on("data", (d: Buffer) => {
      buf += d.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        let resp: any;
        try { resp = JSON.parse(line); } catch { continue; }
        if (resp.id === 1) { sock.destroy(); resolve(resp.result); return; }
      }
    });
    sock.on("error", reject);
    setTimeout(() => { sock.destroy(); reject(new Error(`timeout waiting for ${method}`)); }, 15_000);
  });
  /** A T-Lisp form run on the daemon; the text it answers as a string. */
  const evalOnDaemon = async (code: string): Promise<string> => {
    const result = await rpc("eval", { code });
    return typeof result === "string" ? result : String(result?.value ?? JSON.stringify(result));
  };
  const helpLinesOnDaemon = (): Promise<string[]> => evalOnDaemon('(progn (buffer-switch "*Help*") (buffer-text))').then((text) => text.split("\n"));

  beforeEach(async () => {
    isoHome = mkdtempSync(join(tmpdir(), "i425-home-"));
    previousHome = process.env.HOME;
    process.env.HOME = isoHome;
    process.env.TMAX_WORKSPACE_AUTOSAVE_MS = "2147483647";
    server = new TmaxServer(testSocketPath("variable-page-425-real"), true);
    await server.start();
    sockPath = (server as unknown as { socketPath: string }).socketPath;
    raw = "";
    tuiHandle = undefined;
    ended = false;
  });

  afterEach(async () => {
    if (tuiHandle) {
      try { tuiHandle.kill(); } catch { /* already gone */ }
      tuiHandle = undefined;
      await waitFor(() => ended, "the killed client's shell to exit", 5_000).catch(() => undefined);
    }
    if (server) { await (server as unknown as { shutdown: () => Promise<void> }).shutdown?.(); server = undefined; }
    if (previousHome !== undefined) process.env.HOME = previousHome;
    rmSync(isoHome, { recursive: true, force: true });
  });

  test("THE PROOF: SPC h v opens its prompt; six names are six lines; v puts them on one line; v again on six", async () => {
    await evalOnDaemon(`(defvar zz-v425-list (list ${SIX.join(" ")}) "Six long names.")`);
    tuiHandle = spawnPty({
      command: "/bin/sh",
      // The PTY helper reports exit code 0 for every child (#351), so a shell runs the client
      // (the construction of test/unit/help-text-424.test.ts).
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
    tuiHandle.onOutput((data: string) => { raw += data; });
    tuiHandle.onExit(() => { ended = true; });
    await waitForFrame(() => true, "the first frame of the client", 0);
    await sleep(1500); // the client draws its first frame BEFORE it attaches its key listener
    let since = raw.length;
    tuiHandle.write(" hv"); // SPC h v
    const prompt = await waitForFrame((text) => text.includes("Describe variable: "), "the prompt on the screen", since);
    expect(prompt).not.toContain("Undefined function");
    since = raw.length;
    tuiHandle.write("zz-v425-list\r");
    const shown = await waitForFrame((text) => text.includes("Variable: zz-v425-list"), "the page of the variable on the screen", since);
    // the window has 80 cells: the value is on six lines, on the screen and in the buffer
    expect(shown).toContain('zz-v425-list is ("first-long-name"');
    expect(shown).toContain('"sixth-long-name")');
    expect(shown).not.toContain('"first-long-name" "second-long-name"');
    let lines = await helpLinesOnDaemon();
    expect(sixLinesOf(lines)).toEqual(SIX_BROKEN);
    expect(lines[8]).toBe("");
    since = raw.length;
    tuiHandle.write("v");
    await waitForFrame((text) => text.includes('"first-long-name" "second-long-name"'), "the value on one line on the screen (two names on one row)", since);
    lines = await helpLinesOnDaemon();
    expect(lines[2]).toBe(`zz-v425-list is ${SIX_ONE_LINE}`);
    expect(lines[3]).toBe("");
    since = raw.length;
    tuiHandle.write("v");
    await waitForFrame((text) => text.includes(' "sixth-long-name")'), "the value broken again on the screen", since);
    lines = await helpLinesOnDaemon();
    expect(sixLinesOf(lines)).toEqual(SIX_BROKEN);
  }, 120_000);
});
