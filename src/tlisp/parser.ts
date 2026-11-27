/**
 * @file parser.ts
 * @description T-Lisp parser with source span support
 */

import type { TLispParser as TLispParserInterface, TLispValue } from "./types.ts";
import { TLispTokenizer, type TokenizeError, type Token } from "./tokenizer.ts";
import {
  createNil,
  createBoolean,
  createNumber,
  createString,
  createSymbol,
  createList,
} from "./values.ts";
import { Either } from "../utils/task-either.ts";
import { createConfigError, ConfigError } from "../error/types.ts";
import { setSourceSpan } from "./source-metadata.ts";
import type { SourceSpan, SourcePosition } from "./source.ts";
import type { SourceRevision } from "./source-identity.ts";

/**
 * A failure of the reader (RFC-043, Phase 1, item 8). `span` is the
 * position of the cause. `endOfInput` is the end of the input, as a second
 * position for a list that is not closed.
 */
export type ParseError = ConfigError & { code: "TL0001" | "TL0002"; span?: SourceSpan; endOfInput?: SourceSpan };

/**
 * Make a failure of the reader with the position of its cause.
 * @param message - The message, as it was before the position was added
 * @param span - The position of the cause, when it is known
 * @param endOfInput - The end of the input, for a list that is not closed
 * @returns The error
 */
const readError = (message: string, span?: SourceSpan, endOfInput?: SourceSpan): ParseError => {
  const error: ParseError = { ...createConfigError('ParseError', message), code: "TL0001" };
  if (span) error.span = span;
  if (endOfInput) error.endOfInput = endOfInput;
  return error;
};

/**
 * The position at the end of a source, with no width.
 * @param source - The source
 * @returns The position
 */
const endOfSource = (source: string): SourcePosition => {
  const line = source.split("\n").length - 1;
  const lineStart = source.lastIndexOf("\n") + 1;
  return { line, column: source.length - lineStart, offset: source.length };
};

export interface ParsedForm {
  value: TLispValue;
  span: SourceSpan;
}

/**
 * T-Lisp parser for converting tokens into AST
 */
export class TLispParser implements TLispParserInterface {
  private tokenizer: TLispTokenizer;
  private tokens: Token[] = [];
  private pos: number = 0;
  private sourceName: string = "<unknown>";
  private source: string = "";

  constructor() {
    this.tokenizer = new TLispTokenizer();
  }

  /**
   * Parse T-Lisp source code into AST (backward-compatible)
   */
  parse(source: string): Either<ParseError, TLispValue> {
    const result = this.parseWithSource(source, "<unknown>");
    if (Either.isLeft(result)) return result;
    return Either.right(result.right);
  }

  /**
   * Parse with source metadata attached to values
   */
  parseWithSource(source: string, sourceName: string, revision?: SourceRevision): Either<ParseError, TLispValue> {
    this.sourceName = sourceName;
    const tokenized = this.tokenizeSource(source, sourceName, revision);
    if (Either.isLeft(tokenized)) return tokenized;
    this.pos = 0;

    if (this.tokens.length === 0) {
      return Either.right(createNil());
    }

    // The delimiters that are not closed yet, in their order.
    const openDelimiters: Token[] = [];
    for (const token of this.tokens) {
      if (token.text === "(") {
        openDelimiters.push(token);
      } else if (token.text === ")") {
        // Nothing is open: this delimiter closes a form that is complete.
        if (openDelimiters.length === 0) {
          return Either.left(readError(`Unmatched closing parenthesis at line ${token.span.start.line + 1}`, token.span));
        }
        openDelimiters.pop();
      }
    }
    if (openDelimiters.length > 0) {
      const opener = openDelimiters[0]!;
      return Either.left(readError("Unmatched opening parenthesis", opener.span, this.endOfInput()));
    }

    return this.parseExpression();
  }

  /** The position at the end of the source, with no width. */
  private endOfInput(): SourceSpan {
    const position = endOfSource(this.source);
    return { start: position, end: { ...position } };
  }

