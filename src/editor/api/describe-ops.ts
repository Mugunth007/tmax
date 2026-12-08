/**
 * @file describe-ops.ts
 * @description SPEC-083 — self-documentation primitives.
 *
 * Factual introspection primitives backing the Emacs-style `describe-*`
 * command surface. Each primitive answers a factual question (what command
 * does this key run, what is this variable's value, what does this mode bind)
 * and returns a structured value; all editor LOGIC (rendering to the `*Help*`
 * buffer, minibuffer prompts, mode switching) lives in
 * `src/tlisp/core/commands/describe.tlisp`.
 *
 * These primitives deliberately do NOT mutate editor state. They read three
 * things the editor owns and threads in via accessors (mirroring the
 * `createMajorModeOps(getCurrentMajorMode)` injection pattern, since
 * `keyMappings`, `resolveCallable`, and the global environment are NOT on the
 * `EditorAPIContext`):
 *
 * - the editor's `keyMappings` map (key → KeyMapping[]),
 * - the editor's `resolveCallable(name)` callable resolver (returns the
 *   function value + module origin for a command name), and
 * - the editor's `collectVisibleGlobalBindings()` snapshot (the variable
 *   environment chain, used by `describe-variable`).
 *
 * Plus the deterministic state reads `getMode` / `getCurrentMajorMode`
 * available through {@link EditorModelAccess} / ctx callbacks.
 *
 * The existing `describe-key` / `describe-function` on `editor.ts` are
 * `defineRaw` calls; this module provides the SPEC-083-shaped primitives the
 * T-Lisp command library composes. The legacy `describe-key` on `editor.ts`
 * answers what `describe-key-data` answers, in its list of four (RFC-052
 * section 7) — the signatures below are the source of truth for what the
 * T-Lisp layer calls.
 */

import type { TLispValue, TLispFunctionImpl, TLispFunction, TLispMacro, TLispEnvironment } from "../../tlisp/types.ts";
import { createNil, createString, createList, createHashmap } from "../../tlisp/values.ts";
import { SPECIAL_FORMS } from "../../tlisp/evaluator/special-form-dispatch.ts";
import { manualEntry } from "./info-nodes.ts";
import { Either } from "../../utils/task-either.ts";
import { validateArgsCount, validateArgType } from "../../utils/validation.ts";
import { createValidationError, AppError } from "../../error/types.ts";
import type { KeyMapping } from "../key-resolution.ts";
import { getDocumentation, formatDocumentation, docstringOf } from "./documentation.ts";
import type { ModuleRecord } from "../../tlisp/module-registry.ts";
import { stringWidth } from "../../frontend/render/width.ts";

/** The most elements of a list or a hashmap that `formatValue` writes, and the most levels it goes down. */
const FORMAT_VALUE_ELEMENTS = 50;
const FORMAT_VALUE_DEPTH = 20;

/** A value as one word: a string with its quotes, a number, a symbol, t and nil as they are, a
 *  function as #<function NAME>. A collection here is only reached at the limit of the levels. */
function valueWord(value: TLispValue): string {
  if (value.type === "string") {
    return '"' + (value.value as string).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r") + '"';
  }
  if (value.type === "nil") return "nil";
  if (value.type === "boolean") return value.value ? "t" : "nil";
  if (value.type === "function" || value.type === "macro") {
    // a defun carries its name on the function value; a lambda has none
    const name = (value as { name?: string }).name ?? (value.value as { name?: string } | undefined)?.name;
    return "#<function " + (name ? name : "anonymous") + ">";
  }
  if (value.type === "promise") return "#<promise>";
  return String(value.value);
}

function isCollection(value: TLispValue): boolean {
  return value.type === "list" || value.type === "hashmap";
}

/** The parts a collection writes: the first fifty in order (its elements, or the keys and the values
 *  of a hashmap in the order it holds them), and how many it has in all. A hashmap with more than
 *  twenty-five pairs is not walked past its twenty-fifth pair: the count comes from its size. */
