/**
 * @file tokenizer.ts
 * @description Generic regex-based syntax tokenizer with stateful cross-line support
 */

import type { SyntaxRule, SyntaxToken } from "../core/contracts/editor.ts";
import { LISP_SYMBOL, ParseState, type LispListRole, type StateTransitions, cStyleTransitions, pythonTransitions, lispTransitions } from "./parse-state.ts";

export type { ParseState, StateTransitions };

/**
 * Get the state transitions for a language by name.
 */
function getTransitions(language: string): StateTransitions | null {
  if (language === "python") return pythonTransitions;
  if (language === "lisp" || language === "tlisp") return lispTransitions;
  if (language === "markdown") return null;
  // C-style covers typescript, javascript, tsx, jsx, go, c
  return cStyleTransitions;
}

/**
 * Result of tokenizing a single line with state.
 */
export interface TokenizeResult {
  tokens: SyntaxToken[];
  nextState: ParseState;
}

/**
 * Tokenize a line of text using syntax rules.
 * Rules are applied in priority order (higher priority first).
 * Longest match wins at each position. Already-tokenized spans are skipped.
 *
 * When a ParseState is provided, handles multi-line constructs:
 * - If inside a block comment, the entire line is a comment token.
 * - If inside a multi-line string, the line is a string token (or part of one).
 * - After processing, returns the updated state for the next line.
 */
export function tokenize(
  line: string,
  lineNum: number,
  rules: SyntaxRule[],
  state?: ParseState,
  language?: string,
): SyntaxToken[] | TokenizeResult {
  if (!state) {
    // Backward-compatible: stateless mode
    return tokenizeImpl(line, lineNum, rules, new ParseState(), language ?? "").tokens;
  }
  return tokenizeImpl(line, lineNum, rules, state, language ?? "");
}

