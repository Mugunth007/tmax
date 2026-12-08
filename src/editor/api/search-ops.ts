/**
 * @file search-ops.ts
 * @description Search operations for T-Lisp editor API (US-1.5.1, US-1.5.2)
 *
 * Implements Vim-style search:
 * - search-forward: move to next match (/pattern)
 * - search-backward: move to previous match (?pattern)
 * - search-next: repeat search in same direction (n)
 * - search-previous: repeat search in opposite direction (N)
 * - word-under-cursor-next: search for next occurrence of word under cursor (*)
 * - word-under-cursor-previous: search for previous occurrence of word under cursor (#)
 * - search-pattern-get: get current search pattern
 * - search-direction-get: get current search direction
 * - search-clear: clear search state
 * - search-find-all-matches: find all match positions (SPEC-035 isearch)
 * - search-set-highlight-ranges: set highlight ranges for matches (SPEC-035)
 * - search-incremental-start: start incremental search (SPEC-035)
 * - search-incremental-update: update incremental search pattern (SPEC-035)
 * - search-incremental-backspace: remove last char from isearch (SPEC-035)
 * - search-incremental-finish: accept current match (SPEC-035)
 * - search-incremental-cancel: cancel and restore position (SPEC-035)
 * - search-incremental-active-p: is an incremental search in progress (#431)
 */

import type { TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createString, createNil, createSymbol, createNumber, createList, createBoolean } from "../../tlisp/values.ts";
import type { TextBuffer } from "../../core/contracts/buffer.ts";
import type { Range } from "../../core/contracts/primitives.ts";
import { runModel, readModelField, type EditorModelAccess } from "./state-context.ts";
import { Either } from "../../utils/task-either.ts";
import { isWordChar } from "./text-utils.ts";
import {
  validateArgsCount,
  validateArgType,
  validateBufferExists
} from "../../utils/validation.ts";
import {
  createValidationError,
  createBufferError,
  AppError
} from "../../error/types.ts";

/**
 * Find the next occurrence of a pattern in forward direction
 * @param text - Full text content
 * @param pattern - Pattern to search for
 * @param startLine - Starting line
 * @param startColumn - Starting column
 * @returns Position of next match or null if not found
 */
function findNextMatch(
  text: string,
  pattern: string,
  startLine: number,
  startColumn: number,
  atPoint: boolean = false,
): { line: number; column: number } | null {
  const lines = text.split('\n');

  // For at-point (isearch), start AT the current position; for vim / and *,
  // start at current + 1 to advance past the cursor. #73 / BUG-56.
  let currentLine = startLine;
  let currentColumn = atPoint ? startColumn : startColumn + 1;

  // Check if there's a match at the current position
  if (!atPoint) {
    const currentLineText = lines[currentLine];
    if (currentLineText && currentLineText.indexOf(pattern) === startColumn) {
      // Skip past this match
      currentColumn = startColumn + pattern.length;
    }
  }

  // Search forward through the buffer
  while (currentLine < lines.length) {
    const lineText = lines[currentLine]!;
    
    // Find pattern in current line starting from currentColumn
    const index = lineText.indexOf(pattern, currentColumn);
    
    if (index !== -1) {
      return { line: currentLine, column: index };
    }

    // Move to next line
    currentLine++;
    currentColumn = 0;
  }

  // Wrap around to beginning
  for (let wrapLine = 0; wrapLine <= startLine; wrapLine++) {
    const lineText = lines[wrapLine]!;
    const index = lineText.indexOf(pattern, 0);
    
    if (index !== -1) {
      return { line: wrapLine, column: index };
    }
  }

  return null;
}

/**
 * Find the previous occurrence of a pattern in backward direction
 * @param text - Full text content
 * @param pattern - Pattern to search for
 * @param startLine - Starting line
 * @param startColumn - Starting column
 * @returns Position of previous match or null if not found
 */
