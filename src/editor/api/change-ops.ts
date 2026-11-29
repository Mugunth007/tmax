/**
 * @file change-ops.ts
 * @description Change operator operations for T-Lisp editor API (US-1.4.1)
 *
 * Implements Vim-style change operator:
 * - change-word: delete word and enter insert mode (cw)
 * - change-line: clear line and enter insert mode (cc)
 * - change-to-line-end: delete to end of line and enter insert mode (c$)
 * - All functions support count prefix for repeated changes
 * - Deleted text stored in register for pasting
 * - After deletion, editor switches to insert mode
 * - Deleted text also added to kill ring (US-1.9.1)
 */

import type { TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createNil } from "../../tlisp/values.ts";
import type { TextBuffer } from "../../core/contracts/buffer.ts";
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
import { isWordChar, findWordEnd } from "./text-utils.ts";

/**
 * Create change operator API functions
 * @param getCurrentBuffer - Function to get current buffer
 * @param setCurrentBuffer - Function to set current buffer
 * @param getCursorLine - Function to get cursor line
 * @param setCursorLine - Function to set cursor line
 * @param getCursorColumn - Function to get cursor column
 * @param setCursorColumn - Function to set cursor column
 * @param setMode - Function to set editor mode (for switching to insert mode)
 * @param setDeleteRegister - Function to set delete register (for storing deleted text)
 * @returns Map of change operator function names to implementations
 */
export function createChangeOps(
  access: EditorModelAccess,
  setCurrentBuffer: (buffer: TextBuffer) => void,
  setCursorLine: (line: number) => void,
  setCursorColumn: (column: number) => void,
  setMode: (mode: "normal" | "insert" | "visual" | "command" | "mx" | "replace" | "terminal") => void,
  session: EditorSession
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
   * change-word - delete word and enter insert mode (cw command in Vim)
   * Usage: (change-word) or (change-word count)
   */
  api.set("change-word", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // Allow 0 or 1 arguments
    if (args.length > 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'change-word requires 0 or 1 argument: optional count',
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
      const typeValidation = validateArgType(countArg, "number", 0, "change-word");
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

    // Switch to insert mode
    setMode("insert");

    return Either.right(createNil());
  });

  /**
   * change-line - clear line and enter insert mode (cc command in Vim)
   * Usage: (change-line) or (change-line count)
   */
  api.set("change-line", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // Allow 0 or 1 arguments
    if (args.length > 1) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'change-line requires 0 or 1 argument: optional count',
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
      const typeValidation = validateArgType(countArg, "number", 0, "change-line");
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
      session.registers.del(deletedTextResult.right, false);  // Evil Integration (US-1.9.3)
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

    // Move cursor to start of cleared line(s)
    setCursorLine(startLine);
    setCursorColumn(0);

    // Switch to insert mode
    setMode("insert");

    return Either.right(createNil());
  });

  /**
   * change-to-line-end - delete to end of line and enter insert mode (c$ command in Vim)
   * Usage: (change-to-line-end)
   */
  api.set("change-to-line-end", (args: TLispValue[]): Either<AppError, TLispValue> => {
    // No arguments allowed
    if (args.length > 0) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        'change-to-line-end requires 0 arguments',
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

    // Switch to insert mode
    setMode("insert");

    return Either.right(createNil());
  });

  return api;
}