function tokenizeImpl(
  line: string,
  lineNum: number,
  rules: SyntaxRule[],
  state: ParseState,
  language: string,
): TokenizeResult {
  const transitions = language ? getTransitions(language) : null;

  // Markdown: if inside a fenced code block, check for closing delimiter
  if (state.inCodeFence) {
    const fenceDelim = state.codeFenceDelimiter ?? "```";
    const trimmed = line.trimEnd();
    if (trimmed === fenceDelim || trimmed.startsWith(fenceDelim)) {
      state.inCodeFence = false;
      state.codeFenceDelimiter = null;
      return {
        tokens: [{ type: "code-delimiter", value: line, line: lineNum, startCol: 0, endCol: line.length }],
        nextState: state,
      };
    }
    return {
      tokens: [{ type: "code-block", value: line, line: lineNum, startCol: 0, endCol: line.length }],
      nextState: state,
    };
  }

  // Read the text piece by piece. A line that begins inside a block comment
  // or a string is read to the end of that construct; for the Lisp rules what
  // follows on the line is then read by the same rules, with the state
  // transitions (SPEC-415, round 1: before, the rest of such a line was
  // tokenized without them, so a string that opened right after another one
  // closed was not remembered and its next lines were code). For the other
  // languages the rest of the line is tokenized as it always was.
  const isLisp = transitions === lispTransitions;
  const tokens: SyntaxToken[] = [];
  let text = line;
  let offset = 0;
  for (;;) {
    // If we're inside a block comment, check if it ends on this line
    if (state.inBlockComment) {
      const exitIdx = transitions ? text.indexOf("*/") : -1;
      // SPEC-415: a Lisp block comment closes with `|#` only (before, a
      // line inside it that held no `|#` was closed by a C-style `*/`).
      const lispExit = isLisp ? text.indexOf("|#") : -1;
      const exitPos = isLisp ? lispExit : exitIdx;

      if (exitPos >= 0) {
        // Comment ends on this line
        const commentEnd = exitPos + 2;
        tokens.push({
          type: "comment",
          value: text.slice(0, commentEnd),
          line: lineNum,
          startCol: offset,
          endCol: offset + commentEnd,
        });
        state.inBlockComment = false;
        state.blockCommentDepth = 0;
        if (!isLisp) {
          // Tokenize the rest of the line as before
          tokens.push(...tokenizeRegexOnly(text.slice(commentEnd), lineNum, rules, offset + commentEnd));
          return { tokens, nextState: state };
        }
        text = text.slice(commentEnd);
        offset += commentEnd;
        continue;
      }

      // The rest of the line is inside the comment
      tokens.push({ type: "comment", value: text, line: lineNum, startCol: offset, endCol: offset + text.length });
      return { tokens, nextState: state };
    }

    // If we're inside a multi-line string, check if it ends on this line
    if (state.isInString()) {
      const endDelimiter = getStringEndDelimiter(state.stringType);
      // SPEC-415: for the Lisp rules the string of double quotes ends at the
      // first quote that is not escaped (`\"` inside a docstring is a quote of
      // the text, not its end).
      const endIdx = isLisp && endDelimiter === '"'
        ? firstUnescapedDoubleQuote(text)
        : text.indexOf(endDelimiter);

      if (endIdx >= 0) {
        const stringEnd = endIdx + endDelimiter.length;
        tokens.push({
          type: "string",
          value: text.slice(0, stringEnd),
          line: lineNum,
          startCol: offset,
          endCol: offset + stringEnd,
        });
        state.stringType = "none";
        if (!isLisp) {
          tokens.push(...tokenizeRegexOnly(text.slice(stringEnd), lineNum, rules, offset + stringEnd));
          return { tokens, nextState: state };
        }
        text = text.slice(stringEnd);
        offset += stringEnd;
        continue;
      }

      // The rest of the line is inside the string
      tokens.push({ type: "string", value: text, line: lineNum, startCol: offset, endCol: offset + text.length });
      return { tokens, nextState: state };
    }
    break;
  }

  // Normal tokenization, but detect state transitions
  const scanned = tokenizeRegexOnly(text, lineNum, rules, offset);
  tokens.push(...scanned);

  // Check if any token triggers a state transition
  for (const token of scanned) {
    if (token.type === "comment" && transitions) {
      const bc = transitions.checkBlockComment(token.value);
      if (bc === "enter") {
        state.inBlockComment = true;
        state.blockCommentDepth = 1;
      }
    }
    // Markdown: detect fenced code block entry
    if (token.type === "code-delimiter" && language === "markdown") {
      const delim = token.value.trimEnd();
      if (delim.startsWith("```") || delim.startsWith("~~~")) {
        const fenceChar = delim[0]!;
        let fenceLen = 0;
        for (const ch of delim) {
          if (ch === fenceChar) fenceLen++;
          else break;
        }
        state.inCodeFence = true;
        state.codeFenceDelimiter = fenceChar.repeat(fenceLen);
      }
    }
    if (token.type === "string") {
      // Check if the string is unterminated (multi-line)
      const raw = token.value;
      if (raw.startsWith('"""') && !raw.endsWith('"""')) {
        state.stringType = "triple-double";
      } else if (raw.startsWith(") && !raw.endsWith(")) {
        state.stringType = "triple-single";
      } else if (raw.startsWith("`") && !raw.endsWith("`")) {
        state.stringType = "template";
      } else if (isLisp && raw.startsWith('"') && !/^"(?:\\.|[^"\\])*"$/.test(raw)) {
        // SPEC-415: for the Lisp rules a string token that does not close on
        // its line (a docstring across lines; `\"` is an escaped quote, not
        // its end) is a string that goes on.
        state.stringType = "double";
      }
    }
  }

  return { tokens: isLisp ? trackLispLists(tokens, state, line, lineNum) : tokens, nextState: state };
}

/** A symbol of T-Lisp read at one column of a line: it must begin there. */
const lispSymbolAt = new RegExp(LISP_SYMBOL, "y");

/** The column of the first character that is not a blank in LINE from column
 *  FROM on, or -1 when there is none. */
function nextNonBlank(line: string, from: number): number {
  let at = from;
  while (at < line.length && (line[at] === " " || line[at] === "\t")) at++;
  return at < line.length ? at : -1;
}