function findPreviousMatch(
  text: string,
  pattern: string,
  startLine: number,
  startColumn: number
): { line: number; column: number } | null {
  const lines = text.split('\n');

  // Start searching from current position - 1 (to avoid matching current position)
  let currentLine = startLine;
  let currentColumn = startColumn - 1;

  // Search backward through the buffer
  while (currentLine >= 0) {
    const lineText = lines[currentLine]!;
    
    // Find the last occurrence of pattern before currentColumn
    const allMatches: number[] = [];
    let searchFrom = 0;
    while (true) {
      const matchIndex = lineText.indexOf(pattern, searchFrom);
      if (matchIndex === -1 || matchIndex >= currentColumn) break;
      allMatches.push(matchIndex);
      searchFrom = matchIndex + 1;
    }
    
    if (allMatches.length > 0) {
      return { line: currentLine, column: allMatches[allMatches.length - 1]! };
    }

    // Move to previous line
    currentLine--;
    if (currentLine >= 0) {
      currentColumn = lines[currentLine]!.length;
    }
  }

  // Wrap around to end
  for (let wrapLine = lines.length - 1; wrapLine >= startLine; wrapLine--) {
    const lineText = lines[wrapLine]!;
    const index = lineText.lastIndexOf(pattern);
    
    if (index !== -1) {
      return { line: wrapLine, column: index };
    }
  }

  return null;
}

/**
 * Create search operations API functions
 * @param getCurrentBuffer - Function to get current buffer
 * @param getCursorLine - Function to get cursor line
 * @param setCursorLine - Function to set cursor line
 * @param getCursorColumn - Function to get cursor column
 * @param setCursorColumn - Function to set cursor column
 * @param setStatusMessage - Function to set status message
 * @returns Map of search function names to implementations
 */
