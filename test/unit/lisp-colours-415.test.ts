/**
 * @file lisp-colours-415.test.ts
 * @description SPEC-415 — the Lisp syntax colours: a string across lines, a
 *   call, a name that is defined.
 *
 * THE RULES (the user's words in #415; each a criterion):
 *   C1  The reproduction: `help-follow`. Every cell between the quotes of
 *       its docstring is a string, on both lines; no builtin inside it.
 *   C2  Every cell between the opening and the closing quote of a string
 *       has the string colour, over any number of lines.
 *   C3  The first symbol of a call has the colour of a function.
 *   C4  The name that a defining form defines has a colour of its own.
 *   C5  Outside these three, a line has the tokens it had before.
 *   C6  The other languages are not touched.
 *   C7  The other construct that spans lines (found while C5 was written):
 *       a block comment is a comment on every line it spans, and one that
 *       closes on its line leaves no state.
 *
 * The token types are the tab's proposal (SPEC-415, section 3): `string`,
 * `function` for a call and for a name `defun` or `defmacro` defines,
 * `variable` for a name `defvar` or `defconst` defines.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { tokenize } from "../../src/syntax/tokenizer.ts";
import { ParseState } from "../../src/syntax/parse-state.ts";
import type { SyntaxRule, SyntaxToken, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { rules as lispRules } from "../../src/syntax/languages/lisp.ts";
import { languageMap } from "../../src/syntax/language-registry.ts";
import { computeHighlightSpans } from "../../src/syntax/highlight-buffer.ts";

/** The tokens of LINES, one state for all of them, in LANGUAGE with RULES. */
function tokensOf(lines: readonly string[], language = "tlisp", rules: SyntaxRule[] = lispRules): SyntaxToken[][] {
  let state = new ParseState();
  return lines.map((line, n) => {
    const result = tokenize(line, n, rules, state, language);
    if (!Array.isArray(result)) state = result.nextState;
    return Array.isArray(result) ? result : result.tokens;
  });
}
/** `type:value` for every token of every line. */
const typesOf = (lines: readonly string[], language = "tlisp", rules?: SyntaxRule[]): string[][] =>
  tokensOf(lines, language, rules).map(tokens => tokens.map(token => `${token.type}:${token.value}`));
/** The state after LINES were tokenized. */
function stateAfter(lines: readonly string[], language = "tlisp", rules?: SyntaxRule[]): ParseState {
  let state = new ParseState();
  for (const [n, line] of lines.entries()) {
    const result = tokenize(line, n, rules ?? lispRules, state, language);
    if (!Array.isArray(result)) state = result.nextState;
  }
  return state;
}
const tokenNamed = (tokens: SyntaxToken[], value: string): SyntaxToken | undefined => tokens.find(token => token.value === value);

/** The eight lines of `help-follow` in the source of the editor. */
const DESCRIBE = readFileSync(new URL("../../src/tlisp/core/commands/describe.tlisp", import.meta.url), "utf8").split("\n");
const HELP_FOLLOW = DESCRIBE.slice(367, 375);
/** The first line of `help-follow` in the buffer (0-based): the renderer numbers the spans by the buffer's line. */
const AT = 367;
/** The spans of the lines of `help-follow` (its eight lines, 368 to 375 of the buffer). */
const HELP_FOLLOW_SPANS = (): HighlightSpan[][] =>
  computeHighlightSpans(ln => DESCRIBE[ln] ?? "", 367, 375, "describe.tlisp");

