/**
 * @file tokenizer.ts
 * @description Generic regex-based syntax tokenizer with stateful cross-line support
 */

import type { SyntaxRule, SyntaxToken } from "../core/contracts/editor.ts";
import { ParseState, type LispListRole, type StateTransitions, cStyleTransitions, pythonTransitions, lispTransitions } from "./parse-state.ts";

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

  return { tokens: isLisp ? trackLispLists(tokens, state) : tokens, nextState: state };
}

/**
 * SPEC-415: read the parentheses and the heads of the lists of one line of
 * Lisp code, in order, and take the token of a call from the first symbol of
 * a list that is no call: the parameter list of a defining form or of
 * `lambda`, the list of the bindings of a `let`, and each of those bindings
 * (whatever binding comes before, and on whatever line it opened: the roles
 * are kept in the state). A call in the value of a binding is a call.
 *
 * A comment is no element of its list; a string is one. Parentheses inside
 * either are cells of it and are not read.
 */
function trackLispLists(tokens: SyntaxToken[], state: ParseState): SyntaxToken[] {
  const stack = state.lispLists;
  const kept: SyntaxToken[] = [];
  for (const token of tokens) {
    const isParen = token.type === "punctuation";
    if (isParen && token.value === "(") {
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
      stack.push({ role, count: 0, want: null });
      kept.push(token);
      continue;
    }
    if (isParen && token.value === ")") {
      stack.pop();
      kept.push(token);
      continue;
    }
    if (token.type === "comment") {
      kept.push(token);
      continue;
    }
    const top = stack[stack.length - 1];
    if (!top) {
      kept.push(token);
      continue;
    }
    const first = top.count === 0;
    top.count++;
    if (first) {
      if ((top.role === "params" || top.role === "binding" || top.role === "bindings") && token.type === "function") {
        continue; // a parameter or a binding name is no call
      }
      if (token.type === "keyword") {
        if (token.value === "let") top.want = "bindings";
        else if (token.value === "lambda") top.want = "params";
        else if (token.value === "defun" || token.value === "defmacro" || token.value === "defmethod") top.want = "params-after-name";
      }
    } else if (top.want === "params-after-name" && top.count === 2) {
      top.want = "params"; // the second element was the name
    }
    kept.push(token);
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