export function createSearchOps(
  access: EditorModelAccess,
  setCursorLine: (line: number) => void,
  setCursorColumn: (column: number) => void,
  setStatusMessage: (message: string) => void,
  setSearchMatches?: (ranges: Range[]) => void
): Map<string, TLispFunctionImpl> {
  // CHORE-44 Change 1: per-editor search state lives on the model-held
  // `access.getModel().session.search` object; mutated in place.
  const s = access.getModel().session.search;

  // CHORE-39 Phase 4: cursor/buffer reads flow through the State monad against
  // EditorModel; writes stay on the supplied setters to preserve side effects.
  const getCursorLine = (): number => runModel(access, readModelField("cursorPosition")).line;
  const getCursorColumn = (): number => runModel(access, readModelField("cursorPosition")).column;
  const getCurrentBuffer = (): TextBuffer | null =>
    runModel(access, readModelField("currentBuffer")) ?? null;
  const api = new Map<string, TLispFunctionImpl>();

  /**
   * Every occurrence of PATTERN in TEXT: a range on one line for each (#422: the editor holds the
   * matches of a search as ranges, and draws a range on one line).
   */
  function rangesOf(text: string, pattern: string): Range[] {
    const ranges: Range[] = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      let col = 0;
      while (true) {
        const idx = lines[i]!.indexOf(pattern, col);
        if (idx === -1) break;
        ranges.push({ start: { line: i, column: idx }, end: { line: i, column: idx + pattern.length } });
        col = idx + 1;
      }
    }
    return ranges;
  }

  /**
   * Hold on the editor every match of PATTERN in the current buffer (#431): after a search that moved
   * the cursor from a key of the normal mode (`n`, `N`, `*`, `#`), the matches have their background,
   * as they have it after Enter. `search-forward` and `search-backward` hold nothing by themselves.
   */
  function holdMatchesOf(pattern: string): void {
    const buffer = getCurrentBuffer();
    const content = buffer?.getContent();
    const ranges = buffer && content && Either.isRight(content) ? rangesOf(content.right, pattern) : [];
    s.isearchHighlightRanges = ranges;
    if (setSearchMatches) setSearchMatches(ranges);
  }

  /**
   * search-forward - search for pattern forward (/pattern)
   * Usage: (search-forward "pattern")
   */
  api.set("search-forward", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-forward requires 1 argument: pattern',
        'args',
        args,
        '1 argument'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    // Get pattern (empty string reuses previous pattern)
    let pattern = "";
    if (args[0]!.type === "string") {
      pattern = args[0]!.value as string;
    }

    // Reuse previous pattern if empty
    if (pattern === "" && s.lastSearchPattern !== "") {
      pattern = s.lastSearchPattern;
    } else if (pattern !== "") {
      s.lastSearchPattern = pattern;
      s.lastSearchDirection = "forward";
    } else {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'No previous search pattern',
        'pattern',
        pattern,
        'non-empty string or previous search'
      ));
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Find next match
    const match = findNextMatch(text, pattern, currentLine, currentColumn);
    
    if (!match) {
      setStatusMessage(`Pattern '${pattern}' not found`);
      return Either.left(createBufferError('OutOfBounds', `Pattern '${pattern}' not found`));
    }

    // Update cursor position
    setCursorLine(match.line);
    setCursorColumn(match.column);

    setStatusMessage(`Found: ${pattern}`);
    return Either.right(createNil());
  });

  /**
   * search-backward - search for pattern backward (?pattern)
   * Usage: (search-backward "pattern")
   */
  api.set("search-backward", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-backward requires 1 argument: pattern',
        'args',
        args,
        '1 argument'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    // Get pattern (empty string reuses previous pattern)
    let pattern = "";
    if (args[0]!.type === "string") {
      pattern = args[0]!.value as string;
    }

    // Reuse previous pattern if empty
    if (pattern === "" && s.lastSearchPattern !== "") {
      pattern = s.lastSearchPattern;
    } else if (pattern !== "") {
      s.lastSearchPattern = pattern;
      s.lastSearchDirection = "backward";
    } else {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'No previous search pattern',
        'pattern',
        pattern,
        'non-empty string or previous search'
      ));
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Find previous match
    const match = findPreviousMatch(text, pattern, currentLine, currentColumn);
    
    if (!match) {
      setStatusMessage(`Pattern '${pattern}' not found`);
      return Either.left(createBufferError('OutOfBounds', `Pattern '${pattern}' not found`));
    }

    // Update cursor position
    setCursorLine(match.line);
    setCursorColumn(match.column);

    setStatusMessage(`Found: ${pattern}`);
    return Either.right(createNil());
  });

  /**
   * search-next - repeat search in same direction (n)
   * Usage: (search-next)
   */
  api.set("search-next", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-next requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    if (s.lastSearchPattern === "") {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'No previous search pattern',
        'pattern',
        '',
        'previous search required'
      ));
    }

    // Repeat search in same direction
    const result = s.lastSearchDirection === "forward"
      ? api.get("search-forward")!([createString(s.lastSearchPattern)])
      : api.get("search-backward")!([createString(s.lastSearchPattern)]);
    // #431: the matches of the pattern are held when the cursor reached one
    if (Either.isRight(result)) holdMatchesOf(s.lastSearchPattern);
    return result;
  });

  /**
   * search-previous - repeat search in opposite direction (N)
   * Usage: (search-previous)
   */
  api.set("search-previous", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-previous requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    if (s.lastSearchPattern === "") {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'No previous search pattern',
        'pattern',
        '',
        'previous search required'
      ));
    }

    // Repeat search in opposite direction
    const result = s.lastSearchDirection === "forward"
      ? api.get("search-backward")!([createString(s.lastSearchPattern)])
      : api.get("search-forward")!([createString(s.lastSearchPattern)]);
    // #431: the matches of the pattern are held when the cursor reached one
    if (Either.isRight(result)) holdMatchesOf(s.lastSearchPattern);
    return result;
  });

  /**
   * search-pattern-get - get current search pattern
   * Usage: (search-pattern-get)
   */
  api.set("search-pattern-get", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-pattern-get requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    return Either.right(createString(s.lastSearchPattern));
  });

  /**
   * search-direction-get - get current search direction
   * Usage: (search-direction-get)
   */
  api.set("search-direction-get", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-direction-get requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    return Either.right(createSymbol(s.lastSearchDirection));
  });

  /**
   * search-clear - clear search state
   * Usage: (search-clear)
   */
  api.set("search-clear", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-clear requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    s.lastSearchPattern = "";
    s.lastSearchDirection = "forward";
    setStatusMessage("Search cleared");

    return Either.right(createNil());
  });

  /**
   * search-clear-highlights - clear visible search highlights only.
   * Spec: SPEC-044 Phase 1.E. Unlike search-clear, this preserves the last
   * search pattern and direction so `n`/`N` still jump after :nohl.
   * Usage: (search-clear-highlights)
   */
  api.set("search-clear-highlights", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-clear-highlights requires 0 arguments',
        'args',
        args.length,
        '0 arguments'
      ));
    }

    s.isearchHighlightRanges = [];
    if (setSearchMatches) setSearchMatches([]);

    return Either.right(createNil());
  });

  /**
   * Extract word under cursor
   * @param text - Full text content
   * @param line - Current line
   * @param column - Current column
   * @returns Word under cursor or empty string if not on a word
   */
  function extractWordUnderCursor(
    text: string,
    line: number,
    column: number
  ): string {
    const lines = text.split('\n');

    // Validate position
    if (line < 0 || line >= lines.length) {
      return "";
    }

    const lineText = lines[line]!;
    if (column < 0 || column >= lineText.length) {
      return "";
    }

    // Check if current character is a word character
    const currentChar = lineText[column]!;
    if (!isWordChar(currentChar)) {
      return "";
    }

    // Find start of word
    let start = column;
    while (start > 0 && isWordChar(lineText[start - 1]!)) {
      start--;
    }

    // Find end of word
    let end = column;
    while (end < lineText.length && isWordChar(lineText[end]!)) {
      end++;
    }

    return lineText.substring(start, end);
  }

  /**
   * Check if character is a word character (alphanumeric or underscore)
   * @param char - Character to check
   * @returns true if character is a word character
   */
  /**
   * word-under-cursor-next - search for next occurrence of word under cursor (*)
   * Usage: (word-under-cursor-next)
   */
  api.set("word-under-cursor-next", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'word-under-cursor-next requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Extract word under cursor
    const word = extractWordUnderCursor(text, currentLine, currentColumn);

    if (word === "") {
      setStatusMessage("No word under cursor");
      return Either.left(createBufferError('InvalidOperation', 'No word under cursor'));
    }

    // Set search pattern and direction
    s.lastSearchPattern = word;
    s.lastSearchDirection = "forward";

    // Find next match
    const match = findNextMatch(text, word, currentLine, currentColumn);

    if (!match) {
      setStatusMessage(`Word '${word}' not found`);
      return Either.left(createBufferError('OutOfBounds', `Word '${word}' not found`));
    }

    // Update cursor position
    setCursorLine(match.line);
    setCursorColumn(match.column);
    holdMatchesOf(word); // #431

    setStatusMessage(`Found: ${word}`);
    return Either.right(createNil());
  });

  /**
   * word-under-cursor-previous - search for previous occurrence of word under cursor (#)
   * Usage: (word-under-cursor-previous)
   */
  api.set("word-under-cursor-previous", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'word-under-cursor-previous requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Extract word under cursor
    const word = extractWordUnderCursor(text, currentLine, currentColumn);

    if (word === "") {
      setStatusMessage("No word under cursor");
      return Either.left(createBufferError('InvalidOperation', 'No word under cursor'));
    }

    // Set search pattern and direction
    s.lastSearchPattern = word;
    s.lastSearchDirection = "backward";

    // Find previous match
    const match = findPreviousMatch(text, word, currentLine, currentColumn);

    if (!match) {
      setStatusMessage(`Word '${word}' not found`);
      return Either.left(createBufferError('OutOfBounds', `Word '${word}' not found`));
    }

    // Update cursor position
    setCursorLine(match.line);
    setCursorColumn(match.column);
    holdMatchesOf(word); // #431

    setStatusMessage(`Found: ${word}`);
    return Either.right(createNil());
  });

  // ==========================================================================
  // Incremental search primitives (SPEC-035)
  // ==========================================================================

  /**
   * search-find-all-matches - find all occurrences of pattern
   * Usage: (search-find-all-matches "pattern")
   * Returns list of (line column) pairs
   */
  api.set("search-find-all-matches", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "search-find-all-matches");
    if (Either.isLeft(argsValidation)) return Either.left(argsValidation.left);

    const patternArg = args[0]!
    if (patternArg.type !== "string") {
      return Either.left(createValidationError('TypeError', 'Pattern must be a string', 'pattern', patternArg, 'string'));
    }

    const pattern = patternArg.value as string;
    if (pattern === "") return Either.right(createList([]));

    const buf = getCurrentBuffer();
    const bufVal = validateBufferExists(buf);
    if (Either.isLeft(bufVal)) return Either.left(bufVal.left);

    const contentResult = buf!.getContent();
    if (Either.isLeft(contentResult)) return Either.left(createBufferError('Underflow', 'Failed to read buffer'));

    const lines = contentResult.right.split('\n');
    const matches: TLispValue[] = [];

    for (let i = 0; i < lines.length; i++) {
      let col = 0;
      while (true) {
        const idx = lines[i]!.indexOf(pattern, col);
        if (idx === -1) break;
        matches.push(createList([createNumber(i), createNumber(idx)]));
        col = idx + 1;
      }
    }

    return Either.right(createList(matches));
  });

  /**
   * search-set-highlight-ranges - set search match highlight ranges
   * Usage: (search-set-highlight-ranges ((line col len) ...))
   */
  api.set("search-set-highlight-ranges", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 1) {
      return Either.left(createValidationError('ConstraintViolation', 'search-set-highlight-ranges requires 1 argument', 'args', args.length, '1'));
    }

    const ranges: Range[] = [];
    const listArg = args[0]!
    if (listArg.type === "list") {
      for (const item of listArg.value as TLispValue[]) {
        if (item.type === "list") {
          const parts = item.value as TLispValue[];
          if (parts.length >= 3 && parts[0]!.type === "number" && parts[1]!.type === "number" && parts[2]!.type === "number") {
            ranges.push({
              start: { line: parts[0]!.value as number, column: parts[1]!.value as number },
              end: { line: parts[0]!.value as number, column: (parts[1]!.value as number) + (parts[2]!.value as number) }
            });
          }
        }
      }
    }

    s.isearchHighlightRanges = ranges;
    if (setSearchMatches) setSearchMatches(ranges);

    return Either.right(createNil());
  });

  /**
   * search-incremental-start - begin incremental search
   * Usage: (search-incremental-start "forward")
   */
  api.set("search-incremental-start", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const dir = args.length > 0 && args[0]!.type === "string" ? args[0]!.value as string : "forward";
    s.isearchActive = true;
    s.isearchPattern = "";
    s.isearchDirection = dir === "backward" ? "backward" : "forward";
    s.isearchOriginLine = getCursorLine();
    s.isearchOriginColumn = getCursorColumn();
    s.isearchHighlightRanges = [];
    if (setSearchMatches) setSearchMatches([]);
    setStatusMessage(`I-search${dir === "backward" ? " backward" : ""}: `);
    return Either.right(createNil());
  });

  /**
   * search-incremental-update - append char to isearch pattern
   * Usage: (search-incremental-update "c")
   */
  api.set("search-incremental-update", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (!s.isearchActive) {
      return Either.left(createValidationError('ConstraintViolation', 'No active incremental search', 'isearch', null, 'active search'));
    }

    const argsValidation = validateArgsCount(args, 1, "search-incremental-update");
    if (Either.isLeft(argsValidation)) return Either.left(argsValidation.left);

    if (args[0]!.type !== "string") {
      return Either.left(createValidationError('TypeError', 'Character must be a string', 'char', args[0]!, 'string'));
    }

    s.isearchPattern += args[0]!.value as string;

    const buf = getCurrentBuffer();
    const bufVal = validateBufferExists(buf);
    if (Either.isLeft(bufVal)) return Either.left(bufVal.left);

    const contentResult = buf!.getContent();
    if (Either.isLeft(contentResult)) return Either.left(createBufferError('Underflow', 'Failed to read buffer'));

    const text = contentResult.right;
    const match = s.isearchDirection === "forward"
      ? findNextMatch(text, s.isearchPattern, s.isearchOriginLine, s.isearchOriginColumn, true)
      : findPreviousMatch(text, s.isearchPattern, s.isearchOriginLine, s.isearchOriginColumn);

    // Build highlight ranges for all matches
    const ranges = rangesOf(text, s.isearchPattern);
    s.isearchHighlightRanges = ranges;
    if (setSearchMatches) setSearchMatches(ranges);

    if (match) {
      setCursorLine(match.line);
      setCursorColumn(match.column);
      setStatusMessage(`I-search${s.isearchDirection === "backward" ? " backward" : ""}: ${s.isearchPattern}`);
    } else {
      setStatusMessage(`Failing I-search${s.isearchDirection === "backward" ? " backward" : ""}: ${s.isearchPattern}`);
    }

    return Either.right(createBoolean(match !== null));
  });

  /**
   * search-incremental-backspace - remove last char from isearch pattern
   * Usage: (search-incremental-backspace)
   */
  api.set("search-incremental-backspace", (_args: TLispValue[]): Either<AppError, TLispValue> => {
    if (!s.isearchActive) {
      return Either.left(createValidationError('ConstraintViolation', 'No active incremental search', 'isearch', null, 'active search'));
    }

    if (s.isearchPattern.length === 0) {
      return Either.right(createString(""));
    }

    s.isearchPattern = s.isearchPattern.slice(0, -1);

    if (s.isearchPattern.length === 0) {
      setCursorLine(s.isearchOriginLine);
      setCursorColumn(s.isearchOriginColumn);
      s.isearchHighlightRanges = [];
      if (setSearchMatches) setSearchMatches([]);
      setStatusMessage(`I-search${s.isearchDirection === "backward" ? " backward" : ""}: `);
      return Either.right(createString(""));
    }

    const buf = getCurrentBuffer();
    const bufVal = validateBufferExists(buf);
    if (Either.isLeft(bufVal)) return Either.left(bufVal.left);

    const contentResult = buf!.getContent();
    if (Either.isLeft(contentResult)) return Either.left(createBufferError('Underflow', 'Failed to read buffer'));

    const text = contentResult.right;
    const match = s.isearchDirection === "forward"
      ? findNextMatch(text, s.isearchPattern, s.isearchOriginLine, s.isearchOriginColumn, true)
      : findPreviousMatch(text, s.isearchPattern, s.isearchOriginLine, s.isearchOriginColumn);

    const ranges = rangesOf(text, s.isearchPattern);
    s.isearchHighlightRanges = ranges;
    if (setSearchMatches) setSearchMatches(ranges);

    if (match) {
      setCursorLine(match.line);
      setCursorColumn(match.column);
    }
    setStatusMessage(`I-search${s.isearchDirection === "backward" ? " backward" : ""}: ${s.isearchPattern}`);

    return Either.right(createString(s.isearchPattern));
  });

  /**
   * search-incremental-finish - accept current match and exit isearch
   * Usage: (search-incremental-finish)
   */
  api.set("search-incremental-finish", (_args: TLispValue[]): Either<AppError, TLispValue> => {
    if (!s.isearchActive) return Either.right(createNil());
    s.isearchActive = false;
    s.lastSearchPattern = s.isearchPattern;
    s.lastSearchDirection = s.isearchDirection;
    // #431: Enter leaves the colour on the matches. They stay on the editor until :nohl
    // (search-clear-highlights) or the next search, whose start takes them off. The status line
    // says "Found" only when the pattern has a match in the buffer: the buffer is asked, not the
    // matches the editor holds (a program may have taken those off while the search ran).
    const content = s.isearchPattern === "" ? null : getCurrentBuffer()?.getContent();
    const found = !!content && Either.isRight(content) && content.right.includes(s.isearchPattern);
    setStatusMessage(s.isearchPattern === "" ? "Search ended" : found ? `Found: ${s.isearchPattern}` : `Pattern '${s.isearchPattern}' not found`);
    return Either.right(createNil());
  });

  /**
   * search-incremental-cancel - cancel isearch, restore original position
   * Usage: (search-incremental-cancel)
   */
  api.set("search-incremental-cancel", (_args: TLispValue[]): Either<AppError, TLispValue> => {
    if (!s.isearchActive) return Either.right(createNil());
    setCursorLine(s.isearchOriginLine);
    setCursorColumn(s.isearchOriginColumn);
    s.isearchActive = false;
    s.isearchPattern = "";
    s.isearchHighlightRanges = [];
    if (setSearchMatches) setSearchMatches([]);
    setStatusMessage("Quit");
    return Either.right(createNil());
  });

  /**
   * search-incremental-active-p - is an incremental search in progress? (#431)
   * Usage: (search-incremental-active-p)
   * Answers t from search-incremental-start until search-incremental-finish or
   * search-incremental-cancel. The normal mode gives every key to the search
   * while this is true.
   */
  api.set("search-incremental-active-p", (args: TLispValue[]): Either<AppError, TLispValue> => {
    if (args.length !== 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'search-incremental-active-p requires 0 arguments',
        'args',
        args.length,
        '0 arguments'
      ));
    }

    return Either.right(createBoolean(s.isearchActive));
  });

  return api;
}