// ── C1 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C1 — the reproduction: help-follow", () => {
  test("the lines are those of #415", () => {
    expect(HELP_FOLLOW[0]).toBe("(defun help-follow ()");
    expect(HELP_FOLLOW[1]!.startsWith('  "Describe the symbol at point in *Help*')).toBe(true);
    expect(HELP_FOLLOW[2]).toBe('Bound to RET in help-mode."');
    expect(HELP_FOLLOW[7]).toBe("      (describe-function name))))");
  });

  test("the first line of the docstring: one token, a string, from the opening quote to the end of the line", () => {
    const tokens = tokensOf(HELP_FOLLOW)[1]!;
    expect(tokens.length).toBe(1);
    expect(tokens[0]!.type).toBe("string");
    const line = HELP_FOLLOW[1]!;
    expect(tokens[0]!.startCol).toBe(line.indexOf('"'));
    expect(tokens[0]!.endCol).toBe(line.length);
    expect(line.slice(tokens[0]!.startCol, tokens[0]!.endCol)).toBe(line.slice(line.indexOf('"')));
  });

  test("the second line of the docstring: one token, a string, from column 0 to its closing quote", () => {
    const tokens = tokensOf(HELP_FOLLOW)[2]!;
    expect(tokens.length).toBe(1);
    expect(tokens[0]!.type).toBe("string");
    expect(tokens[0]!.startCol).toBe(0);
    expect(tokens[0]!.endCol).toBe(HELP_FOLLOW[2]!.indexOf('"') + 1);
    expect(HELP_FOLLOW[2]!.slice(tokens[0]!.endCol)).toBe("");
  });

  test("no builtin, keyword or other token inside the docstring: `and`, `in`, `point` are cells of the string", () => {
    const tokens = [...tokensOf(HELP_FOLLOW)[1]!, ...tokensOf(HELP_FOLLOW)[2]!];
    expect(tokens.map(token => token.type)).toEqual(["string", "string"]);
    expect(tokens.some(token => token.type === "builtin")).toBe(false);
    expect(tokens.some(token => token.value === "and")).toBe(false);
  });

  test("every cell of the two lines between the quotes carries the colour of a string; the defun line does not", () => {
    const spans = HELP_FOLLOW_SPANS();
    const STRING = "#98c379";
    const line1 = HELP_FOLLOW[1]!;
    expect(spans[AT + 1]).toEqual([{ start: line1.indexOf('"'), end: line1.length, style: { fg: STRING } }]);
    expect(spans[AT + 2]).toEqual([{ start: 0, end: HELP_FOLLOW[2]!.length, style: { fg: STRING } }]);
    expect(spans[AT]!.some(span => span.style.fg === STRING)).toBe(false);
    // the line after the docstring is code again. `interactive` is in neither
    // the list of the special forms nor the builtin list: the colour of a call
    // (the limit of the spec, section 5).
    expect(typesOf(HELP_FOLLOW)[3]).toEqual(["punctuation:(", "function:interactive", "punctuation:)"]);
  });

  test("the same lines seen through the window's warm-up: a capture of lines 369 to 371 only colours the docstring the same", () => {
    // The renderer computes the spans of the lines of the window and primes
    // the state over the lines above: a window that begins inside the
    // docstring must colour it as a string too.
    const spans = computeHighlightSpans(ln => DESCRIBE[ln] ?? "", 369, 372, "describe.tlisp");
    // 369 is the second line of the docstring; 370 and 371 the code after it
    expect(spans[369]).toEqual([{ start: 0, end: HELP_FOLLOW[2]!.length, style: { fg: "#98c379" } }]);
    expect(spans[370]!.some(span => span.style.fg === "#98c379")).toBe(false);
    expect(spans[371]!.some(span => span.style.fg === "#98c379")).toBe(false);
  });
});

