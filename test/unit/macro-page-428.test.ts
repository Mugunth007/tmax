/**
 * @file macro-page-428.test.ts
 * @description #428 / SPEC-428 (RFC-052, phase 5, section 6.5): a macro has a page. `defmacro` keeps the
 * docstring, the parameters and the definition location on the macro value (S-4); `describe-form-data`
 * answers them for a macro (S-5); the page is the page of a function with `Macro:` in the title (S-6);
 * a program reads it (S-7); its faces are those of the page of a function (S-9).
 *
 * Three macros come from a file of a module that this test writes in its own private temp folder and
 * puts on the path of the modules (`TLISP_PATH`); the six of the core come from the test framework,
 * loaded as the daemon loads it.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Editor } from "../../src/editor/editor.ts";
import { createEditorFixture, executeTlisp, type EditorFixture } from "../helpers/editor-fixture.ts";
import { loadTrtFramework } from "../../src/tlisp/trt/bootstrap.ts";
import type { FaceSpans } from "../../src/core/contracts/editor.ts";
import type { SourceRevision } from "../../src/tlisp/source-identity.ts";

const REPO = join(import.meta.dir, "../..");
const CORE = join(REPO, "src/tlisp/core");
const D = "editor/commands/describe";
const NO_DOC = "No documentation available";

type Location = { line: number; column: number; source?: SourceRevision };
type MacroValue = { type: "macro"; name?: string; docstring?: string; parameters?: string[]; definitionLocation?: Location };
type EitherOf<T> = { _tag: "Left"; left: { variant: string; message: string } } | { _tag: "Right"; right: T };

/** The file of the module of the test: three macros and one more under the name of a function. */
const MODULE_TEXT = [
  "(defmodule zz428/macros",
  "  (export zz-428-twice zz-428-plain zz-428-both)",
  "  (defmacro zz-428-twice (x)",
  '    "Double X."',
  "    `(* 2 ,x))",
  "  (defmacro zz-428-plain (a &rest body)",
  "    `(progn ,a ,@body))",
  "  (defmacro zz-428-private (x) x)",
  '  (defmacro zz-428-both (x) "The macro." x)',
  '  (provide "zz428/macros"))',
  "",
].join("\n");

