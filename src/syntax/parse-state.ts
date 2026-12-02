/**
 * @file parse-state.ts
 * @description Cross-line parse state for the stateful tokenizer
 */

export type StringType =
  | "none"
  | "single"
  | "double"
  | "template"
  | "triple-single"
  | "triple-double"
  | "raw";

/**
 * SPEC-415: the role of one open list of Lisp code. The tokenizer reads the
 * parentheses and the heads of the lists as it goes, so that it can tell a
 * call from a parameter list or a binding list: a lookbehind sees the text
 * before a symbol on its line, not the line above nor the binding before.
 * The roles live in the state, so they hold from line to line.
 */
export interface LispListRole {
  /** `params`: the parameter list of a defining form or of `lambda`;
   *  `bindings`: the list of the bindings of a `let`; `binding`: one of those
   *  bindings. Any other list (`expr`, or `top` at the outermost level) has
   *  a call for its first symbol. */
  role: "top" | "expr" | "params" | "binding" | "bindings";
  /** How many elements the list has had (a string is one; a comment none). */
  count: number;
  /** What the list expects its first inner list to be, read from its head:
   *  the bindings of a `let`, the parameters of a `lambda`, or those of a
   *  `defun`, `defmacro` or `defmethod` once its name is read. */
  want: null | "bindings" | "params" | "params-after-name";
}

export class ParseState {
  inBlockComment = false;
  blockCommentDepth = 0;
  stringType: StringType = "none";
  heredocDelimiter: string | null = null;
  rawStringDelimiter: string | null = null;
  bracketDepth = 0;
  inCodeFence = false;
  codeFenceDelimiter: string | null = null;
  /** SPEC-415: the roles of the lists of Lisp code that are open (outermost first). */
  lispLists: LispListRole[] = [];

  clone(): ParseState {
    const s = new ParseState();
    s.inBlockComment = this.inBlockComment;
    s.blockCommentDepth = this.blockCommentDepth;
    s.stringType = this.stringType;
    s.heredocDelimiter = this.heredocDelimiter;
    s.rawStringDelimiter = this.rawStringDelimiter;
    s.bracketDepth = this.bracketDepth;
    s.inCodeFence = this.inCodeFence;
    s.codeFenceDelimiter = this.codeFenceDelimiter;
    s.lispLists = this.lispLists.map(list => ({ ...list }));
    return s;
  }

  isInString(): boolean {
    return this.stringType !== "none";
  }

  isInComment(): boolean {
    return this.inBlockComment;
  }

  update(token: string): void {
    for (const ch of token) {
      if (ch === "(" || ch === "[" || ch === "{") this.bracketDepth++;
      else if (ch === ")" || ch === "]" || ch === "}") this.bracketDepth--;
    }
  }
}

/**
 * Per-language state transition rules.
 * Keyed by language name. Each entry provides functions to check state
 * transitions based on token text.
 */
export interface StateTransitions {
  /** Check if a token starts/ends a block comment */
  checkBlockComment: (token: string) => "enter" | "exit" | null;
  /** Check if a token starts a string and what type */
  checkStringStart: (char: string, line: string, col: number) => StringType;
  /** Check if the current string should end at this position */
  checkStringEnd: (
    char: string,
    line: string,
    col: number,
    stringType: StringType,
  ) => boolean;
}

/**
 * C-style state transitions (TypeScript, C, Go)
 */
export const cStyleTransitions: StateTransitions = {
  checkBlockComment(token: string): "enter" | "exit" | null {
    if (token.startsWith("/*")) return "enter";
    if (token.endsWith("*/")) return "exit";
    return null;
  },
  checkStringStart(char: string, _line: string, _col: number): StringType {
    if (char === '"') return "double";
    if (char === "'") return "single";
    if (char === "`") return "template";
    return "none";
  },
  checkStringEnd(
    char: string,
    _line: string,
    _col: number,
    stringType: StringType,
  ): boolean {
    if (stringType === "double" && char === '"') return true;
    if (stringType === "single" && char === "'") return true;
    if (stringType === "template" && char === "`") return true;
    return false;
  },
};

/**
 * Python state transitions (triple-quoted strings)
 */
export const pythonTransitions: StateTransitions = {
  checkBlockComment(): "enter" | "exit" | null {
    return null;
  },
  checkStringStart(char: string, line: string, col: number): StringType {
    if (char === "'" && line.slice(col, col + 3) === "'''") return "triple-single";
    if (char === '"' && line.slice(col, col + 3) === '"""') return "triple-double";
    if (char === "'") return "single";
    if (char === '"') return "double";
    return "none";
  },
  checkStringEnd(
    char: string,
    line: string,
    col: number,
    stringType: StringType,
  ): boolean {
    if (stringType === "triple-single" && line.slice(col, col + 3) === "'''") return true;
    if (stringType === "triple-double" && line.slice(col, col + 3) === '"""') return true;
    if (stringType === "single" && char === "'") return true;
    if (stringType === "double" && char === '"') return true;
    return false;
  },
};

/**
 * Lisp state transitions (#| |# block comments)
 */
export const lispTransitions: StateTransitions = {
  checkBlockComment(token: string): "enter" | "exit" | null {
    // SPEC-415: a comment token may begin with the spaces of its line; and a
    // block comment that closes on ONE line (`#| ... |#`, `#||#`) enters no
    // state: before, it did, and every line after it was a comment.
    const comment = token.trimStart();
    if (comment.startsWith("#|")) {
      return comment.length > 2 && comment.endsWith("|#") ? null : "enter";
    }
    if (comment.endsWith("|#")) return "exit";
    return null;
  },
  checkStringStart(char: string): StringType {
    if (char === '"') return "double";
    return "none";
  },
  checkStringEnd(
    char: string,
    _line: string,
    _col: number,
    stringType: StringType,
  ): boolean {
    if (stringType === "double" && char === '"') return true;
    return false;
  },
};

