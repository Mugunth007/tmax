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
      } else if (raw.startsWith("'''") && !raw.endsWith("'''")) {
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

const NON_BLANK = /\S/g;

/** The column of the first character that is not a blank in LINE from column
 *  FROM on, or -1 when there is none. A FROM before the start of the line is
 *  read as the start of it: a regular expression reads its start column so.
 *  (So the guard at the end of a line, below, is the one thing that keeps a
 *  column this line deferred from being read as column 0.) */
function nextNonBlank(line: string, from: number): number {
  NON_BLANK.lastIndex = from;
  return NON_BLANK.exec(line)?.index ?? -1;
}

/**
 * SPEC-415: read one line of Lisp code, token by token, with the roles of
 * the open lists kept in the state, and:
 *  - tell a call from a list that is no call: the parameter list of a
 *    defining form or of `lambda`, the list of the bindings of a `let`, and
 *    each of those bindings (whatever binding comes before, and on whatever
 *    line it opened). A call in the value of a binding is a call.
 *  - give the head of a call its token (the type `function`) and the name a
 *    defining form defines its token (`function` after `defun`, `defmacro`,
 *    `defmethod`; `variable` after `defvar`, `defconst`). Both are the NEXT
 *    EXPOSED ELEMENT after the opening parenthesis or the defining word
 *    (`resolve`, below): blanks and comments are passed, over any number of
 *    lines; when nothing exposed remains on the line, the element waits for
 *    the next line. The element is read once, in the order of the line: a
 *    comment that stands before it is kept and is no trigger; the reading
 *    begins when the walk of the line reaches the token of the element, or
 *    the first token after it, or the end of the line. So the element is
 *    read on its own line even when no rule made a token there, and it is
 *    never read inside a comment. What the element is does not depend on
 *    which token began the reading: it is the token a rule made at its
 *    column, or plain text. When another rule typed the word (a word of the
 *    builtin list, a boolean), the token is retyped when it is the whole
 *    symbol; when the symbol is longer than the word, the whole symbol is
 *    read and the part is dropped; a special form keeps its keyword and is
 *    processed as every head is (a defining word after a comment still
 *    defines its name); a number, a string and a parenthesis are no name.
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
  /** The symbol that begins at column AT of the line, or null. */
  const symbolAt = (at: number): string | null => {
    if (at < 0) return null;
    lispSymbolAt.lastIndex = at;
    return lispSymbolAt.exec(line)?.[0] ?? null;
  };
  /** Where the next EXPOSED element of the line begins at or after column
   *  FROM. Blanks are passed, and so is a comment: a column that lies INSIDE
   *  a comment (from its first cell to the one before its last: a closing
   *  line of a block comment begins at its own column, with blanks or comment
   *  text before the closer) is not exposed, and the search goes on from the
   *  comment's end: past a block comment that closes on the line, or to
   *  nothing when the comment runs to the end of the line (a line comment, a
   *  block comment that does not close on it). Returns -1 when nothing
   *  exposed follows.
   *
   *  The comments are passed once each, in the order of their columns (the
   *  tokens come in that order). So the search ends with the last comment of
   *  the line, whatever the comparison says: a loop that looked again for the
   *  comment a column lies in could turn for ever on a comment followed
   *  directly by code (`  |#foo)`) when one of its comparisons was wrong, and
   *  a tokenizer that does not end freezes the editor. */
  const exposedAt = (from: number): number => {
    comments ??= tokens.filter(token => token.type === "comment");
    let at = nextNonBlank(line, from);
    for (const comment of comments) {
      if (at < 0) break;
      // the column lies in this comment: the search goes on from its end
      if (comment.startCol <= at && at < comment.endCol) at = nextNonBlank(line, comment.endCol);
    }
    return at;
  };
  /** The end column of a head or a name that was read whole while a rule had
   *  typed a part of it: tokens inside it are dropped. */
  let wholeSymbolEnd = -1;
  /** The comments of the line, collected when the rule first asks for one
   *  (a comment line, a blank line or a line inside a string never asks). */
  let comments: SyntaxToken[] | null = null;
  // A head or a name that the line before deferred to this line (-1) is due
  // from the start of it. So -1 means from now on: THIS line deferred it.
  for (const list of stack) {
    if (list.headAt === -1) list.headAt = 0;
    if (list.nameAt === -1) list.nameAt = 0;
  }
  /** The head of a list that no rule typed: a call in a list that is no
   *  parameter list and no binding list. Read at column AT of the line.
   *  Returns the column after the head, or 0 when no symbol stands there. */
  const readHead = (list: LispListRole, at: number): number => {
    const head = symbolAt(at);
    if (!head) return 0;
    if (list.role === "expr" || list.role === "top") {
      kept.push({ type: "function", value: head, line: lineNum, startCol: at, endCol: at + head.length });
    }
    return at + head.length;
  };
  /** The name a defining form defines, when no rule typed it: read at column
   *  AT with the TYPE of the defining word. Returns the column after it, or 0. */
  const readName = (list: LispListRole, type: "function" | "variable", at: number): number => {
    const name = symbolAt(at);
    if (!name) return 0;
    kept.push({ type, value: name, line: lineNum, startCol: at, endCol: at + name.length });
    return at + name.length;
  };
  const endOfName = (list: LispListRole): void => {
    list.want = list.want === "variable-name" ? null : "params";
    list.nameAt = null;
  };
  /** The keyword a rule typed exactly in the place of the head, found by
   *  `resolve`: it is the one token of the line that carries the meaning of a
   *  special form (a defining word, `let`, `lambda`). A keyword after a first
   *  element that is no symbol (a list, a quoted atom) is no head, whatever
   *  its position. */
  const headKeyword: { token: SyntaxToken | null } = { token: null };

  /**
   * Resolve what a list still looks for: its head (`kind` is "head") or the
   * name a defining form defines ("name"). The element is the next exposed
   * one of the line at or after the recorded column (a column the line before
   * deferred became 0 when this line began). TOKEN is the token being read,
   * or null at the end of a line. Returns true when TOKEN was consumed
   * (retyped as the name, or dropped as a part of a symbol read whole).
   *
   * The reading begins once, in the order of the line. A comment that stands
   * before the element is no trigger: it is kept by the walk, and the element
   * waits for the token at its column (so a word a rule typed there is seen
   * as what it is), or for the first token after it, or for the end of the
   * line.
   */
  const resolve = (list: LispListRole, kind: "head" | "name", token: SyntaxToken | null): boolean => {
    const recorded = (kind === "head" ? list.headAt : list.nameAt) as number;
    if (recorded === -1) return false; // THIS line deferred the element: it stays deferred to the end of the line
    const at = exposedAt(recorded);
    if (at < 0) {
      // nothing exposed on this line: the element is looked for on the next
      if (kind === "head") list.headAt = -1;
      else list.nameAt = -1;
      return false;
    }
    if (token !== null && token.type === "comment" && token.startCol < at) return false; // a comment before the element
    if (kind === "head") list.headAt = null;
    else list.nameAt = null;
    // a rule typed a token exactly where the element begins
    const here = token !== null && token.type !== "comment" && token.startCol === at ? token : null;
    const symbol = symbolAt(at);
    if (kind === "name") {
      const type = list.want === "variable-name" ? "variable" : "function";
      endOfName(list);
      if (!symbol) return false; // a number, a quote: no name, and nothing later is taken for it
      if (here && here.type !== "string" && here.type !== "keyword" && !isParen(here)) {
        if (here.endCol - at === symbol.length) {
          kept.push({ ...here, type }); // a word the rules typed is the name
          return true;
        }
        // the symbol is longer than the word: the name is read whole, the part dropped
        readName(list, type, at);
        wholeSymbolEnd = at + symbol.length;
        return true;
      }
      if (!here) {
        // plain text before this token, or the end of the line
        const end = readName(list, type, at);
        if (end > 0 && token !== null && token.startCol < end) {
          wholeSymbolEnd = end; // a part of the name that a rule typed
          return true;
        }
      }
      return false; // a special form keeps its keyword; a string or a parenthesis is no name
    }
    // the head of a list
    if (here && here.type !== "string" && here.type !== "keyword" && !isParen(here)) {
      // A rule typed a word where the head begins. When the symbol there is
      // longer than that word (`string-append`: the builtin rule typed its
      // `append`), the head is that whole symbol and the part is dropped. A
      // special form keeps its token (`let*`: the keyword `let` and a plain
      // `*`, as before).
      if (symbol && here.endCol - at !== symbol.length) {
        readHead(list, at);
        wholeSymbolEnd = at + symbol.length;
        return true;
      }
      return false;
    }
    // The special form that is the head: a keyword has its meaning only in a
    // list whose head is a call. In a parameter list, in a binding list and in
    // a binding the first place is a name, and a keyword spelled there keeps
    // its colour and means nothing.
    if (here && here.type === "keyword" && (list.role === "expr" || list.role === "top")) headKeyword.token = here;
    if (!here) {
      // plain text before this token, or the end of the line
      const end = readHead(list, at);
      if (end > 0 && token !== null && token.startCol < end) {
        wholeSymbolEnd = end; // a part of the head that a rule typed
        return true;
      }
    }
    return false;
  };

  for (const token of tokens) {
    if (token.endCol <= wholeSymbolEnd) continue; // a part of a symbol read whole
    const top = stack[stack.length - 1];
    // A comment before the element leaves it waiting; the walk goes on.
    if (top && top.headAt !== null && resolve(top, "head", token)) continue;
    const listed = stack[stack.length - 1];
    if (listed && listed.nameAt !== null && resolve(listed, "name", token)) continue;
    if (token.type === "comment") {
      kept.push(token); // no element of its list
      continue;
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
      const headAt = nextNonBlank(line, token.endCol);
      stack.push({ role, want: null, nameAt: null, headAt });
      kept.push(token);
      continue;
    }
    if (isParen(token) && token.value === ")") {
      stack.pop();
      kept.push(token);
      continue;
    }
    const current = stack[stack.length - 1];
    if (!current) {
      kept.push(token);
      continue;
    }
    // A special form has its meaning only in the place of the head: the walk
    // reaches the keyword there after `resolve` looked at it.
    if (token === headKeyword.token) {
      if (token.value === "let") current.want = "bindings";
      else if (token.value === "lambda") current.want = "params";
      else if (token.value === "defun" || token.value === "defmacro" || token.value === "defmethod") {
        current.want = "function-name";
        current.nameAt = nextNonBlank(line, token.endCol);
      } else if (token.value === "defvar" || token.value === "defconst") {
        current.want = "variable-name";
        current.nameAt = nextNonBlank(line, token.endCol);
      }
    }
    kept.push(token);
  }
  // The line ended with a head or a name still unread: it is the next exposed
  // element of this line (after its comments), read now though no token made
  // the reading begin. A column THIS line deferred (-1) is refused by
  // `resolve`: the element is looked for on the next line.
  const last = stack[stack.length - 1];
  if (last) {
    if (last.headAt !== null) resolve(last, "head", null);
    if (last.nameAt !== null) resolve(last, "name", null);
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