/** A T-Lisp form evaluated as a program evaluates it: in the global scope. Its answer as a plain value, or `ERROR …`. */
const ev = (ed: Editor, form: string): unknown => {
  const r = ed.getInterpreter().execute(form) as EitherOf<unknown>;
  if (r._tag === "Left") return `ERROR ${r.left.variant}: ${r.left.message}`;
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
/** The text of the *Help* buffer with the folder of the module of the test replaced by `<dir>`. */
const helpText = (ed: Editor, dir: string): string => String(ev(ed, '(progn (buffer-switch "*Help*") (buffer-text))')).split(dir).join("<dir>").replace(/\n$/, "");
/** The page a call shows. The call must answer `*Help*`: a call that fails is not compared with the text before it. */
const page = (ed: Editor, dir: string, call: string): string => {
  expect({ call, answer: ev(ed, call) }).toEqual({ call, answer: "*Help*" });
  return helpText(ed, dir);
};
const formData = (ed: Editor, name: string): unknown => ev(ed, `(describe-form-data "${name}")`);
/** Every list of a parsed file, at any depth. */
const listsOf = (form: unknown, out: { value: unknown[] }[] = []): { value: unknown[] }[] => {
  const x = form as { type?: string; value?: unknown } | null;
  if (!x || typeof x !== "object" || x.type !== "list" || !Array.isArray(x.value)) return out;
  out.push(x as { value: unknown[] });
  for (const element of x.value as unknown[]) listsOf(element, out);
  return out;
};
const isString = (v: unknown): v is { type: "string"; value: string } => typeof v === "object" && v !== null && (v as { type: string }).type === "string";
const symbolOf = (v: unknown): string => String((v as { value: unknown }).value);

/** An editor with the real core bindings and, on its path of modules, a folder that holds `MODULE_TEXT`. */
const openWithModule = async (text = MODULE_TEXT): Promise<{ fixture: EditorFixture; dir: string; file: string }> => {
  const dir = mkdtempSync(join(tmpdir(), "m428-"));
  mkdirSync(join(dir, "zz428"));
  const file = join(dir, "zz428", "macros.tlisp");
  writeFileSync(file, text);
  const previous = process.env.TLISP_PATH;
  process.env.TLISP_PATH = dir;
  let fixture: EditorFixture;
  try {
    fixture = await createEditorFixture({ initialContent: "one\ntwo\n", bufferName: "a.txt" });
    expect(ev(fixture.editor, '(require-module "zz428/macros")')).not.toBe(expect.stringMatching(/^ERROR/));
  } finally {
    if (previous === undefined) delete process.env.TLISP_PATH; else process.env.TLISP_PATH = previous;
  }
  return { fixture, dir, file };
};
const closeModule = (opened: { fixture: EditorFixture; dir: string }): void => {
  opened.fixture.dispose();
  rmSync(opened.dir, { recursive: true, force: true });
};
/** The value of the macro NAME: in the chain of the global environment, then in the environment of a loaded
 *  module. A binding of another kind under the name (a function) is not it. */
const macroValue = (ed: Editor, name: string): MacroValue | undefined => {
  const interp = ed.getInterpreter() as unknown as { globalEnv: { bindings: Map<string, MacroValue> }; moduleRegistry: { listModules(): { env: { bindings: Map<string, MacroValue> } }[] } };
  const isMacro = (value: MacroValue | undefined): value is MacroValue => value?.type === "macro";
  for (let env: { bindings: Map<string, MacroValue>; parent?: { bindings: Map<string, MacroValue>; parent?: unknown } } | undefined = interp.globalEnv; env; env = env.parent as typeof env) {
    const value = env.bindings.get(name);
    if (isMacro(value)) return value;
  }
  for (const record of interp.moduleRegistry.listModules()) {
    const value = record.env.bindings.get(name);
    if (isMacro(value)) return value;
  }
  return undefined;
};

describe("SPEC-428 S-4: a macro keeps its docstring, its parameters and its location", () => {
  test("S-4 a macro defined at the global scope with a docstring keeps it, its parameters as written and the place of its name; one defined without a docstring keeps its parameters and its place, and no docstring", async () => {
    const fixture = await createEditorFixture({ initialContent: "one\n", bufferName: "a.txt" });
    const ed = fixture.editor;
    try {
      const source = '\n(defmacro zz428-m (x y &rest more) "The doc." `(+ ,x ,y))\n(defmacro zz428-bare (a) a)';
      expect(ev(ed, source)).toBe("zz428-bare");
      const m = macroValue(ed, "zz428-m")!;
      expect({ type: m.type, name: m.name, docstring: m.docstring, parameters: m.parameters }).toEqual({ type: "macro", name: "zz428-m", docstring: "The doc.", parameters: ["x", "y", "&rest", "more"] });
      // the name is on the second line of the text, at the column after "(defmacro "
      const nameAt = source.indexOf("zz428-m ");
      expect(m.definitionLocation).toEqual({ line: source.slice(0, nameAt).split("\n").length - 1, column: nameAt - (source.lastIndexOf("\n", nameAt) + 1), source: m.definitionLocation?.source });
      expect(m.definitionLocation?.source?.identity).toEqual({ module: "<string>", origin: "string", location: "<string>" });
      expect(m.definitionLocation?.source?.text).toBe(source);
      const bare = macroValue(ed, "zz428-bare")!;
      expect({ type: bare.type, docstring: bare.docstring, parameters: bare.parameters }).toEqual({ type: "macro", docstring: undefined, parameters: ["a"] });
      expect(bare.definitionLocation?.line).toBe(2);
    } finally { fixture.dispose(); }
  });

  test("S-4 a macro defined in the file of a module keeps the same three, and its revision is that file", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      const m = macroValue(ed, "zz-428-twice")!;
      expect({ type: m.type, name: m.name, docstring: m.docstring, parameters: m.parameters }).toEqual({ type: "macro", name: "zz-428-twice", docstring: "Double X.", parameters: ["x"] });
      const nameAt = MODULE_TEXT.indexOf("zz-428-twice (x)");
      expect({ line: m.definitionLocation?.line, column: m.definitionLocation?.column }).toEqual({ line: MODULE_TEXT.slice(0, nameAt).split("\n").length - 1, column: nameAt - (MODULE_TEXT.lastIndexOf("\n", nameAt) + 1) });
      expect({ line: m.definitionLocation?.line, column: m.definitionLocation?.column }).toEqual({ line: 2, column: 12 }); // the third line of the file, written here once
      expect(m.definitionLocation?.source?.identity.location).toBe(opened.file);
      expect(m.definitionLocation?.source?.text).toBe(MODULE_TEXT);
      // a macro without a docstring keeps its parameters and its place, and no docstring
      const plain = macroValue(ed, "zz-428-plain")!;
      expect({ docstring: plain.docstring, parameters: plain.parameters, line: plain.definitionLocation?.line }).toEqual({ docstring: undefined, parameters: ["a", "&rest", "body"], line: 5 });
    } finally { closeModule(opened); }
  });

  test("S-4 the six defmacro forms under src/tlisp/core: each has one body form and at most a docstring before it; loaded as the daemon loads the framework, each macro value keeps its parameters and the place of its name", async () => {
    const fixture = await createEditorFixture({ initialContent: "one\n", bufferName: "a.txt" });
    const ed = fixture.editor;
    try {
      const interp = ed.getInterpreter() as unknown as { parser: { parseProgram(text: string): EitherOf<{ value: unknown }[]> } };
      const files = readdirSync(CORE, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tlisp")).sort();
      /** Every (defmacro …) form of the core: its file, the text of the file, its name and its arguments. */
      const forms: { file: string; text: string; name: string; args: unknown[] }[] = [];
      for (const file of files) {
        const text = readFileSync(join(CORE, file), "utf8");
        const parsed = interp.parser.parseProgram(text);
        if (parsed._tag !== "Right") throw new Error(`${file} does not parse: ${JSON.stringify(parsed.left)}`);
        for (const form of parsed.right) for (const list of listsOf(form.value)) {
          const [head, name, ...rest] = list.value as unknown[];
          if (!head || (head as { value?: unknown }).value !== "defmacro") continue;
          forms.push({ file, text, name: symbolOf(name), args: rest });
        }
      }
      const byName = Object.fromEntries(forms.map((f) => [f.name, f]));
      expect(forms.map((f) => f.name).sort()).toEqual(["defassertion", "deftest", "deftest-async", "trt-run", "trt-run-json", "use-fixtures"]);
      /** Every macro value the editor holds: in the chain of the global environment and in the environment of every module. */
      const macroValues = (): string[] => {
        const interp = ed.getInterpreter() as unknown as { globalEnv: { bindings: Map<string, MacroValue>; parent?: { bindings: Map<string, MacroValue>; parent?: unknown } }; moduleRegistry: { listModules(): { name: string; env: { bindings: Map<string, MacroValue> } }[] } };
        const names: string[] = [];
        for (let env = interp.globalEnv; env; env = env.parent as typeof env) for (const [name, value] of env.bindings) if (value?.type === "macro") names.push(name);
        for (const record of interp.moduleRegistry.listModules()) for (const [name, value] of record.env.bindings) if (value?.type === "macro") names.push(`${record.name}/${name}`);
        return names.sort();
      };
      // before the framework is loaded, the editor holds no macro value at all (every binding of every
      // environment is read, not the one name the framework defines first)
      expect(macroValue(ed, "deftest")).toBeUndefined();
      expect(macroValues()).toEqual([]);
      expect(await loadTrtFramework(ed.getInterpreter())).toBe(true);
      // after it: the six, and no other
      expect(macroValues()).toEqual(["deftest", "deftest-async", "editor/trt/assertions/defassertion", "trt-run", "trt-run-json", "use-fixtures"]);
      const wrong: string[] = [];
      for (const [name, form] of Object.entries(byName)) {
        // the form: a parameter list, then one body form, with a docstring before it or without
        const [params, ...tail] = form.args;
        const fourthIsString = tail.length === 2 && isString(tail[0]!);
        if (!(params && (params as { type: string }).type === "list")) wrong.push(`${name}: no parameter list`);
        if (tail.length !== 1 && !fourthIsString) wrong.push(`${name}: ${tail.length} elements after the parameters`);
        const value = macroValue(ed, name);
        if (!value) { wrong.push(`${name}: no macro value once the framework is loaded`); continue; }
        const parameters = ((params as { value: { value: unknown }[] }).value).map((p) => symbolOf(p));
        const docstring = fourthIsString ? (tail[0] as { value: string }).value : undefined;
        // the form begins at the first cell of its line: a comment that names it begins with a semicolon
        const nameAt = new RegExp(`^\\(defmacro ${name}\\b`, "m").exec(form.text)!.index;
        const line = form.text.slice(0, nameAt).split("\n").length - 1;
        const column = nameAt - (form.text.lastIndexOf("\n", nameAt) + 1) + "(defmacro ".length;
        const location = value.definitionLocation;
        if (JSON.stringify([value.docstring, value.parameters, location?.line, location?.column, location?.source !== undefined]) !== JSON.stringify([docstring, parameters, line, column, true])) {
          wrong.push(`${name}: keeps ${JSON.stringify([value.docstring, value.parameters, location?.line, location?.column, location?.source !== undefined])}, the form says ${JSON.stringify([docstring, parameters, line, column])}`);
        }
      }
      expect(wrong).toEqual([]);
    } finally { fixture.dispose(); }
  });
});

