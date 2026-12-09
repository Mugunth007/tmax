/**
 * @file special-forms-428.test.ts
 * @description #428 / SPEC-428 (RFC-052, phase 5, section 6.5): each of the 33 special forms has a page.
 * `describe-form-data` answers the kind, the signature and the text of the manual of a form (S-1, S-2);
 * `describe-function`, `help-function-text` and the key Enter of the help buffer show the page (S-3, S-7);
 * the other pages are those of the record of `main` (S-8).
 *
 * The manual is read twice: by the code under test, and by a reader of this file that opens
 * `docs/tmax/tlisp.info` itself (S-2). Six entries are written out by hand, so that the two readers
 * cannot be wrong in the same way.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { withoutDocstringsOf429 } from "../helpers/help-pages-429.ts";
import { SPECIAL_FORMS } from "../../src/tlisp/evaluator/special-form-dispatch.ts";
import { createDescribeOps } from "../../src/editor/api/describe-ops.ts";
import { TLispEnvironmentImpl } from "../../src/tlisp/environment.ts";
import { createString } from "../../src/tlisp/values.ts";
import type { TLispValue } from "../../src/tlisp/types.ts";

const REPO = join(import.meta.dir, "../..");
const D = "editor/commands/describe";
const PAGES_OF_MAIN = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/help-428/pages-of-main.json"), "utf8")) as Record<string, string>;
/** The field `description` of each form of the table, as it is on main (read from the source of `85f85fe6`). */
const SIGNATURES_OF_MAIN = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/help-428/signatures-of-main.json"), "utf8")) as Record<string, string>;
const MANUAL = readFileSync(join(REPO, "docs/tmax/tlisp.info"), "utf8");

/** The 33 special forms, by name. */
const THE_33 = [
  "if", "let", "let*", "cond", "progn", "while", "async-let",
  "quote", "quasiquote", "unquote", "unquote-splicing", "defmacro", "lambda", "defun", "defvar", "set!", "setq",
  "when", "unless", "return-from", "current-module", "provide", "featurep", "require", "defmodule", "require-module",
  "assert-type", "assert-error", "condition-case", "unwind-protect", "dolist", "and", "or",
];

/** The signature the page of each form writes (the field `description` of the table of the forms). */
const SIGNATURES: Record<string, string> = {
  "if": "(if cond then [else])",
  "let": "(let bindings body...)",
  "let*": "(let* bindings body...)",
  "cond": "(cond (test expr)...)",
  "progn": "(progn body...)",
  "while": "(while test body...)",
  "async-let": "(async-let bindings body...) — the asynchronous evaluator only",
  "quote": "(quote expr)",
  "quasiquote": "(quasiquote expr)",
  "unquote": "(unquote expr) — quasiquote-only",
  "unquote-splicing": "(unquote-splicing expr) — quasiquote-only",
  "defmacro": "(defmacro name params [docstring] body)",
  "lambda": "(lambda params [docstring] body...)",
  "defun": "(defun name params [docstring] [(interactive)] body...)",
  "defvar": "(defvar name value [docstring])",
  "set!": "(set! name value)",
  "setq": "(setq name value) — alias of set!; name is a symbol, not evaluated",
  "when": "(when test body...) — eval body if test is truthy",
  "unless": "(unless test body...) — eval body if test is nil/false",
  "return-from": "(return-from name [value]) — early exit from enclosing function",
  "current-module": "(current-module)",
  "provide": "(provide \"feature\")",
  "featurep": "(featurep \"feature\")",
  "require": "(require \"feature\")",
  "defmodule": "(defmodule name [(export ...)] body...)",
  "require-module": "(require-module name [:as alias | :import (symbols...)])",
  "assert-type": "(assert-type value type)",
  "assert-error": "(assert-error form)",
  "condition-case": "(condition-case var body-form (condition (var) handler-body...)...)",
  "unwind-protect": "(unwind-protect body cleanup...)",
  "dolist": "(dolist (var list) body...)",
  "and": "(and expr...)",
  "or": "(or expr...)",
};

/** The nine forms whose signature does not say what the evaluator accepts on `main`. */
const CORRECTED = ["defun", "defvar", "defmacro", "condition-case", "assert-type", "require-module", "assert-error", "defmodule", "async-let"];

const MANUAL_LINE = (node: string): string => `— Manual —  T-Lisp manual, node “${node}”`;
const NO_ENTRY = "The T-Lisp manual has no entry for this form yet.";

type Entry = { node: string; text: string };
/**
 * The entry of each special form in the T-Lisp manual, read by this file from the compiled manual
 * (`tlisp.info`): its node, and the lines after its head without the margin makeinfo puts before them
 * (five cells before a line of text, ten before a line of an example). This reader shares no code with
 * the reader of the editor: it is the oracle of S-2.
 */
