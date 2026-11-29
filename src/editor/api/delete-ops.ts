/**
 * @file delete-ops.ts
 * @description Delete operator operations for T-Lisp editor API (US-1.2.1)
 *
 * Implements Vim-style delete operator:
 * - delete-word: delete word (dw)
 * - delete-to-line-end: delete to end of line (d$)
 * - delete-line: delete current line (dd)
 * - delete-to-sentence-end: delete to end of sentence (d))
 * - All functions support count prefix for repeated deletions
 * - Deleted text stored in register for pasting
 * - Deleted text also added to kill ring (US-1.9.1)
 */

import type { TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createNumber, createString, createNil } from "../../tlisp/values.ts";
import type { TextBuffer } from "../../core/contracts/buffer.ts";
import type { Position, Range } from "../../core/contracts/primitives.ts";
import { runModel, readModelField, type EditorModelAccess } from "./state-context.ts";
import { Either } from "../../utils/task-either.ts";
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
import { readOnlyRefusal } from "./buffer-readonly.ts";
import type { EditorSession } from "../functional/domain-state.ts";

/**
 * Check if a character is a word character
 */
import { isWordChar, findWordEnd, findFirstNonBlankColumn } from "./text-utils.ts";

/**
 * Find the end of the current sentence
 * Sentences end with . ! or ? followed by whitespace or end of text
 */
function findSentenceEnd(
  text: string,
  line: number,
  column: number
): { line: number; column: number } {
  const lines = text.split('\n');

  // Handle empty text
  if (lines.length === 0 || (lines.length === 1 && lines[0] === '')) {
    return { line: 0, column: 0 };
  }

  // Clamp to valid range
  let currentLine = Math.max(0, Math.min(line, lines.length - 1));
  let currentColumn = Math.max(0, column);

  // Sentence terminators
  const terminators = ['.', '!', '?'];

  // Scan forward for sentence terminator
  while (currentLine < lines.length) {
    const lineText = lines[currentLine]!;

    while (currentColumn < lineText.length) {
      const char = lineText[currentColumn]!;

      if (terminators.includes(char)) {
        // Found terminator, move to next position
        currentColumn++;

        // Skip whitespace after terminator
        while (currentColumn < lineText.length && /\s/.test(lineText[currentColumn]!)) {
          currentColumn++;
        }

        // If we're at end of line, move to next line
        if (currentColumn >= lineText.length && currentLine < lines.length - 1) {
          currentLine++;
          currentColumn = 0;
        }

        return { line: currentLine, column: currentColumn };
      }

      currentColumn++;
    }

    // Move to next line
    currentLine++;
    currentColumn = 0;
  }

  // No sentence end found, return end of text
  return {
    line: lines.length - 1,
    column: lines[lines.length - 1]?.length || 0
  };
}

/**
 * Create delete operator API functions
 * @param getCurrentBuffer - Function to get current buffer
 * @param setCurrentBuffer - Function to set current buffer
 * @param getCursorLine - Function to get cursor line
 * @param setCursorLine - Function to set cursor line
 * @param getCursorColumn - Function to get cursor column
 * @param setCursorColumn - Function to set cursor column
 * @returns Map of delete operator function names to implementations
 */