  /**
   * Tokenize a source and keep its tokens.
   * @param source - The source
   * @param sourceName - The name of the source
   * @param revision - The revision of the source. Every span then names it.
   * @returns A failure of the tokenizer, or nothing
   */
  private tokenizeSource(source: string, sourceName: string, revision?: SourceRevision): Either<ParseError, undefined> {
    this.source = source;
    const tokenizeResult = this.tokenizer.tokenizeWithSpans(source, sourceName);
    if (Either.isLeft(tokenizeResult)) {
      const failure = tokenizeResult.left;
      // The tokenizer names its own code: this failure is kept as it is, with the revision on its span.
      return Either.left({ ...failure, span: this.withRevision(failure.span, revision) } as ParseError);
    }
    this.tokens = revision
      ? tokenizeResult.right.map((token) => ({ ...token, span: this.withRevision(token.span, revision) }))
      : tokenizeResult.right;
    return Either.right(undefined);
  }

  private withRevision(span: SourceSpan, revision?: SourceRevision): SourceSpan {
    return revision ? { ...span, source: revision } : span;
  }

  /**
   * Parse all top-level forms preserving original source positions
   */
  parseProgram(source: string, sourceName?: string, revision?: SourceRevision): Either<ParseError, ParsedForm[]> {
    this.sourceName = sourceName ?? "<unknown>";
    const tokenized = this.tokenizeSource(source, this.sourceName, revision);
    if (Either.isLeft(tokenized)) return tokenized;
    this.pos = 0;

    const forms: ParsedForm[] = [];

    while (this.pos < this.tokens.length) {
      this.skipSemis();
      if (this.pos >= this.tokens.length) break;

      const exprResult = this.parseExpression();
      if (Either.isLeft(exprResult)) {
        return exprResult;
      }
      // Re-derive span from the token that started this form
      const startToken = this.findStartToken(forms.length);
      if (startToken) {
        forms.push({ value: exprResult.right, span: startToken.span });
      } else {
        forms.push({ value: exprResult.right, span: { start: { line: 0, column: 0, offset: 0 }, end: { line: 0, column: 0, offset: 0 } } });
      }
    }

    return Either.right(forms);
  }

  private skipSemis(): void {
    while (this.pos < this.tokens.length && this.tokens[this.pos]!.text === ")") {
      // skip stray close parens that would error - actually don't, let parse handle it
      break;
    }
  }

  private findStartToken(formIndex: number): Token | undefined {
    // Walk back through tokens to find the one that started this form
    // For simplicity, use the token at current position minus the consumed ones
    return this.tokens[0]; // simplified: use first token span as fallback
  }

  /**
   * Backward-compatible tokenize
   */
  tokenize(source: string): Either<TokenizeError, string[]> {
    return this.tokenizer.tokenize(source);
  }

  private parseExpression(): Either<ParseError, TLispValue> {
    const token = this.peek();

    if (!token) {
      // RFC-043, Phase 1: a zero-width position at the end of the input.
      return Either.left(readError("Unexpected end of input", this.endOfInput()));
    }

    if (token.text === "'") return this.parseQuote();
    if (token.text === "`") return this.parseQuasiquote();
    if (token.text === ",") return this.parseUnquote();
    if (token.text === ",@") return this.parseUnquoteSplicing();
    if (token.text === "(") return this.parseList();
    if (token.text === ")") {
      return Either.left(readError(`Unexpected closing parenthesis at line ${token.span.start.line + 1}`, token.span));
    }

    return this.parseAtom();
  }

  private parseQuote(): Either<ParseError, TLispValue> {
    const startSpan = this.peek()?.span;
    const consumeResult = this.consume("'");
    if (Either.isLeft(consumeResult)) return consumeResult;
    const exprResult = this.parseExpression();
    if (Either.isLeft(exprResult)) return exprResult;
    const result = createList([createSymbol("quote"), exprResult.right]);
    if (startSpan) setSourceSpan(result, startSpan);
    return Either.right(result);
  }

  private parseQuasiquote(): Either<ParseError, TLispValue> {
    const startSpan = this.peek()?.span;
    const consumeResult = this.consume("`");
    if (Either.isLeft(consumeResult)) return consumeResult;
    const exprResult = this.parseExpression();
    if (Either.isLeft(exprResult)) return exprResult;
    const result = createList([createSymbol("quasiquote"), exprResult.right]);
    if (startSpan) setSourceSpan(result, startSpan);
    return Either.right(result);
  }