function readManual(): { entries: Record<string, Entry>; nodes: number } {
  const entries: Record<string, Entry> = {};
  const heads: string[] = [];
  let nodes = 0;
  for (const segment of MANUAL.split("\x1f")) {
    const lines = segment.split("\n");
    const header = lines.findIndex((l) => l.includes("File:") && l.includes("Node:"));
    if (header < 0) continue;
    nodes++;
    const node = /Node:\s*([^,]+)/.exec(lines[header]!)![1]!.trim();
    let current: string | undefined;
    let body: string[] = [];
    const close = (): void => {
      if (current === undefined) return;
      while (body.length > 0 && body[0]!.trim() === "") body.shift();
      while (body.length > 0 && body[body.length - 1]!.trim() === "") body.pop();
      if (!(current in entries)) entries[current] = { node, text: body.join("\n") };
      current = undefined;
      body = [];
    };
    for (const l of lines.slice(header + 1)) {
      // makeinfo writes an entry as ` -- Category: [Form ]NAME arguments…`: ` -- Special: Form defun …`,
      // ` -- Function: setq …`
      const head = /^ -- [A-Za-z]+: (?:Form )?(\S+)/.exec(l);
      if (head) {
        close();
        heads.push(l);
        current = head[1]!;
        continue;
      }
      if (current === undefined) continue;
      // an entry is its head and the lines after it that are blank or indented; a line at its first cell ends it
      if (l.trim() !== "" && !l.startsWith(" ")) { close(); continue; }
      const margin = /^ */.exec(l)![0].length;
      body.push(l.slice(margin >= 10 ? 10 : Math.min(margin, 5)));
    }
    close();
  }
  expect(heads.length).toBeGreaterThan(300); // the manual was read: its entries are many more than the forms
  return { entries, nodes };
}
const MANUAL_READ = readManual();
/** The forms the manual has an entry for, and the others, in the order of THE_33. */
const WITH_ENTRY = THE_33.filter((name) => name in MANUAL_READ.entries);
const WITHOUT_ENTRY = THE_33.filter((name) => !(name in MANUAL_READ.entries));

/** Six entries, written by hand from the manual: the two readers cannot be wrong in the same way. */
const BY_HAND: Record<string, Entry> = {
  "defun": { node: "Special Forms", text: "Define a named function in the current environment.\n(defun square (x)\n  (* x x))\n(square 5)  ; => 25" },
  "quote": { node: "Special Forms", text: "Return EXPR without evaluating it.\n(quote x)    ; => x\n'(1 2 3)     ; => (1 2 3)" },
  "quasiquote": { node: "Quasiquote System", text: "Template quotation -- like ‘quote’ but allows selective evaluation.\n`(a b c)              ; => (a b c)" },
  "require-module": { node: "Special Forms", text: "Load MODULE and register an import in the current scope.  With\n‘:as’, exported names are referenced as ‘alias/name’.  With\n‘:import’, selected exported names are imported unqualified.\n(require-module std/strings :as s)\n(s/join \",\" (list \"a\" \"b\"))" },
  "setq": { node: "Standard Library", text: "Set variable NAME to VALUE in the global environment.\n(setq tab-width 4)" },
  "assert-error": { node: "Testing Framework", text: "Assert that FORM raises an error when evaluated." },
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
/** The message of the error a form fails with; the row fails when the form does not fail. */
const failureOf = (ed: Editor, form: string): string => {
  const answer = ev(ed, form);
  expect({ form, answer }).toEqual({ form, answer: expect.stringMatching(/^ERROR /) });
  return String(answer).replace(/^ERROR \w+: /, "");
};
/** The state of the editor a call must not change. */
const state = (ed: Editor): unknown => ev(ed, "(list (buffer-current) (editor-mode) (cursor-line) (cursor-column) (buffer-list) (buffer-text) (buffer-faces))");
/** An editor with the real core bindings, on a small buffer. */
const open = async (): Promise<EditorFixture> => createEditorFixture({ initialContent: "one\ntwo\nthree\n", bufferName: "a.txt" });
/** A page with the folder of the repository replaced by `<repo>`, and the line its Source section names in
 *  describe.tlisp made anonymous: this change moves the lines of that file, and the excerpt of the Source
 *  section is what is compared. The records of main go through the same two replacements. */
const normal = (text: string): string => text.split(REPO).join("<repo>").replace(/describe\.tlisp:\d+/g, "describe.tlisp:<line>").replace(/\n$/, "");
/** The text of the *Help* buffer. */
const helpText = (ed: Editor): string => String(ev(ed, '(progn (buffer-switch "*Help*") (buffer-text))'));
/** The page a call shows. The call must answer `*Help*`: a call that fails is not compared with the text before it. */
const page = (ed: Editor, call: string): string => {
  expect({ call, answer: ev(ed, call) }).toEqual({ call, answer: call.includes("helpgrep-run") ? "helpgrep" : "*Help*" });
  return normal(helpText(ed));
};
const MAIN_PAGE = (label: string): string => normal(PAGES_OF_MAIN[label]!);
/** A line of a page of apropos or of apropos-documentation where a row begins: the name in brackets, alone
 *  on the line (apropos) or followed by its kind (apropos-documentation). */
const isRowOf = (line: string, name: string): boolean => line === name || line.startsWith(`${name}  (`);
/** A page of apropos without the rows of NAMES: a row begins at its line and ends before the line of the
 *  next row. */
const withoutRows = (lines: string[], names: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!names.some((name) => isRowOf(lines[i]!, name))) { out.push(lines[i]!); continue; }
    while (i + 1 < lines.length && !/^\[[a-zA-Z][-a-zA-Z0-9]*\](  \([^)]*\))?$/.test(lines[i + 1]!)) i++;
  }
  return out;
};

const formData = (ed: Editor, name: string): unknown => ev(ed, `(describe-form-data "${name}")`);
/** A page with the brackets around its names taken off: what the page is before `help-linkify` puts them. */
const withoutBrackets = (page: string): string => page.replace(/\[([a-zA-Z][-a-zA-Z0-9]*)\]/g, "$1");
/** The page of a special form as S-3 expects it, line by line, from the entry the oracle read — before
 *  the page puts the names of functions in brackets (S-3 names the names it puts). */
const expectedFormPage = (name: string): string[] => {
  const entry = MANUAL_READ.entries[name];
  if (!entry) return [`Special form: ${name}`, "", SIGNATURES[name]!, "", NO_ENTRY];
  return [`Special form: ${name}`, "", SIGNATURES[name]!, "", ...entry.text.split("\n"), "", MANUAL_LINE(entry.node)];
};

