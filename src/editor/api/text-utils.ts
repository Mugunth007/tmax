/**
 * @file text-utils.ts
 * @description Shared text utility functions for editor operations
 *
 * Single source of truth for word character detection, word boundary
 * finding, and whitespace utilities used across editor API modules.
 */

import { Either } from "../../utils/task-either.ts";
import { unitEndAfter, unitStartOf } from "../../core/character-units.ts";

// #381: the scans below walk CHARACTERS — what the terminal draws as one —
// never UTF-16 code units. A character's class is the class of its first
// code point: a keycap (1 + its selector + its cap) is a digit, a letter
// with a combining accent is a letter. Walking code units stopped a word at
// the accent of its last letter (dw then left the blank after the word) and
// at the selector of a keycap.
// (word-ops.ts keeps its own scanners for the w b e motions: where they
// land is read by the cursor rule, which never leaves it inside a unit.)

/**
 * Check if a character is a word character (alphanumeric or underscore)
 */
export function isWordChar(char: string): boolean {
  return /[a-zA-Z0-9_]/.test(char);
}

/**
 * Check if a character is whitespace
 */
export function isWhitespace(char: string): boolean {
  return /^\s$/.test(char);
}

/**
 * The first code point of the character at COLUMN of LINE ("" at or past
 * the end of the line): the class of a character is the class of that.
 */
function charAt(line: string, column: number): string {
  if (column < 0 || column >= line.length) return "";
  return String.fromCodePoint(line.codePointAt(unitStartOf(line, column))!);
}

/**
 * The column after the character that starts at or holds COLUMN (the end
 * of the line once COLUMN is there or past it).
 */
function charAfter(line: string, column: number): number {
  if (column < 0 || column >= line.length) return Math.max(0, Math.min(line.length, column));
  return unitEndAfter(line, unitStartOf(line, column));
}

/**
 * Find the first non-blank column in a line
 * @param lineText - Text of the line
 * @returns Column index of first non-blank character
 */
export function findFirstNonBlankColumn(lineText: string): number {
  let column = 0;
  while (column < lineText.length && /\s/.test(charAt(lineText, column))) {
    column = charAfter(lineText, column);
  }
  return column;
}

/**
 * Find the end of the current word starting from position.
 * Returns the position after the last character of the word.
 * Used by delete-word, change-word, yank-word operations.
 */
export function findWordEnd(
  text: string,
  line: number,
  column: number
): { line: number; column: number } {
  const lines = text.split('\n');

  if (lines.length === 0 || (lines.length === 1 && lines[0] === '')) {
    return { line: 0, column: 0 };
  }

  let currentLine = Math.max(0, Math.min(line, lines.length - 1));
  let currentColumn = Math.max(0, Math.min(column, lines[currentLine]!.length - 1));

  const lineText = lines[currentLine]!;
  currentColumn = unitStartOf(lineText, currentColumn);

  if (currentColumn >= lineText.length || !isWordChar(charAt(lineText, currentColumn))) {
    // Scan forward to the next word on this line.
    while (currentColumn < lineText.length && !isWordChar(charAt(lineText, currentColumn))) {
      currentColumn = charAfter(lineText, currentColumn);
    }

    if (currentColumn >= lineText.length && currentLine < lines.length - 1) {
      currentLine++;
      currentColumn = 0;
      while (currentLine < lines.length && currentColumn >= lines[currentLine]!.length) {
        currentLine++;
        currentColumn = 0;
      }
      return { line: currentLine, column: currentColumn };
    }
  }

  while (currentColumn < lineText.length && isWordChar(charAt(lineText, currentColumn))) {
    currentColumn = charAfter(lineText, currentColumn);
  }

  return { line: currentLine, column: currentColumn };
}

/**
 * Find the end of a word on a single line (for text-object operations).
 * Returns the column after the last word character.
 */
export function findWordEndOnLine(
  content: string,
  line: number,
  column: number
): Either<string, number> {
  const lines = content.split("\n");

  if (line >= lines.length) {
    return Either.left("Line out of bounds");
  }

  const currentLine = lines[line]!;

  // Skip whitespace to find the word
  let col = unitStartOf(currentLine, column);
  while (col < currentLine.length && isWhitespace(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  // Find end of word
  while (col < currentLine.length && isWordChar(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  return Either.right(col);
}

/**
 * Find the end of a word on a single line including trailing whitespace.
 * Returns the column after trailing whitespace.
 */
export function findWordEndWithSpace(
  content: string,
  line: number,
  column: number
): Either<string, number> {
  const lines = content.split("\n");

  if (line >= lines.length) {
    return Either.left("Line out of bounds");
  }

  const currentLine = lines[line]!;

  // Skip whitespace to find the word
  let col = unitStartOf(currentLine, column);
  while (col < currentLine.length && isWhitespace(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  // Find end of word
  while (col < currentLine.length && isWordChar(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  // Include trailing whitespace
  while (col < currentLine.length && isWhitespace(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  return Either.right(col);
}

/**
 * Find the start of the word at the given position.
 * Returns the column of the first character of the word.
 */
export function findWordStart(
  content: string,
  line: number,
  column: number
): Either<string, number> {
  const lines = content.split("\n");

  if (line >= lines.length) {
    return Either.left("Line out of bounds");
  }

  const currentLine = lines[line]!;

  // Skip whitespace to find the word
  let col = unitStartOf(currentLine, column);
  while (col < currentLine.length && isWhitespace(charAt(currentLine, col))) {
    col = charAfter(currentLine, col);
  }

  // Find start of word
  while (col > 0 && isWordChar(charAt(currentLine, unitStartOf(currentLine, col - 1)))) {
    col = unitStartOf(currentLine, col - 1);
  }

  return Either.right(col);
}