/**
 * SPEC-415: read one line of Lisp code, token by token, with the roles of
 * the open lists kept in the state, and:
 *  - tell a call from a list that is no call: the parameter list of a
 *    defining form or of `lambda`, the list of the bindings of a `let`, and
 *    each of those bindings (whatever binding comes before, and on whatever
 *    line it opened). A call in the value of a binding is a call.
 *  - give the head of a call its token (the type `function`) where it
 *    stands, right after the opening parenthesis, and the name a defining
 *    form defines its token (`function` after `defun`, `defmacro`,
 *    `defmethod`; `variable` after `defvar`, `defconst`), right after the
 *    defining word. When another rule has already typed that word (a word
 *    of the builtin list, a boolean), the token is retyped; when it is
 *    plain text, a token is made for it; when a special form keeps its
 *    keyword, it keeps it. The head or the name may stand on the line
 *    after the parenthesis or the defining word.
 * A rule that looked for the head or the name with a lookbehind scanned
 * every line for it; reading it where it stands costs nothing per line.
 *
 * A comment is no element of its list; a string is one. Parentheses inside
 * either are cells of it and are not read.
 */
function trackLispLists(tokens: SyntaxToken[], state: ParseState, line: string, lineNum: number): SyntaxToken[] {
  const stack = state.lispLists;
  const kept: SyntaxToken[] = [];
  const isParen = (token: SyntaxToken): boolean => token.type === "punctuation";
  /** The first non-blank of the line, found when a head or a name looked for
   *  on the next line is read (rare: not on every line). */
  const lineStart = (): number => line.search(/\S/);
  /** The symbol that begins at column AT of the line, or null. */
  const symbolAt = (at: number): string | null => {
    if (at < 0) return null;
    lispSymbolAt.lastIndex = at;
    return lispSymbolAt.exec(line)?.[0] ?? null;
  };
  const push = (type: "function" | "variable", text: string, at: number): void => {
    kept.push({ type, value: text, line: lineNum, startCol: at, endCol: at + text.length });
  };
  /** The head of a list that no rule typed: a call in a list that is no
   *  parameter list and no binding list. Read at column AT of the line. */
  const readHead = (list: LispListRole, at: number): number => {
    const head = symbolAt(at);
    if (!head) return 0;
    list.count++;
    if (list.role === "expr" || list.role === "top") push("function", head, at);
    return at + head.length;
  };
  /** The name a defining form defines, when no rule typed it: read at column AT. */
  const readName = (list: LispListRole, at: number): number => {
    const name = symbolAt(at);
    if (!name) return 0;
    push(list.want === "variable-name" ? "variable" : "function", name, at);
    list.count++;
    return at + name.length;
  };
  const endOfName = (list: LispListRole): void => {
    list.want = list.want === "variable-name" ? null : "params";
    list.nameAt = null;
  };
  /** The end column of a head or a name that was read whole while a rule had
   *  typed a part of it: tokens inside it are dropped. */
  let wholeSymbolEnd = -1;

  for (const token of tokens) {
    const top = stack[stack.length - 1];
    if (token.type === "comment") {
      kept.push(token);
      // a comment is no element: what it covers is looked for on the next line
      if (top) {
        if (top.headAt === token.startCol) top.headAt = -1;
        if (top.nameAt === token.startCol) top.nameAt = -1;
      }
      continue;
    }
    // A part of a symbol the tracker has read whole: dropped, so that no two
    // tokens overlap.
    if (token.endCol <= wholeSymbolEnd) continue;
    // The head of the list: typed by a rule (the token stands where it begins),
    // or plain text before this token, or looked for on this line's start.
    if (top && top.headAt !== null) {
      const at = top.headAt === -1 ? lineStart() : top.headAt;
      top.headAt = null;
      let end = 0;
      if (token.startCol > at) {
        end = readHead(top, at);
      } else if (token.type !== "string" && token.type !== "keyword" && !isParen(token)) {
        // A rule typed a word where the head begins. When the symbol there is
        // longer than that word (`string-append`: the builtin rule typed its
        // `append`), the head is that whole symbol. A special form keeps its
        // token (`let*`: the keyword `let` and a plain `*`, as before).
        const head = symbolAt(at);
        if (head && token.endCol - at !== head.length) end = readHead(top, at);
      }
      // A head is one symbol, one token: a part of it that a rule typed
      // (here or later in the line) is dropped.
      if (end > 0 && token.startCol < end) {
        wholeSymbolEnd = end;
        continue;
      }
    }
    // The name a defining form defines: the first thing read after its word.
    if (top && top.nameAt !== null) {
      const at = top.nameAt === -1 ? lineStart() : top.nameAt;
      const typed = token.startCol === at && token.type !== "string" && token.type !== "keyword" && !isParen(token);
      if (typed) {
        const name = symbolAt(at);
        if (name && token.endCol - at !== name.length) {
          // a part of a longer name: the name is read whole, the part is dropped
          wholeSymbolEnd = readName(top, at);
          endOfName(top);
          continue;
        }
        // a word the rules typed (a word of the builtin list, a boolean) is the name
        kept.push({ ...token, type: top.want === "variable-name" ? "variable" : "function" });
        top.count++;
        endOfName(top);
        continue;
      }
      // plain text stands before this token: the name is read where it begins
      // (the kind of name is still remembered), and the token goes on to be read.
      if (token.startCol > at) {
        const end = readName(top, at);
        endOfName(top);
        if (end > 0 && token.startCol < end) {
          wholeSymbolEnd = end; // a part of the name that a rule typed
          continue;
        }
      } else {
        endOfName(top);
      }
    }
    if (isParen(token) && token.value === "(") {
      const parent = stack[stack.length - 1];
      let role: LispListRole["role"] = "expr";
      if (!parent) {
        role = "top";
      } else if (parent.want === "bindings" || parent.want === "params") {
        role = parent.want;
        parent.want = null; // the list the head announced has opened
      } else if (parent.role === "bindings") {
        role = "binding";
      }
      stack.push({ role, count: 0, want: null, nameAt: null, headAt: nextNonBlank(line, token.endCol) });
      kept.push(token);
      continue;
    }
    if (isParen(token) && token.value === ")") {
      stack.pop();
      kept.push(token);
      continue;
    }
    if (!top) {
      kept.push(token);
      continue;
    }
    const first = top.count === 0;
    top.count++;
    if (first && token.type === "keyword") {
      if (token.value === "let") top.want = "bindings";
      else if (token.value === "lambda") top.want = "params";
      else if (token.value === "defun" || token.value === "defmacro" || token.value === "defmethod") {
        top.want = "function-name";
        top.nameAt = nextNonBlank(line, token.endCol);
      } else if (token.value === "defvar" || token.value === "defconst") {
        top.want = "variable-name";
        top.nameAt = nextNonBlank(line, token.endCol);
      }
    }
    kept.push(token);
  }
  // The line ended with the head or the name still unread: it is what stands
  // after the parenthesis or the defining word on this line, or on the next.
  const last = stack[stack.length - 1];
  if (last) {
    if (last.headAt !== null && last.headAt !== -1) {
      readHead(last, last.headAt);
      last.headAt = null;
    }
    if (last.nameAt !== null && last.nameAt !== -1) {
      readName(last, last.nameAt);
      endOfName(last);
    }
  }
  return kept;
}