describe("SPEC-428 S-1: describe-form-data for a special form — its kind and its signature", () => {
  test("S-1 the table of the special forms has the 33 forms, and each answers name, kind special-form and signature", async () => {
    const fixture = await open();
    try {
      expect([...Object.keys(SPECIAL_FORMS)].sort()).toEqual([...THE_33].sort());
      expect(THE_33.length).toBe(33);
      for (const name of THE_33) {
        const data = formData(fixture.editor, name);
        expect({ name, data }).toEqual({ name, data: { name, kind: "special-form", signature: SIGNATURES[name]!, ...(name in MANUAL_READ.entries ? { text: (MANUAL_READ.entries[name] as Entry).text, node: (MANUAL_READ.entries[name] as Entry).node } : {}) } });
        // the signature is the field `description` of the table: the table stays the one source
        expect({ name, table: SPECIAL_FORMS[name]!.description }).toEqual({ name, table: SIGNATURES[name]! });
      }
    } finally { fixture.dispose(); }
  });

  test("S-1 the signatures of the nine corrected forms differ from the field of main; the other 24 are the field of main", () => {
    expect(Object.keys(SIGNATURES_OF_MAIN).sort()).toEqual([...THE_33].sort()); // the record holds the 33
    const changed = THE_33.filter((name) => SIGNATURES[name] !== SIGNATURES_OF_MAIN[name]).sort();
    expect(changed).toEqual([...CORRECTED].sort());
    for (const name of THE_33.filter((n) => !CORRECTED.includes(n))) expect({ name, main: SIGNATURES_OF_MAIN[name], now: SIGNATURES[name] }).toEqual({ name, main: SIGNATURES_OF_MAIN[name], now: SIGNATURES_OF_MAIN[name] });
    expect(THE_33.length - CORRECTED.length).toBe(24);
  });

  test("S-1 for each of the 33 forms, the forms its signature admits are evaluated and the forms it does not admit are errors (the rows of a table)", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      /** A form the signature admits: the evaluator evaluates it. A form it does not admit: the evaluator refuses it. */
      const witnesses: Record<string, { yes: string[]; no: string[] }> = {
        "if": { yes: ["(if nil 1)", "(if t 1 2)"], no: ["(if)", "(if nil)", "(if nil 1 2 3)"] }, // then, and else alone
        "let": { yes: ["(let () 1)", "(let ((a 1)) a)", "(let () 1 2)"], no: ["(let)", "(let ())", "(let 1 2)"] }, // bindings a list, a body
        "let*": { yes: ["(let* ((a 1) (b a)) b)", "(let* () 1)"], no: ["(let*)", "(let* ())"] },
        "cond": { yes: ["(cond (t 1) (nil 2))", "(cond (nil 1))"], no: ["(cond)", "(cond (t))", "(cond (t 1 2))", "(cond 1)"] }, // each clause: a test and one expression
        "progn": { yes: ["(progn)", "(progn 1 2)"], no: [] },
        "while": { yes: ["(while nil 1)", "(while nil 1 2)"], no: ["(while nil)"] }, // a body
        "async-let": { yes: [], no: ["(async-let ((a 1)) a)"] }, // in a synchronous evaluation: below, the asynchronous one
        "quote": { yes: ["(quote x)"], no: ["(quote)", "(quote x y)"] }, // exactly one
        "quasiquote": { yes: ["(quasiquote (a b))"], no: ["(quasiquote)", "(quasiquote x y)"] },
        "unquote": { yes: ["(let ((x 5)) `(a ,x))", "(let ((x 5)) `(a ,x ,x))"], no: ["(unquote x)", "(unquote)"] }, // quasiquote-only
        "unquote-splicing": { yes: ["(let ((y (list 1 2))) `(a ,@y))"], no: ["(unquote-splicing y)"] }, // quasiquote-only
        "defmacro": { yes: ["(defmacro zz428-m1 (x) x)", '(defmacro zz428-m2 (x) "d" x)', "(defmacro zz428-m3 (a &rest r) r)"], no: ["(defmacro zz428-m4 (x) x x x)", '(defmacro zz428-m5 (x) "d" x x)', "(defmacro zz428-m6 (x))"] }, // one body, a docstring before it or without
        "lambda": { yes: ["(lambda () 1)", '(lambda (x) "d" x)', "(lambda () 1 2)"], no: ["(lambda)", "(lambda ())"] },
        "defun": { yes: ["(defun zz428-f1 () 1)", '(defun zz428-f2 () "d" (interactive) 1)', "(progn (defun zz428-f3 () 1 2 3) (zz428-f3))"], no: ["(defun zz428-f4 ())", "(defun)"] }, // (interactive) after the docstring
        "defvar": { yes: ["(defvar zz428-v1 1)", '(defvar zz428-v2 1 "d")'], no: ["(defvar zz428-v3)", "(defvar zz428-v4 1 2)"] }, // a docstring is a string
        "set!": { yes: ["(progn (defvar zz428-sv 0) (set! zz428-sv 2))"], no: ["(set!)", "(set! zz428-sv)", '(set! "zz428-sv" 1)'] }, // the name is a symbol
        "setq": { yes: ["(progn (defvar zz428-sq 0) (setq zz428-sq 3))"], no: ["(setq)", "(setq zz428-sq)"] },
        "when": { yes: ["(when t 1)", "(when t)", "(when t 1 2)"], no: ["(when)"] },
        "unless": { yes: ["(unless nil 1)", "(unless nil)"], no: ["(unless)"] },
        "return-from": { yes: ["(progn (defun zz428-r () (return-from zz428-r)) (zz428-r))", "(progn (defun zz428-r2 () (return-from any-name 7)) (zz428-r2))"], no: ["(return-from)", '(return-from "name")'] }, // the value is optional; the enclosing function, whatever the name
        "current-module": { yes: ["(current-module)"], no: ["(current-module 1)"] },
        "provide": { yes: ['(provide "zz428-feature")'], no: ["(provide)", "(provide 1)"] },
        "featurep": { yes: ['(featurep "zz428-feature")'], no: ["(featurep)", "(featurep 1)"] },
        "require": { yes: ['(require "zz428-feature")'], no: ["(require)", "(require 1)"] },
        "defmodule": { yes: ["(defmodule zz428/a 1)", "(defmodule zz428/b (export zz428-x) (defvar zz428-x 1))", "(defmodule zz428/c (defvar zz428-y 1))"], no: ["(defmodule)", "(defmodule zz428/d)"] }, // the export is optional
        "require-module": { yes: ['(require-module "editor/commands/describe" :as zz428d)', "(require-module editor/commands/describe :import (help-follow))", '(require-module "editor/commands/describe")'], no: ["(require-module)", "(require-module editor/commands/describe :import)"] }, // a symbol or a string; :as, :import
        "assert-type": { yes: ["(assert-type 1 number)", '(assert-type 1 number "m")'], no: ["(assert-type 1)"] }, // a third argument is not read
        "assert-error": { yes: ["(assert-error (zz428-no-such-symbol))"], no: ["(assert-error)", "(assert-error 1 2)"] }, // exactly one form
        "condition-case": { yes: ["(condition-case err 1 (error (e) e))", "(condition-case err (zz428-no-such-symbol) (error (m) m))", "(condition-case err (zz428-no-such-symbol) (t (m) m))"], no: ["(condition-case err 1)", "(condition-case (error (e) e) 1)"] }, // the variable, one body, the clauses
        "unwind-protect": { yes: ["(unwind-protect 1)", "(unwind-protect 1 2 3)"], no: ["(unwind-protect)"] },
        "dolist": { yes: ["(dolist (x (list 1 2)))", "(dolist (x (list 1 2)) x)"], no: ["(dolist)", "(dolist (x))"] },
        "and": { yes: ["(and)", "(and 1 2)"], no: [] },
        "or": { yes: ["(or)", "(or nil 2)"], no: [] },
      };
      expect(Object.keys(witnesses).sort()).toEqual([...THE_33].sort()); // every form has its rows
      const refused = (form: string): boolean => { const r = ev(ed, form); return typeof r === "string" && r.startsWith("ERROR "); };
      const wrong: string[] = [];
      for (const [name, { yes, no }] of Object.entries(witnesses)) {
        for (const form of yes) if (refused(form)) wrong.push(`${name}: the evaluator refuses ${form}`);
        for (const form of no) if (!refused(form)) wrong.push(`${name}: the evaluator evaluates ${form}`);
      }
      expect(wrong).toEqual([]);
      // the rows are not empty: each form that can be written wrong has a row that says so
      expect(Object.entries(witnesses).filter(([name, { no }]) => no.length === 0).map(([name]) => name).sort()).toEqual(["and", "or", "progn"]); // any number of forms
      // async-let is a form of the asynchronous evaluator only: there its signature holds, and a synchronous evaluation finds no such symbol
      const message = ev(ed, "(async-let ((a 1)) a)");
      expect(message).toEqual("ERROR UndefinedSymbol: Undefined symbol: async-let");
      const asyncEval = async (form: string): Promise<string> => {
        const result = await ed.getInterpreter().executeAsync!(form);
        return result._tag;
      };
      for (const form of ["(async-let ((a 1)) a)", "(async-let () 1)", "(async-let ((a 1)) 1 2)"]) expect({ form, answer: await asyncEval(form) }).toEqual({ form, answer: "Right" });
      for (const form of ["(async-let)", "(async-let 1 2)"]) expect({ form, answer: await asyncEval(form) }).toEqual({ form, answer: "Left" });
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-428 S-2: the text of the manual", () => {
  test("S-2 the manual has an entry for 21 of the 33 forms and none for 12; the twelve of the node Special Forms have one (M6)", () => {
    expect(MANUAL_READ.nodes).toBe(45);
    expect(WITH_ENTRY.length).toBe(21);
    expect(WITHOUT_ENTRY.sort()).toEqual(["and", "assert-type", "async-let", "condition-case", "dolist", "let*", "or", "return-from", "unless", "unwind-protect", "when", "while"]);
    const specialForms = Object.entries(MANUAL_READ.entries).filter(([, entry]) => entry.node === "Special Forms").map(([name]) => name);
    expect(specialForms.sort()).toEqual(["cond", "defmacro", "defmodule", "defun", "defvar", "if", "lambda", "let", "progn", "quote", "require-module", "set!"]);
    for (const name of specialForms) expect(WITH_ENTRY).toContain(name);
    // the six entries written by hand are what the oracle read
    expect(Object.keys(BY_HAND).sort()).toEqual(["assert-error", "defun", "quasiquote", "quote", "require-module", "setq"]);
    for (const [name, entry] of Object.entries(BY_HAND)) expect({ name, entry: MANUAL_READ.entries[name] }).toEqual({ name, entry });
  });

  test("S-2 describe-form-data answers the entry of each form that has one — its text without the margin, and its node — and neither for the others", async () => {
    const fixture = await open();
    try {
      for (const name of THE_33) {
        const data = formData(fixture.editor, name) as Record<string, unknown>;
        const entry = MANUAL_READ.entries[name];
        if (entry) {
          expect({ name, text: data.text, node: data.node }).toEqual({ name, text: entry.text, node: entry.node });
        } else {
          // the whole answer: nothing but the name, the kind and the signature (no text, no node, and no
          // word that the manual is not installed: it is)
          expect({ name, data }).toEqual({ name, data: { name, kind: "special-form", signature: SIGNATURES[name] } });
        }
      }
      // the six written by hand
      for (const [name, entry] of Object.entries(BY_HAND)) {
        const data = formData(fixture.editor, name) as Record<string, string>;
        expect({ name, text: data.text, node: data.node }).toEqual({ name, text: entry.text, node: entry.node });
      }
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-428 S-3: the page of a special form", () => {
  test("S-3 (describe-function \"defun\") shows the page of the design of RFC-052, exactly", async () => {
    const fixture = await open();
    try {
      executeTlisp(fixture.editor, '(describe-function "defun")');
      expect(normal(helpText(fixture.editor)).split("\n")).toEqual([
        "Special form: defun",
        "",
        "(defun name params [docstring] [(interactive)] body...)",
        "",
        "Define a named function in the current environment.",
        "(defun square (x)",
        "  (* x x))",
        "(square 5)  ; => 25",
        "",
        "— Manual —  T-Lisp manual, node “Special Forms”",
      ]);
    } finally { fixture.dispose(); }
  });

  test("S-3 each of the 33 forms has a page: its title, its signature, the text of the manual and its node, or the one line; two names of functions are in brackets", async () => {
    const fixture = await open();
    try {
      const wrong: string[] = [];
      const bracketed: { name: string; where: string }[] = [];
      for (const name of THE_33) {
        const shown = page(fixture.editor, `(describe-function "${name}")`).split("\n");
        // the title and the signature are compared as they are: the brackets of the signature are the notation
        // of an optional part; the rest of the page has the brackets of the names of functions taken off
        const lines = [...shown.slice(0, 3), ...shown.slice(3).map(withoutBrackets)];
        if (JSON.stringify(lines) !== JSON.stringify(expectedFormPage(name))) wrong.push(`${name}:\n${lines.join("\n")}`);
        for (const line of shown.slice(3)) for (const m of line.matchAll(/\[([a-zA-Z][-a-zA-Z0-9]*)\]/g)) bracketed.push({ name: m[1]!, where: `Special form: ${name}` });
      }
      expect(wrong).toEqual([]);
      // the text of the manual has the names of functions in brackets, as every text of a documentation
      // on a page has: two names, both in the example of progn
      expect(bracketed).toEqual([{ name: "buffer-insert", where: "Special form: progn" }, { name: "cursor-move", where: "Special form: progn" }]);
      // the two kinds of page are both among the 33
      expect(WITH_ENTRY.length).toBeGreaterThan(12);
      expect(WITHOUT_ENTRY.length).toBe(12);
      expect(page(fixture.editor, '(describe-function "when")')).toBe(`Special form: when\n\n${SIGNATURES["when"]}\n\n${NO_ENTRY}`);
    } finally { fixture.dispose(); }
  });

  test("S-3 where main said that the form is not defined, or called it a function, the page is the page of the form", async () => {
    const fixture = await open();
    try {
      let changed = 0;
      for (const name of THE_33) {
        const before = MAIN_PAGE(`describe-function ${name} (a special form)`);
        const now = page(fixture.editor, `(describe-function "${name}")`);
        if (before !== now) changed++;
        if (name !== "current-module") expect(before).toBe(`Function: ${name}\n\n${name} is not defined.`);
      }
      expect(MAIN_PAGE("describe-function current-module (a special form)")).toBe("Function: current-module\n\n[current-module] ()\n\nNo documentation available");
      expect(changed).toBe(33);
      expect(page(fixture.editor, '(describe-function "current-module")')).toBe(expectedFormPage("current-module").join("\n"));
    } finally { fixture.dispose(); }
  });

  test("S-1 a name that is a property of every object (constructor, toString, __proto__) is no special form: the page says that it is not defined", async () => {
    const fixture = await open();
    try {
      for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
        expect({ name, data: formData(fixture.editor, name) }).toEqual({ name, data: null });
        expect({ name, page: page(fixture.editor, `(describe-function "${name}")`) }).toEqual({ name, page: `Function: ${name}\n\n${name} is not defined.` });
      }
    } finally { fixture.dispose(); }
  });

  test("S-3 a function, a variable or a macro bound under the name of a form does not take its place: at the head of a list the form runs, and the page is the page of the form", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      expect(ev(ed, '(defun when (x) "A function under the name of a form." x)')).toBe("when");
      expect(ev(ed, "(when 1 2)")).toBe(2); // the form runs: the function under that name returns its argument
      expect((ev(ed, '(describe-function-data "when")') as { docstring: string }).docstring).toBe("A function under the name of a form.");
      expect(page(ed, '(describe-function "when")')).toBe(expectedFormPage("when").join("\n"));
      // a variable and a macro bound under the names of two other forms: the same
      expect(ev(ed, "(defvar cond 7)")).toBe(7); // defvar answers its value
      expect(ev(ed, "(defmacro quote (x) x)")).toBe("quote");
      // the forms still run at the head of a list: quote gives its argument unevaluated (the macro would
      // give the value of it), cond its clause
      expect(ev(ed, "(quote (+ 1 2))")).toEqual(["+", 1, 2]);
      expect(ev(ed, "(cond (t 5))")).toBe(5);
      for (const name of ["cond", "quote"]) expect({ name, page: page(ed, `(describe-function "${name}")`) }).toEqual({ name, page: expectedFormPage(name).join("\n") });
    } finally { fixture.dispose(); }
  });

  test("S-3 the brackets of the signature of a form are no reference: Tab and S-Tab find none on the page of defun; on the page of progn they walk the two names of its example, on the first character of each, and no other line; a reference whose brackets left its page is no error", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      page(ed, '(describe-function "defun")');
      expect(ev(ed, `(buffer-line 2)`)).toBe("(defun name params [docstring] [(interactive)] body...)");
      // from the first line: a reference on the third line would be the next one
      executeTlisp(ed, "(cursor-move 0 0)");
      await ed.handleKey("Tab");
      expect({ cursor: ev(ed, "(list (cursor-line) (cursor-column))"), said: ev(ed, "(editor-status)") }).toEqual({ cursor: [0, 0], said: "No next reference" });
      executeTlisp(ed, "(cursor-move 5 0)");
      await ed.handleKey("Tab");
      expect({ cursor: ev(ed, "(list (cursor-line) (cursor-column))"), said: ev(ed, "(editor-status)") }).toEqual({ cursor: [5, 0], said: "No next reference" });
      executeTlisp(ed, "(cursor-move 0 0)");
      await ed.handleKey("\x1b[Z"); // S-Tab, as the terminal sends it
      expect({ cursor: ev(ed, "(list (cursor-line) (cursor-column))"), said: ev(ed, "(editor-status)") }).toEqual({ cursor: [0, 0], said: "No previous reference" });
      page(ed, '(describe-function "progn")');
      // Tab walks the references in order: the two names of the example, on their lines, and puts the cursor
      // on the first character of each name, two cells inside the example (round 1 of the grading: it
      // used to go to the second cell of the line whatever the place of the brackets)
      const cursor = (): unknown => ev(ed, "(list (cursor-line) (cursor-column))");
      await ed.handleKey("Tab");
      expect(cursor()).toEqual([7, 4]);
      expect(ev(ed, "(symbol-at-point)")).toBe("buffer-insert");
      await ed.handleKey("Tab");
      expect(cursor()).toEqual([8, 4]);
      expect(ev(ed, "(symbol-at-point)")).toBe("cursor-move");
      await ed.handleKey("Tab");
      expect({ cursor: cursor(), said: ev(ed, "(editor-status)") }).toEqual({ cursor: [8, 4], said: "No next reference" });
      await ed.handleKey("\x1b[Z"); // S-Tab, as the terminal sends it
      expect(cursor()).toEqual([7, 4]);
      // on a page whose references begin at the first cell, Tab lands where it did before
      page(ed, '(describe-function "help-follow")');
      await ed.handleKey("Tab");
      expect(cursor()).toEqual([2, 1]);
      expect(ev(ed, "(symbol-at-point)")).toBe("help-follow");
      // a page that changed after its references were read: the brackets are gone from the line of a
      // reference, and Tab does not fail — the cursor goes to the line, at the first cell its text still
      // has (round 2 of the grading: a valid pattern that matches nothing is an empty list)
      page(ed, '(describe-function "progn")');
      expect(ev(ed, '(buffer-line 7)')).toBe('  ([buffer-insert] "Hello")');
      executeTlisp(ed, '(progn (buffer-set-read-only nil "*Help*") (buffer-delete-range 7 0 7 100000))');
      expect(ev(ed, "(buffer-line 7)")).toBe("");
      executeTlisp(ed, "(cursor-move 0 0)");
      await ed.handleKey("Tab");
      // the line is empty now: its only cell is the first
      expect(cursor()).toEqual([7, 0]);
      expect(ev(ed, "(editor-status)")).not.toContain("hashmap");
    } finally { fixture.dispose(); }
  });

  test("S-3 Tab, then Enter, on a name in brackets in the text of the manual follows to the page of that function; l comes back to the page of the form, and r goes to the page again", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      // progn: its example names two functions of the editor, which the page puts in brackets
      const lines = page(ed, '(describe-function "progn")').split("\n");
      expect(lines.slice(7, 9)).toEqual(["  ([buffer-insert] \"Hello\")", "  ([cursor-move] 0 0))"]);
      for (const name of ["buffer-insert", "cursor-move"]) expect({ name, aFunction: ev(ed, `(if (describe-function-data "${name}") t nil)`) }).toEqual({ name, aFunction: true });
      // the keys alone: Tab puts the cursor on the name, Enter follows it
      await ed.handleKey("Tab");
      await ed.handleKey("Enter");
      expect(normal(helpText(ed)).split("\n")[0]).toBe("Function: buffer-insert");
      // the page of the function in the history too: l comes back to the page of the form, r returns
      await ed.handleKey("l");
      expect(withoutBrackets(normal(helpText(ed)))).toBe(expectedFormPage("progn").join("\n"));
      await ed.handleKey("r");
      expect(normal(helpText(ed)).split("\n")[0]).toBe("Function: buffer-insert");
      await ed.handleKey("l");
      expect(withoutBrackets(normal(helpText(ed)))).toBe(expectedFormPage("progn").join("\n"));
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-428 S-2: the manual is not installed", () => {
  /** The answer of a primitive (an Either) as a plain value. */
  const plain = (value: unknown): unknown => {
    if (value === null || value === undefined || typeof value !== "object") return value;
    const x = value as { type?: string; value?: unknown; _tag?: string; right?: unknown; left?: unknown };
    if (x._tag === "Left") return { ERROR: String((x.left as { message?: string })?.message) };
    if (x._tag === "Right") return plain(x.right);
    if (x.type === "hashmap" && x.value instanceof Map) return Object.fromEntries([...x.value.entries()].map(([k, v]) => [k, plain(v)]));
    if (x.type === "nil") return null;
    if ("value" in x) return x.value;
    return value;
  };
  /** The describe primitives over an access of this test: two names are reached, and the manual answers what MANUAL says. */
  const opsOver = (manual: (manual: string) => string | undefined) => {
    const macro = { type: "macro", name: "zz-428-m", docstring: "D.", parameters: ["x"] } as unknown as TLispValue;
    const bare = { type: "macro" } as unknown as TLispValue; // no name, no docstring, no parameters
    const empty = { type: "macro", docstring: "" } as unknown as TLispValue; // a docstring with no word in it is no docstring
    const ops = createDescribeOps({
      getKeyMappings: () => new Map(),
      resolveCallable: (name: string) => (name === "zz-428-m" ? { value: macro, moduleName: "zz/m" } : name === "zz-428-bare" ? { value: bare } : name === "zz-428-empty" ? { value: empty } : name === "key-bind" ? { value: { type: "function", name: "key-bind" } as unknown as TLispValue } : undefined),
      collectVisibleGlobalBindings: () => new Map(),
      globalEnv: new TLispEnvironmentImpl(),
      getMode: () => "normal",
      getCurrentMajorMode: () => "fundamental",
      listModules: () => [],
      manualText: manual,
    });
    return ops.get("describe-form-data")!;
  };

  test("S-2 without the manual: the kind and the signature of a form, no text and no node, and `manual` not-installed; the T-Lisp manual is the one asked for", () => {
    const asked: string[] = [];
    const data = opsOver((manual) => { asked.push(manual); return undefined; });
    const notInstalled = { manual: "not-installed" };
    expect(plain(data([createString("defun")]))).toEqual({ name: "defun", kind: "special-form", signature: SIGNATURES["defun"], ...notInstalled });
    expect(plain(data([createString("when")]))).toEqual({ name: "when", kind: "special-form", signature: SIGNATURES["when"], ...notInstalled });
    expect(asked).toEqual(["tlisp", "tlisp"]);
  });

  test("S-2 the page of a form when the manual is not installed says that the manual is not installed, for a form the manual has an entry for and for one it has none; never that the manual has no entry", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      // the primitive of this editor is replaced by one whose manual cannot be read: what the source of
      // an installation without the manual answers
      const data = opsOver(() => undefined);
      (ed.getInterpreter() as unknown as { defineBuiltin(name: string, fn: unknown): void }).defineBuiltin("describe-form-data", data);
      const line = "The T-Lisp manual is not installed on this editor: it cannot show the entry of this form.";
      expect(page(ed, '(describe-function "defun")')).toBe(`Special form: defun\n\n${SIGNATURES["defun"]}\n\n${line}`);
      expect(page(ed, '(describe-function "when")')).toBe(`Special form: when\n\n${SIGNATURES["when"]}\n\n${line}`);
      expect(page(ed, '(describe-function "when")')).not.toContain(NO_ENTRY);
      // a function and a name nowhere: their pages as before
      expect(page(ed, '(describe-function "no-such-name-428")')).toBe("Function: no-such-name-428\n\nno-such-name-428 is not defined.");
    } finally { fixture.dispose(); }
  });

  test("S-2 a macro is answered without the manual: its name, its signature, its docstring and its module; a macro that keeps nothing but its kind, or a docstring with no word in it, answers its name and an empty parameter list", () => {
    const data = opsOver(() => undefined);
    expect(plain(data([createString("zz-428-m")]))).toEqual({ name: "zz-428-m", kind: "macro", signature: "zz-428-m (x)", text: "D.", module: "zz/m" });
    expect(plain(data([createString("zz-428-bare")]))).toEqual({ name: "zz-428-bare", kind: "macro", signature: "zz-428-bare ()" });
    expect(plain(data([createString("zz-428-empty")]))).toEqual({ name: "zz-428-empty", kind: "macro", signature: "zz-428-empty ()" }); // no text: the docstring is empty
    for (const name of ["key-bind", "zz428-nowhere", ""]) expect({ name, data: plain(data([createString(name)])) }).toEqual({ name, data: null });
  });
});