describe("SPEC-428 S-5: describe-form-data for a macro", () => {
  test("S-5 a macro a module exports answers kind macro, its signature, its docstring and its module, by its bare name and by module/name; one without a docstring answers no text", async () => {
    const opened = await openWithModule();
    try {
      const ed = opened.fixture.editor;
      const twice = { name: "zz-428-twice", kind: "macro", signature: "zz-428-twice (x)", text: "Double X.", module: "zz428/macros" };
      expect(formData(ed, "zz-428-twice")).toEqual(twice);
      expect(formData(ed, "zz428/macros/zz-428-twice")).toEqual(twice);
      expect(formData(ed, "zz-428-plain")).toEqual({ name: "zz-428-plain", kind: "macro", signature: "zz-428-plain (a &rest body)", module: "zz428/macros" });
    } finally { closeModule(opened); }
  });

  test("S-5 a macro defined at the global scope answers the same without a module; the framework loaded, the five macros it defines at the global scope answer", async () => {
    const fixture = await createEditorFixture({ initialContent: "one\n", bufferName: "a.txt" });
    const ed = fixture.editor;
    try {
      expect(ev(ed, '(defmacro zz428-global (x) "Global." x)')).toBe("zz428-global");
      expect(formData(ed, "zz428-global")).toEqual({ name: "zz428-global", kind: "macro", signature: "zz428-global (x)", text: "Global." });
      expect(await loadTrtFramework(ed.getInterpreter())).toBe(true);
      expect(formData(ed, "deftest")).toEqual({ name: "deftest", kind: "macro", signature: "deftest (name params &rest body)" });
      for (const [name, signature] of [["deftest-async", "deftest-async (name params &rest body)"], ["trt-run", "trt-run (&rest args)"], ["trt-run-json", "trt-run-json (&rest args)"], ["use-fixtures", "use-fixtures (&rest names)"]] as const) {
        expect({ name, data: formData(ed, name) }).toEqual({ name, data: { name, kind: "macro", signature } });
      }
    } finally { fixture.dispose(); }
  });

  test("S-5 a function, a variable, a name nowhere, the empty name and a macro only its module defines answer nil; a wrong call is an error", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      // the private macro is defined (the next row is not vacuous) and reached by no name
      expect(macroValue(ed, "zz-428-private")?.type).toBe("macro");
      for (const name of ["zz-428-private", "zz428/macros/zz-428-private", "help-follow", "key-bind", "help-buffer-name", "zz428-nowhere", ""]) {
        expect({ name, data: formData(ed, name) }).toEqual({ name, data: null });
      }
      for (const call of ["(describe-form-data)", '(describe-form-data "a" "b")', "(describe-form-data 1)", "(describe-form-data defun)", "(describe-form-data nil)"]) {
        expect({ call, answer: ev(ed, call) }).toEqual({ call, answer: expect.stringMatching(/^ERROR /) });
      }
    } finally { closeModule(opened); }
  });
});