function collectionParts(value: TLispValue): { open: string; close: string; parts: TLispValue[]; total: number } | null {
  if (value.type === "list") {
    const items = value.value as TLispValue[];
    return { open: "(", close: ")", parts: items.slice(0, FORMAT_VALUE_ELEMENTS), total: items.length };
  }
  if (value.type === "hashmap") {
    const map = value.value as Map<string, TLispValue>;
    const parts: TLispValue[] = [];
    let pairs = 0;
    for (const [key, item] of map) {
      parts.push(createString(key), item);
      // the limit is read AFTER a pair is kept and BEFORE the next is fetched
      if (++pairs >= FORMAT_VALUE_ELEMENTS / 2) break;
    }
    return { open: "{", close: "}", parts, total: map.size * 2 };
  }
  return null;
}

/**
 * `format-value`: the text of a value (RFC-052, 6.3). WIDTH is the number of cells of the first line,
 * 0 for one line however long. Returns the lines of the value: the first begins where the caller
 * puts it, every line after begins at column INDENT. A collection that fits is one line; one that
 * does not is broken before each element, an element one cell to the right of the opening bracket,
 * and an element that does not fit is broken the same way. WIDTH is the same right edge at every
 * level: a line is written when it ends before that edge, from the column it begins at. An empty
 * collection is always written: `()` and `{}` cannot be broken. The closing bracket of a broken
 * collection is on its last row when that row still ends before the edge, and else on a row of its own.
 */
export function formatValue(value: TLispValue, width: number, indent = 0, depth = 0): string[] {
  // a collection at the last level is written as ... , and is not opened
  if (depth >= FORMAT_VALUE_DEPTH && isCollection(value)) return ["..."];
  const collection = collectionParts(value);
  if (!collection) return [valueWord(value)];
  const parts = collection.parts;
  const leftOut = collection.total - parts.length;
  // a collection inside is written on one line too, as deep as the levels allow
  const words = parts.map((part) => formatValue(part, 0, indent + 1, depth + 1).join(""));
  if (leftOut > 0) words.push("... " + leftOut + " more");
  const oneLine = collection.open + words.join(" ") + collection.close;
  if (parts.length === 0 || width === 0 || indent + stringWidth(oneLine) <= width) return [oneLine];

  // broken: the blocks of the parts, each begun on its own line; the edge of a part is the same edge
  const blocks = parts.map((part) => formatValue(part, width, indent + 1, depth + 1));
  if (leftOut > 0) blocks.push(["... " + leftOut + " more"]);
  const lines: string[] = [];
  blocks.forEach((block, i) => {
    const head = i === 0 ? collection.open : " ".repeat(indent + 1);
    lines.push(head + block[0], ...block.slice(1));
  });
  // the closing bracket goes on the last row when that row still ends before the edge; else it has
  // a row of its own, under the opening bracket (a word is never broken, a bracket never overflows)
  // a block of one row begins at the column of its indent, which the caller writes (a bracket or
  // spaces): that column is counted for that row; the other rows carry their own indentation
  const last = lines.length - 1;
  if (width === 0 || (last === 0 ? indent : 0) + stringWidth(lines[last]!) + 1 <= width) {
    lines[last] = lines[last]! + collection.close;
  } else {
    lines.push(" ".repeat(indent) + collection.close);
  }
  return lines;
}

/**
 * The editor-side callable resolver result: a function value plus the module
 * it came from (when exported from a module). Mirrors the private
 * `Editor.resolveCallable` shape so the editor can pass it straight through.
 */
export interface ResolvedCallable {
  value: TLispValue;
  moduleName?: string;
}

/**
 * Injected accessors the editor supplies to {@link createDescribeOps}. Each is
 * a thin factual query; the primitives below hold no editor-specific knowledge.
 */
export interface DescribeOpsAccess {
  /** The editor's key → mappings table (read-only snapshot is fine). */
  getKeyMappings: () => Map<string, KeyMapping[]>;
  /** Resolve a command/function NAME to its function value + module origin. */
  resolveCallable: (name: string) => ResolvedCallable | undefined;
  /** Snapshot of the visible global variable bindings (name → value). */
  collectVisibleGlobalBindings: () => Map<string, TLispValue>;
  /** The raw global environment (for a single direct `lookup`). */
  globalEnv: TLispEnvironment;
  /** Current editor (minor) mode name. */
  getMode: () => string;
  /** Current buffer's major mode name (e.g. "fundamental"). */
  getCurrentMajorMode: () => string;
  /** The loaded modules, each with the environment that holds the variables its defvar forms
   *  define (RFC-052, 6.3). */
  listModules: () => ModuleRecord[];
  /** The text of a compiled manual (RFC-052, 6.5), by its name (`tlisp`); undefined when its file cannot be read. */
  manualText: (manual: string) => string | undefined;
}