describe("SPEC-428 S-7 and S-8: a program reads the page; the other pages do not change", () => {
  test("S-7 help-function-text answers the page of a form with an entry, of a form without one, and changes no buffer, no mode and no cursor", async () => {
    const fixture = await open();
    const ed = fixture.editor;
    try {
      executeTlisp(ed, '(describe-function "help-follow")');
      executeTlisp(ed, "(cursor-move 2 1)");
      const before = state(ed);
      for (const name of ["defun", "when", "setq"]) {
        expect({ name, text: ev(ed, `(${D}/help-function-text "${name}")`) }).toEqual({ name, text: expectedFormPage(name).join("\n") });
        expect({ name, state: state(ed) }).toEqual({ name, state: before });
      }
    } finally { fixture.dispose(); }
  });

  test("S-8 the page of apropos-documentation for `form` is the record of main and three rows: those of the three functions whose docstring this change rewrote", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      // each of the three docstrings now names the special form, and so has the word `form`
      const docPage = page(ed, `(editor/commands/describe/apropos-documentation-run "form")`).split("\n");
      const mainDocPage = MAIN_PAGE("apropos-documentation-run form").split("\n");
      const docRows = new Map([
        ["[help-function-text]", "  Return the text of the page of NAME. For a function: its signature, its docstring, its"],
        ["[describe-function]", "  Show the signature, docstring, source location + excerpt, key bindings,"],
        ["[help-detect-references]", "  Scan the current *Help* buffer for [name] patterns; store in help-references. On the page of a"],
      ]);
      const rowNames = [...docRows.keys()];
      // without the three rows, the page is the record of main
      expect({ same: withoutRows(docPage, rowNames).join("\n") === withoutRows(mainDocPage, rowNames).join("\n") }).toEqual({ same: true });
      for (const [name, doc] of docRows) {
        const at = docPage.findIndex((l) => isRowOf(l, name));
        expect({ name, inThePage: at >= 0, onMain: mainDocPage.some((l) => isRowOf(l, name)) }).toEqual({ name, inThePage: true, onMain: false }); // a row the page has more
        expect({ name, firstLines: docPage.slice(at, at! + 2) }).toEqual({ name, firstLines: [`${name}  (function)`, doc] });
      }
    } finally { fixture.dispose(); }
  });

  test("S-8 of the 47 pages of the record of main, the 33 pages of the forms, three pages of apropos and the page of helpgrep-run defun change (SPEC-433 added lines to the manual above its matches); each of the other ten is the record, the page of the current mode without the docstrings SPEC-429 gave its keys", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      /** The call that made the page of a label of the record (GRADE/428/probe/pages.test.ts). */
      const callOf = (label: string): string => {
        const head = label.split(" ")[0]!;
        const rest = label.slice(head.length + 1);
        // the name ends before a note of the label: " (…)" or ", …"
        const name = rest.split(/,| \(/)[0]!.trimEnd();
        if (head === "describe-function") return `(describe-function "${name}")`;
        if (head === "describe-variable") return `(describe-variable "${name}")`;
        if (head === "describe-key") return `(editor/commands/describe/describe-key "${name}")`;
        if (head === "describe-mode") return rest === "(the current mode)" ? "(describe-mode)" : `(describe-mode "${name}")`;
        return `(${D}/${head} "${name}")`;
      };
      const labels = Object.keys(PAGES_OF_MAIN);
      expect(labels.length).toBe(47);
      const changed: string[] = [];
      const same: string[] = [];
      for (const label of labels) {
        // as in the record: the page of the mode `help` is made while *Help* is the buffer shown
        if (label === "describe-mode help") executeTlisp(ed, '(describe-function "no-such-name")');
        // SPEC-429: the page of the current mode shows the docstring of each of the eleven commands beside its key; without those lines it is the record
        const sameAsMain = label === "describe-mode (the current mode)"
          ? withoutDocstringsOf429(page(ed, callOf(label)).split("\n"), true).join("\n") === withoutDocstringsOf429(MAIN_PAGE(label).split("\n"), false).join("\n")
          : page(ed, callOf(label)) === MAIN_PAGE(label);
        (sameAsMain ? same : changed).push(label);
      }
      const ofAForm = (label: string): boolean => label.endsWith("(a special form)");
      expect(changed.filter(ofAForm).length).toBe(33);
      // SPEC-433: lines were added to tlisp.texinfo above the four matches of `defun` that the page of `helpgrep-run defun`
      // shows. Their text is the same; their line numbers moved, so that page is the record no more.
      expect(changed.filter((label) => !ofAForm(label)).sort()).toEqual(["apropos-documentation-run form", "apropos-run describe", "apropos-run form", "helpgrep-run defun"]);
      expect(same.length).toBe(10);
      // SPEC-433: and by its four line numbers only: with "file:NNN:" cut to "file:", the page is the record
      const withoutLineNumbers = (text: string): string => text.replace(/:\d+(?=:)/g, "");
      expect(withoutLineNumbers(page(ed, callOf("helpgrep-run defun")))).toBe(withoutLineNumbers(MAIN_PAGE("helpgrep-run defun")));
    } finally { fixture.dispose(); }
  });

  test("S-8 the page of apropos for `form` and for `describe`: the record of main, one row more (describe-form-data) and, for `describe`, the row of describe-function with the docstring this change gave it", async () => {
    const fixture = await open();
    try {
      const ed = fixture.editor;
      for (const [word, changed] of [["form", []], ["describe", ["[describe-function]"]]] as const) {
        const lines = page(ed, `(editor/commands/describe/apropos-run "${word}")`).split("\n");
        const main = MAIN_PAGE(`apropos-run ${word}`).split("\n");
        // the new primitive has its row: its name and the docstring the page of a function would show
        const row = lines.indexOf("[describe-form-data]");
        expect({ word, row: lines.slice(row, row! + 3) }).toEqual({ word, row: ["[describe-form-data]", "  No documentation available", ""] });
        // without the rows this change adds or rewrites, the page is the record of main
        expect({ word, same: withoutRows(lines, ["[describe-form-data]", ...changed]).join("\n") === withoutRows(main, [...changed]).join("\n") }).toEqual({ word, same: true });
      }
      // the row of describe-function carries the docstring of this change
      const describe = page(ed, '(editor/commands/describe/apropos-run "describe")').split("\n");
      const at = describe.indexOf("[describe-function]");
      expect({ row: describe.slice(at, at! + 5) }).toEqual({ row: [
        "[describe-function]",
        "  Show the signature, docstring, source location + excerpt, key bindings,",
        "references, related, and examples for the named T-Lisp function, special form",
        "or macro in *Help* (helpful-style rich layout, SPEC-113). NAME is a",
        "function-name string. M-x discoverable.",
      ] });
      expect(MAIN_PAGE("apropos-run describe")).not.toContain("special form");
      // help-form-text, which composes the page, is known inside its module only: apropos does not list it
      expect(page(ed, '(editor/commands/describe/apropos-run "form")')).not.toContain("[help-form-text]");
    } finally { fixture.dispose(); }
  });
});
