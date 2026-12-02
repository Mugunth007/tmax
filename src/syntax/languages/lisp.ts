/**
 * @file lisp.ts
 * @description Lisp/T-Lisp syntax rules for the tokenizer
 */

import type { SyntaxRule } from "../../core/contracts/editor.ts";

export const extensions = [".tlisp", ".lisp", ".el", ".clj"];

/**
 * SPEC-415: before a string, a block comment or a line comment may open,
 * everything before it on its line must be what opens nothing (not a quote,
 * a backslash, a `#` or a `;`), an escaped character, a whole string, or a
 * block comment closed before it. So no construct begins inside another: a
 * quote, a `;` or a `#|` inside a string or a comment is a cell of it, and a
 * string rule never pairs a quote inside a comment with a quote after it. A
 * `;` is not in the first class: a line comment owns the rest of its line,
 * and nothing opens after it.
 *
 * The prefix is a lookbehind from the start of the text the tokenizer hands
 * over: a whole line, or the rest of a line after a string or a block
 * comment closed on it. It is evaluated only where a `;`, a `#|` or a `"`
 * stands, so its cost on a line is its length for each of those (measured:
 * 4 ms against 3 ms for the rule of today, for 20 passes over the largest
 * Lisp file of the project). A form anchored at the start of the line, one
 * pass on every line, was five times slower than today's rule on every line
 * and was not taken.
 */
const OUTSIDE = String.raw`(?<=^(?:[^"\\#;]|\\.|#(?!\|)|"(?:\\.|[^"\\])*"|#\|[\s\S]*?\|#)*)`;

export const rules: SyntaxRule[] = [
  // A block comment #| ... |# closed on its line. Its priority (101) is
  // above the two rules that follow: a `;` or a quote inside it is a cell of
  // it, and never opens a line comment or a string.
  { pattern: new RegExp(`${OUTSIDE}#\\|[\\s\\S]*?\\|#`, "g"), type: "comment", priority: 101 },
  // SPEC-415: a block comment that OPENS and does not close on its line
  // (100): from `#|` to the end of the line, and the tokenizer reads the
  // next lines as the comment until `|#`. Before the opener there may be
  // blanks only, whole strings and block comments closed before it, in any
  // order and any number: at the start of the text (a line, or the rest of a
  // line after a string or a block comment closed on it) and right after a
  // string or a block comment that closed on the same line. Before the
  // opener there may not be code: after code on a line a `#|` opens nothing
  // (the limit of the spec). It can never be inside a string or a comment,
  // since the rules above and the rule of strings own their spans.
  { pattern: new RegExp(`(?<=^(?:\\s|"(?:\\\\.|[^"\\\\])*"|#\\|[\\s\\S]*?\\|#)*)#\\|(?:(?!\\|#)[\\s\\S])*$`, "g"), type: "comment", priority: 100 },
  // A line comment (99): below the block comments, so a `;` inside one is
  // no comment of its own; to the end of its line, and nothing opens after.
  { pattern: new RegExp(`${OUTSIDE};.*`, "g"), type: "comment", priority: 99 },
  // Strings (90): a string that closes on its line, and (SPEC-415) one that
  // OPENS on the line and does not close on it (a docstring across lines):
  // from the quote to the end of the line, and the tokenizer reads the next
  // lines as the string until the closing quote. A backslash at the very end
  // is not an escaped quote.
  { pattern: new RegExp(`${OUTSIDE}"(?:\\\\.|[^"\\\\])*(?:"|$|\\\\$)`, "g"), type: "string", priority: 90 },
  // Special forms / core macros
  { pattern: /\b(?:defun|defmacro|defvar|defconst|let|let\*|if|cond|when|unless|progn|lambda|quote|set!|setq|while|for|dolist|dotimes|return-from|defmethod|defclass|defstruct|deftest|defixture|do)\b/g, type: "keyword", priority: 70 },
  // SPEC-415: the name a defining form defines has no rule. Where it stands
  // is a fact of the code (right after the defining word), and the tokenizer
  // reads it there (`trackLispLists` in tokenizer.ts): a rule that looked for
  // it with a lookbehind scanned every line for it.
  // Built-in functions
  { pattern: /\b(?:car|cdr|cons|list|append|length|map|filter|reduce|not|and|or|apply|funcall|eval|type-of|print|format|concat|split-string|string-match|string-replace|assert-true|assert-false|assert-equal)\b/g, type: "builtin", priority: 60 },
  // Boolean / nil
  { pattern: /\b(?:nil|t|true|false)\b/g, type: "boolean", priority: 65 },
  // Numbers
  { pattern: /\b-?\d+\.?\d*\b/g, type: "number", priority: 55 },
  // SPEC-415: the head of a call has no rule either: it stands right after
  // the opening parenthesis, and the tokenizer reads it there
  // (`trackLispLists` in tokenizer.ts), after the rules above have typed the
  // words they know (a special form, a word of the builtin list, a boolean,
  // a number keep their colours).
  // Parentheses
  { pattern: /[()]/g, type: "punctuation", priority: 40 },
];