/**
 * Original regex-only tokenization (no state tracking).
 */
function tokenizeRegexOnly(
  line: string,
  lineNum: number,
  rules: SyntaxRule[],
  colOffset: number,
): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const covered: boolean[] = new Array(line.length).fill(false);
  const sorted = [...rules].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  for (const rule of sorted) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.pattern.exec(line)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (end === start) { rule.pattern.lastIndex++; continue; }
      if (isCovered(covered, start, end)) continue;
      markCovered(covered, start, end);
      tokens.push({
        type: rule.type,
        value: match[0],
        line: lineNum,
        startCol: start + colOffset,
        endCol: end + colOffset,
      });
      if (end >= line.length) break;
    }
  }

  tokens.sort((a, b) => a.startCol - b.startCol);
  return tokens;
}

/** The index of the first `"` of LINE that is not escaped by a backslash, or -1. */
function firstUnescapedDoubleQuote(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue; }
    if (line[i] === '"') return i;
  }
  return -1;
}

function getStringEndDelimiter(stringType: string): string {
  switch (stringType) {
    case "triple-double": return '"""';
    case "triple-single": return "'''";
    case "template": return "`";
    case "double": return '"';
    case "single": return "'";
    default: return "";
  }
}

function isCovered(covered: boolean[], start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (covered[i]) return true;
  }
  return false;
}

function markCovered(covered: boolean[], start: number, end: number): void {
  for (let i = start; i < end; i++) {
    covered[i] = true;
  }
}