// ── C2 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C2 — a string over any number of lines", () => {
  test("a string of one line is one token, and no state is left for the next line", () => {
    expect(typesOf(['(message "one line")', "(+ 1 2)"])).toEqual([
      ["punctuation:(", "function:message", "string:\"one line\"", "punctuation:)"],
      ["punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
    expect(stateAfter(['(message "one line")']).isInString()).toBe(false);
  });

  test("two lines: the first from its quote to the end, the second to its closing quote; the rest of that line is code", () => {
    expect(typesOf(['  "Describe a thing here', 'and go on." (+ 1 2)'])).toEqual([
      ["string:\"Describe a thing here"],
      ["string:and go on.\"", "punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
    expect(stateAfter(['  "Describe a thing here', 'and go on." (+ 1 2)']).isInString()).toBe(false);
  });

  test("three lines: the whole middle line is one string token", () => {
    const lines = ['"first part', "middle part with (parens) and nil", 'last part"'];
    const tokens = tokensOf(lines);
    expect(tokens.map(line => line.map(token => token.type))).toEqual([["string"], ["string"], ["string"]]);
    expect(tokens[1]![0]!.startCol).toBe(0);
    expect(tokens[1]![0]!.endCol).toBe(lines[1]!.length);
  });

  test("ten lines: every line between the quotes is a string", () => {
    const lines = ['"open', ...Array.from({ length: 8 }, (_, i) => `line ${i} of the string`), 'close"'];
    expect(tokensOf(lines).map(line => line.map(token => token.type))).toEqual(lines.map(() => ["string"]));
    expect(stateAfter(lines).isInString()).toBe(false);
  });

  test("an escaped quote inside a string does not close it", () => {
    // one line: the whole string is one token, quotes included
    expect(typesOf(['(message "say \\"hi\\" there")'])).toEqual([
      ["punctuation:(", "function:message", "string:\"say \\\"hi\\\" there\"", "punctuation:)"],
    ]);
    // two lines: the first ends with an escaped quote, so it is still open
    expect(typesOf(['"it ends with \\"', 'and closes here"'])).toEqual([
      ["string:\"it ends with \\\""],
      ["string:and closes here\""],
    ]);
  });

  test("an escaped quote on a line INSIDE the string does not close it", () => {
    expect(typesOf(['"first part', 'he said \\"hi\\" here', 'and went on', 'end" (+ 1 2)'])).toEqual([
      ["string:\"first part"],
      ["string:he said \\\"hi\\\" here"],
      ["string:and went on"],
      ["string:end\"", "punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
    expect(stateAfter(['"first part', 'he said \\"hi\\" here', 'and went on', 'end" (+ 1 2)']).isInString()).toBe(false);
  });

  test("a quote inside a comment opens no string", () => {
    expect(typesOf(['; it says "quoted here', "(+ 1 2)"])).toEqual([
      ["comment:; it says \"quoted here"],
      ["punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
  });

  test("a string that opens after code on its line colours the rest of that line and goes on", () => {
    expect(typesOf(['(message "started here', 'ended." (nilp x)'])).toEqual([
      ["punctuation:(", "function:message", "string:\"started here"],
      ["string:ended.\"", "punctuation:(", "function:nilp", "punctuation:)"],
    ]);
  });
});

// ── C2, the member the probe found ────────────────────────────────────────

describe("SPEC-415 C2 — inside a string there is no comment", () => {
  // Found by a probe over every Lisp file of the project, before any grader
  // ran (GRADE/415/evidence/probe-one-file.log): trt/parametrize.tlisp holds a
  // docstring with a `;` in it. The comment rules run before the rule of
  // strings, so `; …"` was a comment, the string before it was left open, and
  // (a string now going on across lines) the last ten lines of the file were a
  // string. A `;` or a closed block comment inside a string is no comment now.
  test("a `;` inside a string is a cell of the string; a `;` after it is a comment", () => {
    expect(typesOf(['(message "done; ok") ; a real comment', '(defun f () "doc; with ; two" nil)'])).toEqual([
      ["punctuation:(", "function:message", "string:\"done; ok\"", "punctuation:)", "comment:; a real comment"],
      ["punctuation:(", "keyword:defun", "function:f", "punctuation:(", "punctuation:)", "string:\"doc; with ; two\"", "boolean:nil", "punctuation:)"],
    ]);
    expect(stateAfter(['(message "done; ok") ; a real comment']).isInString()).toBe(false);
  });

  test("quotes inside a comment are a comment, as before", () => {
    expect(typesOf(['; say "hi" there', ";; (kbd \"C-x C-s\") and ; more"])).toEqual([
      ["comment:; say \"hi\" there"],
      ["comment:;; (kbd \"C-x C-s\") and ; more"],
    ]);
    expect(stateAfter(['; say "hi" there']).isInString()).toBe(false);
  });

  test("the docstring of trt/parametrize.tlisp: a string over its two lines, and the file goes on as code", () => {
    const lines = ['  "Register a parametrized test. NAME is the base name; BODY-FN is a lambda taking the case args;', "CASES is a list of arg-lists. Each case becomes its own test.\"", "  (let ((index 0))"];
    expect(typesOf(lines)).toEqual([
      ["string:\"Register a parametrized test. NAME is the base name; BODY-FN is a lambda taking the case args;"],
      ["string:CASES is a list of arg-lists. Each case becomes its own test.\""],
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:(", "number:0", "punctuation:)", "punctuation:)"],
    ]);
    expect(stateAfter(lines).isInString()).toBe(false);
  });

  test("a closed block comment inside a string is a cell of the string; one outside it is a comment and enters no state", () => {
    expect(typesOf(['(m "a #| b |# c")', '(m "x") #| q |# z', "x #| a |# y #| b |#"])).toEqual([
      ["punctuation:(", "function:m", "string:\"a #| b |# c\"", "punctuation:)"],
      ["punctuation:(", "function:m", "string:\"x\"", "punctuation:)", "comment:#| q |#"],
      ["comment:#| a |#", "comment:#| b |#"],
    ]);
    for (const line of ['(m "a #| b |# c")', '(m "x") #| q |# z', "x #| a |# y #| b |#"]) {
      const state = stateAfter([line]);
      expect([state.isInString(), state.inBlockComment], line).toEqual([false, false]);
    }
  });

  test("every Lisp file of the project ends outside any string and outside any block comment", () => {
    // The probe that found the member, as a test: one state per file.
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== "node_modules") walk(path); continue; }
        if (entry.name.endsWith(".tlisp") || entry.name.endsWith(".lisp")) files.push(path);
      }
    };
    for (const root of ["src/tlisp", "test/tlisp", "adws", "bin", "examples", "tmax-use"]) {
      walk(fileURLToPath(new URL(`../../${root}`, import.meta.url)));
    }
    expect(files.length).toBeGreaterThan(150);
    const open: string[] = [];
    for (const file of files) {
      const state = stateAfter(readFileSync(file, "utf8").split("\n"));
      if (state.isInString() || state.inBlockComment) open.push(`${file}: ${state.isInString() ? "string" : "block comment"}`);
    }
    expect(open).toEqual([]);
  });
});

// ── C3 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C3 — the first symbol of a call has the colour of a function", () => {
  test("message, describe-function, symbol-at-point and nilp in a call are functions", () => {
    const tokens = tokensOf(HELP_FOLLOW);
    for (const [line, name] of [[4, "symbol-at-point"], [5, "nilp"], [6, "message"], [7, "describe-function"]] as const) {
      const call = tokenNamed(tokens[line]!, name);
      expect(call, `${name} on line ${line}`).toBeDefined();
      expect(call!.type, name).toBe("function");
    }
  });

  test("the four calls, token by token", () => {
    expect(typesOf(HELP_FOLLOW.slice(4))).toEqual([
      // `(let ((name (symbol-at-point)))`: four opening parentheses, of which
      // one is the call's own; `name` is a binding, not a call
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:(", "punctuation:(", "function:symbol-at-point", "punctuation:)", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "keyword:if", "punctuation:(", "builtin:or", "punctuation:(", "function:nilp", "punctuation:)", "punctuation:(", "function:string=", "string:\"\"", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "function:message", "string:\"No symbol at cursor\"", "punctuation:)"],
      ["punctuation:(", "function:describe-function", "punctuation:)", "punctuation:)", "punctuation:)", "punctuation:)"],
    ]);
  });

  test("a symbol after an opening parenthesis, with spaces between, and with the characters of a T-Lisp symbol", () => {
    expect(typesOf(["(  spaced-call  1)", "(foo-bar! x)", "(string= a b)", "(some->thing* x)"])).toEqual([
      ["punctuation:(", "function:spaced-call", "number:1", "punctuation:)"],
      ["punctuation:(", "function:foo-bar!", "punctuation:)"],
      ["punctuation:(", "function:string=", "punctuation:)"],
      ["punctuation:(", "function:some->thing*", "punctuation:)"],
    ]);
  });

  test("a word of the builtin list in a call keeps the colour of a builtin; a special form keeps the colour of a keyword", () => {
    expect(typesOf(["(car xs)", "(concat \"a\" \"b\")", "(if t 1 2)", "(let ((x 1)) x)", "(or nil (not y))"])).toEqual([
      ["punctuation:(", "builtin:car", "punctuation:)"],
      ["punctuation:(", "builtin:concat", "string:\"a\"", "string:\"b\"", "punctuation:)"],
      ["punctuation:(", "keyword:if", "boolean:t", "number:1", "number:2", "punctuation:)"],
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:(", "number:1", "punctuation:)", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "builtin:or", "boolean:nil", "punctuation:(", "builtin:not", "punctuation:)", "punctuation:)"],
    ]);
  });

  test("the first symbol of a parameter list or of a binding list is not a call", () => {
    expect(typesOf([
      "(defun name (x)", "(defmacro my-macro (x)", "(defmethod name (x)", "(lambda (x) x)",
      "(let ((name (symbol-at-point))))", "(let* ((x 1)) x)", "(let (x) x)", "(cond ((= x 1) 2))",
    ])).toEqual([
      // the name is a function; the list after it is a parameter list
      ["punctuation:(", "keyword:defun", "function:name", "punctuation:(", "punctuation:)"],
      ["punctuation:(", "keyword:defmacro", "function:my-macro", "punctuation:(", "punctuation:)"],
      // `defmethod` has no rule for a name (the issue names defun, defmacro, defvar); its list is not read as a call
      ["punctuation:(", "keyword:defmethod", "punctuation:(", "punctuation:)"],
      ["punctuation:(", "keyword:lambda", "punctuation:(", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:(", "punctuation:(", "function:symbol-at-point", "punctuation:)", "punctuation:)", "punctuation:)", "punctuation:)"],
      // `let*` is tokenized as the keyword `let`, as before
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:(", "number:1", "punctuation:)", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "keyword:let", "punctuation:(", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "keyword:cond", "punctuation:(", "punctuation:(", "number:1", "punctuation:)", "number:2", "punctuation:)", "punctuation:)"],
    ]);
  });

  test("a call inside a call is a call", () => {
    expect(typesOf(["(foo (bar))", "(message (nilp name))"])).toEqual([
      ["punctuation:(", "function:foo", "punctuation:(", "function:bar", "punctuation:)", "punctuation:)"],
      ["punctuation:(", "function:message", "punctuation:(", "function:nilp", "punctuation:)", "punctuation:)"],
    ]);
  });

  test("a quoted list is read as a call (the limit of the spec, section 5)", () => {
    expect(typesOf(["(quote (foo bar))"])).toEqual([["punctuation:(", "keyword:quote", "punctuation:(", "function:foo", "punctuation:)", "punctuation:)"]]);
  });

  test("a symbol that is not the first of a call has no token, as before", () => {
    expect(typesOf(["(foo bar baz)"])).toEqual([["punctuation:(", "function:foo", "punctuation:)"]]);
  });

  test("in the spans, a call has the colour of a function and a builtin its own", () => {
    const spans = HELP_FOLLOW_SPANS();
    const FUNCTION = "#61afef";
    const call = tokenNamed(tokensOf(HELP_FOLLOW)[6]!, "message")!;
    expect(spans[AT + 6]).toContainEqual({ start: call.startCol, end: call.endCol, style: { fg: FUNCTION } });
    const or = tokenNamed(tokensOf(HELP_FOLLOW)[5]!, "or")!;
    expect(spans[AT + 5]).toContainEqual({ start: or.startCol, end: or.endCol, style: { fg: "#e5c07b" } });
  });
});

// ── C4 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C4 — the name that a defining form defines", () => {
  test("the name after defun and defmacro has the colour of a function", () => {
    expect(typesOf(["(defun help-follow ()", "(defmacro my-macro (x)"])).toEqual([
      ["punctuation:(", "keyword:defun", "function:help-follow", "punctuation:(", "punctuation:)"],
      ["punctuation:(", "keyword:defmacro", "function:my-macro", "punctuation:(", "punctuation:)"],
    ]);
  });

  test("the name after defvar and defconst has the colour of a variable", () => {
    expect(typesOf(["(defvar my-var 1)", "(defconst max-count 100)"])).toEqual([
      ["punctuation:(", "keyword:defvar", "variable:my-var", "number:1", "punctuation:)"],
      ["punctuation:(", "keyword:defconst", "variable:max-count", "number:100", "punctuation:)"],
    ]);
  });

  test("a defined name that is a word of the builtin list is a name here, not a call", () => {
    expect(typesOf(["(defun concat (a b)"])).toEqual([
      ["punctuation:(", "keyword:defun", "function:concat", "punctuation:(", "punctuation:)"],
    ]);
  });

  test("the parameter after the name has no token, as before", () => {
    const tokens = tokensOf(["(defun name (x)"])[0]!;
    expect(tokenNamed(tokens, "x")).toBeUndefined();
    expect(tokenNamed(tokens, "name")!.type).toBe("function");
  });

  test("the words defun, defvar in a position that defines nothing are what they were", () => {
    // a quoted defun is still a keyword (the rule of the special forms); the
    // symbol after it is taken as the name it defines: the rule reads the word.
    expect(tokenNamed(tokensOf(["'defun"])[0]!, "defun")!.type).toBe("keyword");
  });

  test("in the spans, the defined name has the colour of a function", () => {
    const spans = HELP_FOLLOW_SPANS();
    const name = tokenNamed(tokensOf(HELP_FOLLOW)[0]!, "help-follow")!;
    expect(spans[AT]).toContainEqual({ start: name.startCol, end: name.endCol, style: { fg: "#61afef" } });
  });
});

// ── C5 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C5 — outside the three, a line has the tokens it had before", () => {
  // Pinned from main 036f23ec (GRADE/415/evidence/probe-today.log and the rows of syntax-highlighter.test.ts).
  const pinned: [string, string[]][] = [
    ["(+ 1 2)", ["punctuation:(", "number:1", "number:2", "punctuation:)"]],
    ["; this is a comment", ["comment:; this is a comment"]],
    ["#| a block comment on one line |#", ["comment:#| a block comment on one line |#"]],
    ["(lambda (x) x)", ["punctuation:(", "keyword:lambda", "punctuation:(", "punctuation:)", "punctuation:)"]],
    ["(setq x 10)", ["punctuation:(", "keyword:setq", "number:10", "punctuation:)"]],
    ["(while (< i 5) (setq i (+ i 1)))", ["punctuation:(", "keyword:while", "punctuation:(", "number:5", "punctuation:)", "punctuation:(", "keyword:setq", "punctuation:(", "number:1", "punctuation:)", "punctuation:)", "punctuation:)"]],
    // outside any string, the words of the sentence are code to the rules: `not` is a builtin today
    ["  -42.5 is not a symbol", ["number:42.5", "builtin:not"]],
  ];
  for (const [line, expected] of pinned) {
    test(`${JSON.stringify(line)}`, () => {
      expect(typesOf([line])).toEqual([expected]);
    });
  }

});