describe("SPEC-428 S-6 and S-7: the page of a macro; a program reads it", () => {
  test("S-6 the page of a macro of a module: Macro in the title, the signature with its parameters, the docstring, the module, the source and the references", async () => {
    const opened = await openWithModule();
    try {
      expect(page(opened.fixture.editor, opened.dir, '(describe-function "zz-428-twice")')).toBe([
        "Macro: zz-428-twice",
        "",
        "zz-428-twice (x)",
        "",
        "Double X.",
        "",
        "From module: zz428/macros",
        "",
        "— Source —",
        "<dir>/zz428/macros.tlisp:3",
        "",
        "  (defmacro zz-428-twice (x)",
        '    "Double X."',
        "    `(* 2 ,x))",
        "  (defmacro zz-428-plain (a &rest body)",
        "    `(progn ,a ,@body))",
        "  (defmacro zz-428-private (x) x)",
        "",
        "— References —",
        "zz428/macros",
      ].join("\n"));
    } finally { closeModule(opened); }
  });

  test("S-6 a macro without a docstring says No documentation available, the line the page of a function without one says", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      expect(page(opened.fixture.editor, opened.dir, '(describe-function "zz-428-plain")')).toBe([
        "Macro: zz-428-plain",
        "",
        "zz-428-plain (a &rest body)",
        "",
        NO_DOC,
        "",
        "From module: zz428/macros",
        "",
        "— Source —",
        "<dir>/zz428/macros.tlisp:6",
        "",
        "  (defmacro zz-428-plain (a &rest body)",
        "    `(progn ,a ,@body))",
        "  (defmacro zz-428-private (x) x)",
        '  (defmacro zz-428-both (x) "The macro." x)',
        '  (provide "zz428/macros"))',
        "",
        "",
        "— References —",
        "zz428/macros",
      ].join("\n"));
      // the page of a function without a docstring and without an entry in the table says the same line
      const functionPage = page(ed, opened.dir, '(describe-function "split-window-below")').split("\n");
      expect({ title: functionPage[0], line: functionPage[4] }).toEqual({ title: "Function: split-window-below", line: NO_DOC });
    } finally { closeModule(opened); }
  });

  test("S-6 the page of a macro defined at the global scope has no module, no source and no references; deftest, once the framework is loaded, has its page", async () => {
    const fixture = await createEditorFixture({ initialContent: "one\n", bufferName: "a.txt" });
    const ed = fixture.editor;
    try {
      expect(ev(ed, '(defmacro zz428-global (x) "Global." x)')).toBe("zz428-global");
      expect(page(ed, REPO, '(describe-function "zz428-global")')).toBe(`Macro: zz428-global\n\nzz428-global (x)\n\nGlobal.`);
      // on main the page of deftest said that it is not defined
      expect(await loadTrtFramework(ed.getInterpreter())).toBe(true);
      const lines = page(ed, REPO, '(describe-function "deftest")').split("\n");
      expect(lines.slice(0, 5)).toEqual(["Macro: deftest", "", "deftest (name params &rest body)", "", NO_DOC]);
      // no loaded module holds the form of deftest: the page has no Source section
      expect(lines).not.toContain("— Source —");
    } finally { fixture.dispose(); }
  });

  test("S-6 a function and a macro under one name: the page is the page of the function, and the primitive answers nil", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      expect(ev(ed, '(defun zz-428-both (x) "The function." x)')).toBe("zz-428-both");
      expect(macroValue(ed, "zz-428-both")?.type).toBe("macro");
      expect(formData(ed, "zz-428-both")).toBeNull();
      const lines = page(ed, opened.dir, '(describe-function "zz-428-both")').split("\n");
      expect(lines.slice(0, 5)).toEqual(["Function: zz-428-both", "", "[zz-428-both] (x)", "", "The function."]);
    } finally { closeModule(opened); }
  });

  test("S-7 help-function-text answers the page of a macro, by its bare name and by module/name, and changes no buffer, no mode and no cursor", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      executeTlisp(ed, '(describe-function "help-follow")');
      executeTlisp(ed, "(cursor-move 2 1)");
      const shown = page(ed, opened.dir, '(describe-function "zz-428-twice")');
      const before = state(ed); // after the page is shown: the calls that make the text change nothing from here
      for (const name of ["zz-428-twice", "zz428/macros/zz-428-twice"]) {
        const text = String(ev(ed, `(${D}/help-function-text "${name}")`)).split(opened.dir).join("<dir>");
        expect({ name, text }).toEqual({ name, text: shown });
        expect({ name, state: state(ed) }).toEqual({ name, state: before });
      }
    } finally { closeModule(opened); }
  });
});