export function createDeleteOps(
  access: EditorModelAccess,
  session: EditorSession,
  setCurrentBuffer: (buffer: TextBuffer) => void,
  setCursorLine: (line: number) => void,
  setCursorColumn: (column: number) => void
): Map<string, TLispFunctionImpl> {
  // CHORE-39 Phase 4: cursor/buffer reads flow through the State monad against
  // EditorModel; writes stay on the supplied setters to preserve side effects.
  const getCursorLine = (): number => runModel(access, readModelField("cursorPosition")).line;
  const getCursorColumn = (): number => runModel(access, readModelField("cursorPosition")).column;
  const getCurrentBuffer = (): TextBuffer | null =>
    runModel(access, readModelField("currentBuffer")) ?? null;

  // #341: the read-only question. Asked before the text of the current buffer changes.
  const refuseIfReadOnly = (buffer: TextBuffer | null): AppError | null =>
    readOnlyRefusal(access.getModel().session, access.getModel().buffers as Map<string, TextBuffer>, buffer);
  const api = new Map<string, TLispFunctionImpl>();

  /**
   * delete-word - delete word (dw command in Vim)
   * Usage: (delete-word) or (delete-word count)
   */
  api.set("delete-word", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // Allow 0 or 1 arguments
    if (args.length > 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'delete-word requires 0 or 1 argument: optional count',
        'args',
        args,
        '0 or 1 arguments'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }
    const readOnly = refuseIfReadOnly(currentBuffer);
    if (readOnly) return Either.left(readOnly);

    // Get count (default to 1)
    let count = 1;
    if (args.length === 1) {
      const countArg = args[0]!
      const typeValidation = validateArgType(countArg, "number", 0, "delete-word");
      if (Either.isLeft(typeValidation)) {
        return Either.left(typeValidation.left);
      }
      count = Math.max(0, countArg.value as number);
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    let startLine = getCursorLine();
    let startColumn = getCursorColumn();
    let endLine = startLine;
    let endColumn = startColumn;

    // Find end position after count words
    for (let i = 0; i < count; i++) {
      const endPos = findWordEnd(text, endLine, endColumn);
      endLine = endPos.line;
      endColumn = endPos.column;
    }

    const lines = text.split('\n');
    const endLineText = lines[endLine] ?? "";
    while (endColumn < endLineText.length && /\s/.test(endLineText[endColumn] ?? "")) {
      endColumn++;
    }

    // Get deleted text for register
    const deletedTextResult = currentBuffer!.getText({
      start: { line: startLine, column: startColumn },
      end: { line: endLine, column: endColumn }
    });

    if (Either.isRight(deletedTextResult)) {
      session.deleteRegister.set(deletedTextResult.right);  // Legacy register
      session.registers.del(deletedTextResult.right, false);  // Evil Integration (US-1.9.3)
    }

    // Perform deletion
    const deleteResult = currentBuffer!.delete({
      start: { line: startLine, column: startColumn },
      end: { line: endLine, column: endColumn }
    });

    if (Either.isLeft(deleteResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to delete: ${deleteResult.left}`));
    }

    // Update buffer
    setCurrentBuffer(deleteResult.right);

    // Update cursor position (move to start of deleted text)
    setCursorLine(startLine);
    setCursorColumn(startColumn);

    return Either.right(createNil());
  });

  /**
   * delete-to-line-end - delete to end of line (d$ command in Vim)
   * Usage: (delete-to-line-end)
   */
  api.set("delete-to-line-end", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // No arguments allowed
    if (args.length > 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'delete-to-line-end requires 0 arguments',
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
    const readOnly = refuseIfReadOnly(currentBuffer);
    if (readOnly) return Either.left(readOnly);

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const lines = text.split('\n');
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Clamp to valid range
    const lineIndex = Math.max(0, Math.min(currentLine, lines.length - 1));
    const lineText = lines[lineIndex] || '';
    const endColumn = lineText.length;

    // Get deleted text for register
    const deletedTextResult = currentBuffer!.getText({
      start: { line: currentLine, column: currentColumn },
      end: { line: currentLine, column: endColumn }
    });

    if (Either.isRight(deletedTextResult)) {
      session.deleteRegister.set(deletedTextResult.right);  // Legacy register
      session.registers.del(deletedTextResult.right, false);  // Evil Integration (US-1.9.3)
    }

    // Perform deletion
    const deleteResult = currentBuffer!.delete({
      start: { line: currentLine, column: currentColumn },
      end: { line: currentLine, column: endColumn }
    });

    if (Either.isLeft(deleteResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to delete: ${deleteResult.left}`));
    }

    // Update buffer
    setCurrentBuffer(deleteResult.right);

    // Keep cursor at same position (which is now at end of shortened line)
    setCursorLine(currentLine);
    setCursorColumn(Math.min(currentColumn, lineText.length));

    return Either.right(createNil());
  });

  /**
   * delete-line - delete current line (dd command in Vim)
   * Usage: (delete-line) or (delete-line count)
   */
  api.set("delete-line", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // Allow 0 or 1 arguments
    if (args.length > 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'delete-line requires 0 or 1 argument: optional count',
        'args',
        args,
        '0 or 1 arguments'
      ));
    }

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }
    const readOnly = refuseIfReadOnly(currentBuffer);
    if (readOnly) return Either.left(readOnly);

    // Get count (default to 1)
    let count = 1;
    if (args.length === 1) {
      const countArg = args[0]!
      const typeValidation = validateArgType(countArg, "number", 0, "delete-line");
      if (Either.isLeft(typeValidation)) {
        return Either.left(typeValidation.left);
      }
      count = Math.max(0, countArg.value as number);
    }

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const lines = text.split('\n');
    const currentLine = getCursorLine();

    // Clamp to valid range
    const startLine = Math.max(0, Math.min(currentLine, lines.length - 1));
    let endLine = Math.min(startLine + count, lines.length);

    // Get deleted text for register
    const deletedTextResult = currentBuffer!.getText({
      start: { line: startLine, column: 0 },
      end: { line: endLine, column: 0 }
    });

    if (Either.isRight(deletedTextResult)) {
      session.deleteRegister.set(deletedTextResult.right);  // Legacy register
      session.registers.del(deletedTextResult.right, true);  // Evil Integration - line delete (US-1.9.3)
    }

    // Perform deletion
    const deleteResult = currentBuffer!.delete({
      start: { line: startLine, column: 0 },
      end: { line: endLine, column: 0 }
    });

    if (Either.isLeft(deleteResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to delete: ${deleteResult.left}`));
    }

    // Update buffer
    setCurrentBuffer(deleteResult.right);

    // Move cursor to first non-blank of line after deleted lines
    const newContentResult = deleteResult.right.getContent();
    if (Either.isLeft(newContentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get new buffer content: ${newContentResult.left}`));
    }

    const newLines = newContentResult.right.split('\n');
    const targetLine = Math.min(startLine, newLines.length - 1);

    // Find first non-blank column
    const targetLineText = newLines[targetLine] || '';

    setCursorLine(targetLine);
    setCursorColumn(findFirstNonBlankColumn(targetLineText));

    return Either.right(createNil());
  });

  /**
   * delete-to-sentence-end - delete to end of sentence (d) command in Vim)
   * Usage: (delete-to-sentence-end)
   */
  api.set("delete-to-sentence-end", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // No arguments allowed
    if (args.length > 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'delete-to-sentence-end requires 0 arguments',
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
    const readOnly = refuseIfReadOnly(currentBuffer);
    if (readOnly) return Either.left(readOnly);

    // Get buffer content
    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const text = contentResult.right;
    const currentLine = getCursorLine();
    const currentColumn = getCursorColumn();

    // Find sentence end
    const endPos = findSentenceEnd(text, currentLine, currentColumn);

    // Get deleted text for register
    const deletedTextResult = currentBuffer!.getText({
      start: { line: currentLine, column: currentColumn },
      end: { line: endPos.line, column: endPos.column }
    });

    if (Either.isRight(deletedTextResult)) {
      session.deleteRegister.set(deletedTextResult.right);  // Legacy register
      session.registers.del(deletedTextResult.right, false);  // Evil Integration (US-1.9.3)
    }

    // Perform deletion
    const deleteResult = currentBuffer!.delete({
      start: { line: currentLine, column: currentColumn },
      end: { line: endPos.line, column: endPos.column }
    });

    if (Either.isLeft(deleteResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to delete: ${deleteResult.left}`));
    }

    // Update buffer
    setCurrentBuffer(deleteResult.right);

    // Keep cursor at same position
    setCursorLine(currentLine);
    setCursorColumn(currentColumn);

    return Either.right(createNil());
  });

  /**
   * delete-register-get - get content of delete register
   * Usage: (delete-register-get)
   */
  api.set("delete-register-get", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // No arguments allowed
    if (args.length > 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'delete-register-get requires 0 arguments',
        'args',
        args,
        '0 arguments'
      ));
    }

    return Either.right(createString(session.deleteRegister.get()));
  });

  return api;
}