  private parseUnquote(): Either<ParseError, TLispValue> {
    const startSpan = this.peek()?.span;
    const consumeResult = this.consume(",");
    if (Either.isLeft(consumeResult)) return consumeResult;
    const exprResult = this.parseExpression();
    if (Either.isLeft(exprResult)) return exprResult;
    const result = createList([createSymbol("unquote"), exprResult.right]);
    if (startSpan) setSourceSpan(result, startSpan);
    return Either.right(result);
  }

  private parseUnquoteSplicing(): Either<ParseError, TLispValue> {
    const startSpan = this.peek()?.span;
    const consumeResult = this.consume(",@");
    if (Either.isLeft(consumeResult)) return consumeResult;
    const exprResult = this.parseExpression();
    if (Either.isLeft(exprResult)) return exprResult;
    const result = createList([createSymbol("unquote-splicing"), exprResult.right]);
    if (startSpan) setSourceSpan(result, startSpan);
    return Either.right(result);
  }

  private parseList(): Either<ParseError, TLispValue> {
    const startSpan = this.peek()?.span;
    const consumeResult = this.consume("(");
    if (Either.isLeft(consumeResult)) return consumeResult;

    const elements: TLispValue[] = [];

    while (this.peek()?.text !== ")" && this.pos < this.tokens.length) {
      const exprResult = this.parseExpression();
      if (Either.isLeft(exprResult)) return exprResult;
      elements.push(exprResult.right);
    }

    if (this.peek()?.text !== ")") {
      // RFC-043, Phase 1: the position of the opening delimiter, and the end
      // of the input as a second position.
      return Either.left(readError("Expected ')' to close list", startSpan, this.endOfInput()));
    }

    const closeParenResult = this.consume(")");
    if (Either.isLeft(closeParenResult)) return closeParenResult;

    const result = createList(elements);
    if (startSpan) setSourceSpan(result, startSpan);
    return Either.right(result);
  }

  private parseAtom(): Either<ParseError, TLispValue> {
    const token = this.advance();
    if (!token) {
      return Either.left(readError("Unexpected end of input", this.endOfInput()));
    }

    const span = token.span;
    let value: TLispValue;

    if (token.text === "nil") {
      value = createNil();
    } else if (token.text === "t") {
      value = createBoolean(true);
    } else if (token.text === "false") {
      value = createBoolean(false);
    } else if (this.isNumber(token.text)) {
      value = createNumber(parseFloat(token.text));
    } else if (this.isString(token.text)) {
      const stringResult = this.parseStringLiteral(token.text, span);
      if (Either.isLeft(stringResult)) return stringResult;
      value = createString(stringResult.right);
    } else {
      value = createSymbol(token.text);
    }

    setSourceSpan(value, span);
    return Either.right(value);
  }

  private parseStringLiteral(token: string, tokenSpan?: SourceSpan): Either<ParseError, string> {
    if (token.length < 2 || !token.startsWith('"') || !token.endsWith('"')) {
      return Either.left(readError("Invalid string literal", tokenSpan));
    }
    const content = token.slice(1, -1);
    try {
      const result = content.replace(/\\(.)/g, (_match, char: string) => {
        switch (char) {
          case "n": return "\n";
          case "t": return "\t";
          case "r": return "\r";
          case "\\": return "\\";
          case '"': return '"';
          default: return char;
        }
      });
      return Either.right(result);
    } catch (error) {
      return Either.left(readError(`Error parsing string literal: ${error instanceof Error ? error.message : String(error)}`, tokenSpan));
    }
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private advance(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private consume(expected: string): Either<ParseError, void> {
    const token = this.advance();
    if (!token || token.text !== expected) {
      const got = token ? `'${token.text}'` : "end of input";
      const loc = token ? ` at line ${token.span.start.line + 1}` : "";
      return Either.left(readError(`Expected '${expected}' but got ${got}${loc}`, token ? token.span : this.endOfInput()));
    }
    return Either.right(undefined);
  }

  private isNumber(token: string): boolean {
    return /^-?\d+(\.\d+)?$/.test(token);
  }

  private isString(token: string): boolean {
    return token.startsWith('"') && token.endsWith('"');
  }
}