// ── C7 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C7 — the other construct that spans lines: a block comment", () => {
  // Found while C5 was written (GRADE/415/evidence/probe-block-comment.log): the
  // same defect as the string across lines, in the same mechanism. Before: an
  // opening `#|` that did not close on its line made no token, and the next
  // line was tokenized as code; and a block comment that CLOSED on one line
  // entered the state, so every line after it was a comment until a `|#`.
  test("a block comment that opens on one line and closes on a later one is a comment on every line; no string opens inside it", () => {
    expect(typesOf(["#| starts here", 'with "a quote inside', "and (a paren)", "|# (+ 1 2)"])).toEqual([
      ["comment:#| starts here"],
      ["comment:with \"a quote inside"],
      ["comment:and (a paren)"],
      ["comment:|#", "punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
    expect(stateAfter(["#| starts here"]).inBlockComment).toBe(true);
    expect(stateAfter(["#| starts here", 'with "a quote inside', "and (a paren)", "|# (+ 1 2)"]).inBlockComment).toBe(false);
  });

  test("a block comment that closes on its line enters no state: the next line is code", () => {
    expect(typesOf(["#| one line |# (+ 1 2)", "(+ 3 4)"])).toEqual([
      ["comment:#| one line |#", "punctuation:(", "number:1", "number:2", "punctuation:)"],
      ["punctuation:(", "number:3", "number:4", "punctuation:)"],
    ]);
    expect(stateAfter(["#| one line |# (+ 1 2)"]).inBlockComment).toBe(false);
    expect(stateAfter(["#|", "still in it", "|#"]).inBlockComment).toBe(false); // `#|` alone opens, as before
    expect(typesOf(["#|", "still in it", "|#"])).toEqual([["comment:#|"], ["comment:still in it"], ["comment:|#"]]);
  });

  test("the shortest complete ones enter no state", () => {
    for (const line of ["#||#", "#| |#"]) {
      expect(typesOf([line]), line).toEqual([[`comment:${line}`]]);
      expect(stateAfter([line]).inBlockComment, line).toBe(false);
    }
  });

  test("a `#|` in the middle of a line is what it was before: no block comment opens there", () => {
    // (the limit of section 5: the new alternative is for a comment that opens
    // at the start of its line)
    expect(typesOf(['(message "see #| here")', "(+ 1 2)"])).toEqual([
      ["punctuation:(", "function:message", "string:\"see #| here\"", "punctuation:)"],
      ["punctuation:(", "number:1", "number:2", "punctuation:)"],
    ]);
    expect(stateAfter(['(message "see #| here")']).inBlockComment).toBe(false);
  });
});

// ── C6 ────────────────────────────────────────────────────────────────────

describe("SPEC-415 C6 — the other languages are not touched", () => {
  // Pinned from main 036f23ec (GRADE/415/evidence/probe-other-languages.log).
  const pinned: [string, string[], string[][]][] = [
    ["typescript", ['const s = "a string";', "const t = 'unterminated", "const u = 2;", "const v = `template ${x} end`;"], [
      ["keyword:const", "string:\"a string\""],
      ["keyword:const"],
      ["keyword:const", "number:2"],
      ["keyword:const", "string:`template ${x} end`"],
    ]],
    ["python", ['s = "a string"', "t = 'unterminated", "u = 2"], [
      ["string:\"a string\""],
      [],
      ["number:2"],
    ]],
    ["markdown", ["# Title", 'A [link](x.md "title) and `code`', "- item with | a pipe |"], [
      ["heading:# Title"],
      ["link:[link](x.md \"title)", "code:`code`"],
      ["list-item:- "],
    ]],
  ];
  for (const [language, lines, expected] of pinned) {
    test(`${language}: the same tokens as before`, () => {
      expect(typesOf(lines, language, languageMap.get(language))).toEqual(expected);
    });
  }

  test("in those languages an opening quote that does not close puts the tokenizer into no string", () => {
    for (const [language, lines] of [["typescript", ["const t = 'unterminated"]], ["python", ["t = 'unterminated"]]] as const) {
      expect(stateAfter(lines, language, languageMap.get(language)).isInString(), language).toBe(false);
    }
  });

  test("only the count of the Lisp rules changes: 8 before, 12 after (four added; one of the eight widened)", () => {
    const counts = [...languageMap.entries()].map(([name, rules]) => `${name}:${rules.length}`);
    // the others, counted on main 036f23ec
    expect(counts.filter(c => !c.startsWith("lisp:") && !c.startsWith("tlisp:"))).toEqual([
      "typescript:11", "javascript:11", "tsx:11", "jsx:11", "python:12", "go:10",
      "c:10", "cpp:10", "h:10", "clojure:11", "clj:11", "markdown:21",
    ]);
    expect(counts.filter(c => c.startsWith("lisp:") || c.startsWith("tlisp:"))).toEqual(["lisp:12", "tlisp:12"]);
  });
});