/** Regex matching a `^\(([^\s()]+)\)$` command cell, as used by callable-command-details. */
const COMMAND_CELL = /^\(([^\s()]+)\)$/;

/**
 * Pull the command NAME out of a `mapping.command` string of the form
 * `(name)`. Returns undefined for non-command-cell bindings (e.g. raw eval
 * strings the editor cannot resolve to a named callable).
 */
function commandNameOf(command: string): string | undefined {
  const match = command.match(COMMAND_CELL);
  return match?.[1];
}

/**
 * Resolve the docstring for a bound command: prefer the function value's own
 * `docstring`, fall back to the static `documentation.ts` entry's
 * `description`, then the placeholder. This is the SPEC-083 fix for the
 * previously-hardcoded "No documentation available" slot in `describe-key`.
 */
function resolveCommandDocstring(
  access: DescribeOpsAccess,
  command: string
): string {
  const name = commandNameOf(command);
  if (name) {
    const resolved = access.resolveCallable(name);
    const value = resolved?.value;
    if (value && value.type === "function") {
      const fn = value as TLispFunction;
      if (fn.docstring && fn.docstring.length > 0) return fn.docstring;
    }
    const doc = getDocumentation(name);
    if (doc) return doc.description;
  }
  return "No documentation available";
}

/**
 * Create the SPEC-083 describe-* introspection primitives.
 *
 * Each primitive validates its args, performs the factual lookup, and returns
 * a structured value. The `*Help*` rendering / minibuffer prompting is the
 * T-Lisp layer's job.
 */