describe("SPEC-428 S-9: the faces of the page of a macro", () => {
  const HEADING = { bold: true };
  const LINK = { fg: "#61afef" };
  const PATH = { fg: "#61afef", underline: true };
  const spansOf = (editor: Editor): FaceSpans => {
    const spans = (editor.getState() as { faceSpans?: FaceSpans }).faceSpans;
    if (!spans) throw new Error("the state of the editor has no faceSpans");
    return spans;
  };
  const styleAt = (spans: FaceSpans, line: number, column: number): unknown => spans[line]?.find((s) => s.start <= column && column < s.end)?.style;
  const line = (editor: Editor, n: number): string => String(executeTlisp(editor, `(buffer-line ${n})`).value);

  test("S-9 the page of a macro: its title and the titles of its sections are bold, the path of the Source line is blue and underlined, and no other cell has a face", async () => {
    const opened = await openWithModule();
    const ed = opened.fixture.editor;
    try {
      page(ed, opened.dir, '(describe-function "zz-428-twice")');
      const spans = spansOf(ed);
      const count = Number(executeTlisp(ed, "(buffer-line-count)").value);
      const titles = new Set<number>();
      let pathLine = -1;
      for (let n = 0; n < count; n++) {
        const text = line(ed, n);
        if (n === 0 || /^— .*—$/.test(text)) titles.add(n);
        if (text === "— Source —") pathLine = n + 1;
      }
      expect([...titles].sort((a, b) => a - b)).toEqual([0, 8, 18]); // the title of the page, Source, References
      expect(line(ed, pathLine).split(opened.dir).join("<dir>")).toBe("<dir>/zz428/macros.tlisp:3");
      const seen = { title: 0, path: 0, other: 0 };
      for (let n = 0; n < count; n++) {
        const text = line(ed, n);
        for (const span of spans[n] ?? []) {
          if (titles.has(n) && span.start === 0 && span.end === text.length) {
            expect({ n, style: span.style }).toEqual({ n, style: HEADING });
            seen.title++;
          } else if (n === pathLine && span.start === 0 && span.end === text.length) {
            expect({ n, style: span.style }).toEqual({ n, style: PATH });
            seen.path++;
          } else {
            seen.other++;
          }
        }
      }
      expect(seen).toEqual({ title: 3, path: 1, other: 0 });
      expect(line(ed, pathLine).startsWith(opened.dir)).toBe(true);
      expect(styleAt(spans, 4, 0)).toBeUndefined(); // the docstring has no face
    } finally { closeModule(opened); }
  });

  test("S-9 a macro whose docstring names a function: the name in brackets has the colour of a link, brackets included", async () => {
    const opened = await openWithModule('(defmodule zz428/macros (export zz-428-says) (defmacro zz-428-says (x) "Calls help-follow twice." x) (provide "zz428/macros"))' + "\n");
    const ed = opened.fixture.editor;
    try {
      page(ed, opened.dir, '(describe-function "zz-428-says")');
      const spans = spansOf(ed);
      expect(line(ed, 4)).toBe("Calls [help-follow] twice.");
      expect(styleAt(spans, 4, 6)).toEqual(LINK);
      expect(styleAt(spans, 4, 18)).toEqual(LINK);
      expect(styleAt(spans, 4, 19)).toBeUndefined();
      // Tab puts the cursor on the name, inside the sentence; Enter follows it
      await ed.handleKey("Tab");
      expect(ev(ed, "(list (cursor-line) (cursor-column))")).toEqual([4, 7]);
      expect(ev(ed, "(symbol-at-point)")).toBe("help-follow");
      await ed.handleKey("Enter");
      expect(String(ev(ed, "(buffer-line 0)"))).toBe("Function: help-follow");
    } finally { closeModule(opened); }
  });
});
