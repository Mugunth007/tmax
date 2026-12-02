/**
 * @file lisp.ts
 * @description Lisp/T-Lisp syntax rules for the tokenizer
 */

import type { SyntaxRule } from "../../core/contracts/editor.ts";

export const extensions = [".tlisp", ".lisp", ".el", ".clj"];

export const rules: SyntaxRule[] = [
  // Line comments, and block comments #| ... |# closed on their line. SPEC-415:
  // only OUTSIDE the strings of the line. The comment rules run before the
  // rule of strings; a `;` or a `#| … |#` inside a string made a comment
  // there, the string before it was left open, and (since a string now goes
  // on across lines when it does not close) the rest of the file was a
  // string (trt/parametrize.tlisp: a docstring holding a `;`). The lookbehind
  // walks the line from its start over what is no string, over escapes and
  // over whole strings (and, for the block comment, over a block comment
  // closed before it: a line can hold more than one); it is evaluated only
  // where a `;` (a `#|`) stands, so its cost on a line is its length for
  // each of those.
  { pattern: /(?<=^(?:[^"\\]|\\.|"(?:\\.|[^"\\])*")*);.*$/g, type: "comment", priority: 100 },
  { pattern: /(?<=^(?:[^"\\#]|\\.|#(?!\|)|"(?:\\.|[^"\\])*"|#\|[\s\S]*?\|#)*)#\|[\s\S]*?\|#/g, type: "comment", priority: 100 },
  // SPEC-415: a block comment that OPENS at the start of its line and does
  // not close on it: from `#|` to the end of the line, and the tokenizer
  // reads the next lines as the comment until `|#`. It comes after the rule
  // above, so a comment that closes on its line is that one's. Only at the
  // start of a line: the comment rules run before the rule of strings, and a
  // `#|` in the middle of a line must not swallow a string holding one.
  { pattern: /^\s*#\|(?:(?!\|#)[\s\S])*$/g, type: "comment", priority: 100 },
  // Strings. SPEC-415: also a string that OPENS on the line and does not
  // close on it (a docstring across lines): from the quote to the end of the
  // line, and the tokenizer reads the next lines as the string until the
  // closing quote. A backslash at the very end is not an escaped quote.
  { pattern: /"(?:\\.|[^"\\])*(?:"|$|\\$)/g, type: "string", priority: 90 },
  // Special forms / core macros
  { pattern: /\b(?:defun|defmacro|defvar|defconst|let|let\*|if|cond|when|unless|progn|lambda|quote|set!|setq|while|for|dolist|dotimes|return-from|defmethod|defclass|defstruct|deftest|defixture|do)\b/g, type: "keyword", priority: 70 },
  // SPEC-415: the name a defining form defines. Its priority (68) is below
  // that of the special forms (70) and above that of the builtin list (60):
  // a name that is a word of that list is a name here, not a call.
  { pattern: /(?<=\b(?:defun|defmacro)\s+)[a-zA-Z][\w!?*<>=+\/-]*/g, type: "function", priority: 68 },
  { pattern: /(?<=\b(?:defvar|defconst)\s+)[a-zA-Z][\w!?*<>=+\/-]*/g, type: "variable", priority: 68 },
  // Built-in functions
  { pattern: /\b(?:car|cdr|cons|list|append|length|map|filter|reduce|not|and|or|apply|funcall|eval|type-of|print|format|concat|split-string|string-match|string-replace|assert-true|assert-false|assert-equal)\b/g, type: "builtin", priority: 60 },
  // Boolean / nil
  { pattern: /\b(?:nil|t|true|false)\b/g, type: "boolean", priority: 65 },
  // Numbers
  { pattern: /\b-?\d+\.?\d*\b/g, type: "number", priority: 55 },
  // SPEC-415: the first symbol of a call: a symbol after an opening
  // parenthesis. Not a call: a list that opens right after another opening
  // parenthesis (a binding list, `((name …)`), nor one that opens right
  // after `lambda`, `let`, `let*` or the name of a `defun`, `defmacro` or
  // `defmethod` (a parameter list). Its priority (58) is below the special
  // forms (70), the names of defining forms (68), the builtin list (60) and
  // the booleans (65): those keep their spans and their colours.
  { pattern: /(?<!\(\s*\(\s*|\b(?:defun|defmacro|defmethod)\s+[^\s()]+\s+\(\s*|\b(?:lambda|let|let\*)\s+\(\s*)(?<=\([\s]*)[a-zA-Z][\w!?*<>=+\/-]*/g, type: "function", priority: 58 },
  // Parentheses
  { pattern: /[()]/g, type: "punctuation", priority: 40 },
];