export function createDescribeOps(
  access: DescribeOpsAccess
): Map<string, TLispFunctionImpl> {
  const api = new Map<string, TLispFunctionImpl>();

  // Primitives use a `-data` suffix because the user-facing T-Lisp commands
  // (describe-function / describe-mode / describe-variable / describe-key) are
  // defuns in describe.tlisp that wrap these and render to *Help*. A defun and
  // a builtin cannot share a name in the global env without one shadowing the
  // other, so the primitive keeps the structured-data name and the defun owns
  // the canonical command name (SPEC-083 Completion Criteria call these out by
  // their defun names).

  // ── describe-function-data (NAME) → hashmap | nil ─────────────────────
  // Resolves a named callable and returns its name, signature, docstring, and
  // a formatted Documentation block (from documentation.ts) when one exists.
  // Wraps the existing documentation.ts DB; returns nil for an unknown name.
  api.set("describe-function-data", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const countValidation = validateArgsCount(args, 1, "describe-function-data");
    if (Either.isLeft(countValidation)) return Either.left(countValidation.left);

    const nameArg = args[0]!;
    const typeValidation = validateArgType(nameArg, "string", 0, "describe-function-data");
    if (Either.isLeft(typeValidation)) return Either.left(typeValidation.left);

    const name = nameArg.value as string;
    const resolved = access.resolveCallable(name);
    const value = resolved?.value;

    if (!value || value.type !== "function") {
      return Either.right(createNil());
    }
    const fn = value as TLispFunction;

    const displayName = fn.name || name;
    const parameters = fn.parameters ?? [];
    // the docstring of the function, else the description of the table (docstringOf): the same line the
    // list of callable-command-details writes first
    const docstring = docstringOf(name, fn.docstring) ?? "No documentation available";

    const signature = resolved?.moduleName
      ? `${displayName} (${parameters.join(" ")}) — from module ${resolved.moduleName}`
      : `${displayName} (${parameters.join(" ")})`;

    const entry: [string, TLispValue][] = [
      ["name", createString(displayName)],
      ["signature", createString(signature)],
      ["docstring", createString(docstring)],
    ];
    if (fn.source) entry.push(["source", createString(fn.source)]);
    if (resolved?.moduleName) entry.push(["module", createString(resolved.moduleName)]);

    const staticDoc = getDocumentation(name);
    if (staticDoc) {
      entry.push(["documentation", createString(formatDocumentation(staticDoc))]);
      // SPEC-113 (#180) helpful-style sections: Related + Examples.
      if (staticDoc.related.length > 0) {
        entry.push(["related", createList(staticDoc.related.map(r => createString(r)))]);
      }
      if (staticDoc.examples.length > 0) {
        entry.push(["examples", createList(staticDoc.examples.map(e => createString(e)))]);
      }
    }

    // SPEC-113 (#180) helpful-style "Key Bindings" — the keys that invoke this
    // command. Bindings are full T-Lisp expressions (e.g. `(cursor-move ...)`,
    // `(progn (save-buffer ...))`), not just `(name)` cells, so we scan each
    // binding's command string for `(NAME` as the invoked command.
    const keyRe = new RegExp("\\(" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b");
    const keys: string[] = [];
    const seenKey = new Set<string>();
    for (const [key, mappings] of access.getKeyMappings()) {
      if (seenKey.has(key)) continue;
      for (const m of mappings) {
        if (keyRe.test(m.command)) { keys.push(key); seenKey.add(key); break; }
      }
    }
    if (keys.length > 0) entry.push(["keys", createList(keys.map(k => createString(k)))]);

    return Either.right(createHashmap(entry));
  });

  // ── describe-form-data (NAME) → hashmap | nil ──────────────────────────
  // RFC-052, 6.5: the page of a special form or of a macro, as facts. A
  // special form of the table answers first: at the head of a list the
  // evaluator runs the form, whatever else is bound under the name. A macro
  // is reached by the resolver of a name, as a function is. Anything else
  // answers nil.
  api.set("describe-form-data", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const countValidation = validateArgsCount(args, 1, "describe-form-data");
    if (Either.isLeft(countValidation)) return Either.left(countValidation.left);

    const nameArg = args[0]!;
    const typeValidation = validateArgType(nameArg, "string", 0, "describe-form-data");
    if (Either.isLeft(typeValidation)) return Either.left(typeValidation.left);

    const name = nameArg.value as string;
    // by a property of the object itself: a name such as `constructor` is not a form
    const form = Object.hasOwn(SPECIAL_FORMS, name) ? SPECIAL_FORMS[name] : undefined;
    if (form) {
      const manual = access.manualText("tlisp");
      const entry = manual === undefined ? undefined : manualEntry(manual, name);
      const data: [string, TLispValue][] = [
        ["name", createString(name)],
        ["kind", createString("special-form")],
        ["signature", createString(form.description ?? "")],
      ];
      if (entry) {
        data.push(["text", createString(entry.text)], ["node", createString(entry.node)]);
      } else if (manual === undefined) {
        // no text because the manual cannot be read: the page must not say that the manual has no
        // entry (RFC-052, 6.5)
        data.push(["manual", createString("not-installed")]);
      }
      return Either.right(createHashmap(data));
    }

    const resolved = access.resolveCallable(name);
    const value = resolved?.value;
    if (!value || value.type !== "macro") return Either.right(createNil());
    const macro = value as TLispMacro;
    const displayName = macro.name || name;
    const data: [string, TLispValue][] = [
      ["name", createString(displayName)],
      ["kind", createString("macro")],
      ["signature", createString(`${displayName} (${(macro.parameters ?? []).join(" ")})`)],
    ];
    if (macro.docstring) data.push(["text", createString(macro.docstring)]);
    if (resolved?.moduleName) data.push(["module", createString(resolved.moduleName)]);
    return Either.right(createHashmap(data));
  });

  // ── describe-mode-data (&optional mode) → hashmap ─────────────────────
  // Returns the current buffer's major mode, the editor minor mode, and the
  // list of bindings active for the resolved editor mode (each entry:
  // [key command docstring]). docstring is resolved via resolveCallable +
  // documentation.ts, the same path describe-key uses.
  api.set("describe-mode-data", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length > 1) {
      return Either.left(createValidationError(
        "ConstraintViolation",
        "describe-mode-data requires 0 or 1 argument: optional editor mode",
        "args", args, "0 or 1 arguments"
      ));
    }

    let editorMode: string;
    if (args.length === 1) {
      const modeArg = args[0]!;
      if (modeArg.type !== "string") {
        return Either.left(createValidationError(
          "TypeError", "describe-mode-data mode must be a string",
          "mode", String(modeArg.value), "string"
        ));
      }
      editorMode = modeArg.value as string;
    } else {
      editorMode = access.getMode();
    }

    const majorMode = access.getCurrentMajorMode();
    const keyMappings = access.getKeyMappings();

    const bindings: TLispValue[] = [];
    for (const [key, mappings] of keyMappings) {
      for (const mapping of mappings) {
        // A binding is active for the queried mode when it has no mode
        // constraint (global) or its mode matches the editor mode.
        if (mapping.mode && mapping.mode !== editorMode) continue;
        const docstring = resolveCommandDocstring(access, mapping.command);
        bindings.push(createList([
          createString(key),
          createString(mapping.command),
          createString(mapping.mode ?? editorMode),
          createString(docstring),
        ]));
      }
    }

    return Either.right(createHashmap([
      ["editor-mode", createString(editorMode)],
      ["major-mode", createString(majorMode)],
      ["bindings", createList(bindings)],
    ]));
  });

  // ── describe-variable-data (NAME) → hashmap ───────────────────────────
  // Looks NAME up in the visible global environment chain. On hit returns
  // name/value/(optional documentation); on miss returns a hashmap with
  // bound=nil so the T-Lisp layer can render "NAME is not defined".
  api.set("describe-variable-data", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const countValidation = validateArgsCount(args, 1, "describe-variable-data");
    if (Either.isLeft(countValidation)) return Either.left(countValidation.left);

    const nameArg = args[0]!;
    const typeValidation = validateArgType(nameArg, "string", 0, "describe-variable-data");
    if (Either.isLeft(typeValidation)) return Either.left(typeValidation.left);

    const name = nameArg.value as string;
    // the nearest environment of the global chain that DEFINES the name: the global one, or the one of
    // the builtins above it. The value and the docstring are read in that environment, never in two.
    let owner: TLispEnvironment | undefined;
    for (let env: TLispEnvironment | undefined = access.globalEnv; env !== undefined; env = env.parent) {
      if (env.bindings.has(name)) {
        owner = env;
        break;
      }
    }
    const value = owner?.bindings.get(name);

    // The page of a variable that only a module defines (RFC-052, 6.3, defect D2): the global
    // environment first, as before; then the modules that DEFINE the name in their own environment.
    // The lookup of an environment walks up to its parents, so the bindings are read directly.
    const notBound: TLispValue = createHashmap([
      ["name", createString(name)],
      ["bound", createNil()],
    ]);
    if (value === undefined) {
      const defining = access.listModules().filter((record) => record.env.bindings.has(name));
      if (defining.length === 0) return Either.right(notBound);
      if (defining.length > 1) {
        return Either.right(createHashmap([
          ["name", createString(name)],
          ["bound", createString("t")],
          ["modules", createList(defining.map((record) => createString(record.name)))],
        ]));
      }
      const record = defining[0]!;
      return Either.right(variableEntry(name, record.env, record.name));
    }

    return Either.right(variableEntry(name, owner!, undefined) as TLispValue);
  });

  /** The record of one variable: its value, its docstring (the third argument of its defvar, when
   *  it has one), the text of the hand-written table when it has an entry, and the module that
   *  defines it — nil for a variable of the global chain. ENV is the environment that owns the binding. */
  function variableEntry(name: string, env: TLispEnvironment, module: string | undefined): TLispValue {
    const value = env.bindings.get(name)!;
    if (value === undefined) throw new Error(`describe-variable-data: ${name} is not defined in the environment given`);
    const entry: [string, TLispValue][] = [
      ["name", createString(name)],
      ["bound", createString("t")],
      ["value", value],
    ];
    const docstring = env.variableDocstrings?.get(name);
    if (docstring !== undefined) {
      entry.push(["docstring", createString(docstring)]);
    }
    const doc = getDocumentation(name);
    if (doc) {
      entry.push(["documentation", createString(doc.description)]);
    }
    if (module !== undefined) {
      entry.push(["module", createString(module)]);
    }
    return createHashmap(entry);
  }

  // ── describe-variables-list () → list of names ────────────────────────
  // Optional helper for the `describe-variable` minibuffer: returns the names
  // of every visible global binding whose value is NOT a function (i.e. the
  // user variables), so completing-read can offer real variable names — and
  // the same of every loaded module (RFC-052, 6.3): a name appears once.
  api.set("describe-variables-list", (_args: TLispValue[]): Either<AppError, TLispValue> => {
    const names: TLispValue[] = [];
    const seen = new Set<string>();
    for (const [name, value] of access.collectVisibleGlobalBindings()) {
      if (value.type !== "function") {
        seen.add(name);
        names.push(createString(name));
      }
    }
    for (const record of access.listModules()) {
      for (const [name, value] of record.env.bindings) {
        if (value.type !== "function" && !seen.has(name)) {
          seen.add(name);
          names.push(createString(name));
        }
      }
    }
    return Either.right(createList(names));
  });

  // ── format-value (VALUE &optional WIDTH) → string ─────────────────────
  // The value of a variable as the help page writes it (RFC-052, 6.3; the
  // decision of the user on how wide a value is). WIDTH is a number of cells:
  // a collection that fits on one line is written on one line, one that does
  // not is broken before each element. WIDTH nil (or 0) writes one line,
  // however long. A string keeps its quotes; a function is #<function NAME>.
  // At most 50 elements of a list or a hashmap are written, then the last line
  // says how many are left out; nesting is written to 20 levels.
  api.set("format-value", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length < 1 || args.length > 2) {
      throw new Error("format-value takes a value and optionally a width in cells");
    }
    const widthArg = args[1];
    const width = widthArg === undefined || widthArg.type === "nil" ? 0 : widthArg.type === "number" ? (widthArg.value as number) : -1;
    if (width < 0) {
      throw new Error("format-value: the width must be a number of cells or nil");
    }
    return Either.right(createString(formatValue(args[0]!, width).join("\n")));
  });

  // ── describe-key-data (KEY &optional MODE) → hashmap | nil ────────────
  // SPEC-083 fix: the docstring slot is the bound command's REAL docstring
  // (resolved via resolveCallable, falling back to documentation.ts, then the
  // placeholder), not a hardcoded "No documentation available". Named `-data`
  // so the T-Lisp describe-key defun (the user-facing command) can wrap it
  // without shadowing; the legacy editor.ts describe-key answers from here.
  api.set("describe-key-data", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length < 1 || args.length > 2) {
      return Either.left(createValidationError(
        "ConstraintViolation",
        "describe-key-data requires 1 or 2 arguments: key, optional mode",
        "args", args, "1 or 2 arguments"
      ));
    }

    const keyArg = args[0]!;
    if (keyArg.type !== "string") {
      return Either.left(createValidationError(
        "TypeError", "describe-key-data requires a string key",
        "key", String(keyArg.value), "string"
      ));
    }
    const key = keyArg.value as string;

    let mode: string | undefined;
    if (args.length === 2) {
      const modeArg = args[1]!;
      if (modeArg.type !== "string") {
        return Either.left(createValidationError(
          "TypeError", "describe-key mode must be a string",
          "mode", String(modeArg.value), "string"
        ));
      }
      mode = modeArg.value as string;
    } else {
      mode = access.getMode();
    }

    const mappings = access.getKeyMappings().get(key);
    if (!mappings || mappings.length === 0) {
      return Either.right(createNil()); // Unbound key.
    }

    // Best-match resolution: prefer the mode-specific binding, else a global
    // (mode-less) binding, else the first binding. Mirrors the legacy
    // describe-key precedence so the docstring lookup is consistent.
    let mapping = mappings.find(m => m.mode === mode);
    if (!mapping && mode) mapping = mappings.find(m => !m.mode);
    if (!mapping) mapping = mappings[0]!;

    const docstring = resolveCommandDocstring(access, mapping.command);

    return Either.right(createHashmap([
      ["command", createString(mapping.command)],
      ["key", createString(key)],
      ["mode", createString(mapping.mode ?? mode ?? "all")],
      ["docstring", createString(docstring)],
    ]));
  });

  return api;
}
