/**
 * @file cursor-ops.ts
 * @description Cursor operations for T-Lisp editor API
 */

import type { TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createNil, createNumber, createString, createBoolean, createList, createSymbol } from "../../tlisp/values.ts";
import type { TextBuffer } from "../../core/contracts/buffer.ts";
import type { EditorModel } from "../functional/model.ts";
import { runModel, readModelField, type EditorModelAccess } from "./state-context.ts";
import { snapToVisibleColumn, wikiDisplayActive, type WikiDisplayGate } from "../../frontend/render/wiki-display.ts";
import { computeHighlightSpans } from "../../syntax/highlight-buffer.ts";
import { makeWikiLinkResolver } from "../../syntax/wiki-link-faces.ts";
import { Either } from "../../utils/task-either.ts";
import { columnAfterChars, columnBeforeChars, joinsCharacterBefore, unitEndAfter, unitStartOf } from "../../core/character-units.ts";
import {
  validateArgsCount,
  validateArgType,
  validateBufferExists
} from "../../utils/validation.ts";
import {
  ValidationError,
  createValidationError,
  createBufferError,
  AppError
} from "../../error/types.ts";

/**
 * T-Lisp function implementation that returns Either for error handling
 */
export type TLispFunctionWithEither = (args: TLispValue[]) => Either<AppError, TLispValue>;

/**
 * Create cursor operations API functions
 * @param getCursorLine - Function to get current cursor line
 * @param setCursorLine - Function to set current cursor line
 * @param getCursorColumn - Function to get current cursor column
 * @param setCursorColumn - Function to set current cursor column
 * @param getCurrentBuffer - Function to get current buffer
 * @param getMode - Function to get current editor mode (optional)
 * @param updateVisualSelection - Function to update visual selection (optional)
 * @param getWikiDisplayGate - Effective mode state for the wiki-display
 *   activation gate (optional; scan-visible-column falls back to raw model
 *   reads). Must mirror the render path's EditorState — per-buffer mode
 *   state merged with globalized minor modes — or the cursor skip and the
 *   display transform would disagree about which buffers transform.
 * @returns Map of cursor function names to implementations
 */
export function createCursorOps(
  access: EditorModelAccess,
  setCursorLine: (line: number) => void,
  setCursorColumn: (column: number) => void,
  getMode?: () => EditorModel["mode"],
  updateVisualSelection?: () => void,
  getWikiDisplayGate?: () => WikiDisplayGate
): Map<string, TLispFunctionImpl> {
  // CHORE-39 Phase 4: cursor/buffer reads flow through the State monad against
  // EditorModel (equivalent to the bridge getters, which proxy
  // model.cursorPosition / model.currentBuffer). Cursor writes stay on the
  // supplied setters so window-tracking/fold side effects are preserved.
  const getCursorLine = (): number => runModel(access, readModelField("cursorPosition")).line;
  const getCursorColumn = (): number => runModel(access, readModelField("cursorPosition")).column;
  const getCurrentBuffer = (): TextBuffer | null =>
    runModel(access, readModelField("currentBuffer")) ?? null;
  const api = new Map<string, TLispFunctionImpl>();

  api.set("cursor-position", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 0, "cursor-position");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    return Either.right(createList([createNumber(getCursorLine()), createNumber(getCursorColumn())]));
  });

  /**
   * scan-number-on-line - SPEC-067 factual scan for vim C-a/C-x.
   * Finds the decimal number at or after COL on LINE. If the cursor sits on a
   * digit, the whole digit run containing it is used; otherwise scans forward.
   * A leading '-' counts as part of the number only when preceded by a
   * non-digit (so "-5" is negative, but "5-3"'s '-' does not invert the 3).
   * This is character-scanning on a line (a TS primitive per the editor C/Lisp
   * split); the +/-count decision and replacement live in T-Lisp.
   * Usage: (scan-number-on-line LINE COL) → (start-col end-col-excl text) | nil
   */
  api.set("scan-number-on-line", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 2, "scan-number-on-line");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const lineArg = args[0]!;
    const lineTypeValidation = validateArgType(lineArg, "number", 0, "scan-number-on-line");
    if (Either.isLeft(lineTypeValidation)) {
      return Either.left(lineTypeValidation.left);
    }
    const colArg = args[1]!;
    const colTypeValidation = validateArgType(colArg, "number", 1, "scan-number-on-line");
    if (Either.isLeft(colTypeValidation)) {
      return Either.left(colTypeValidation.left);
    }

    const line = lineArg.value as number;
    const col = colArg.value as number;
    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    const contentResult = currentBuffer!.getContent();
    if (Either.isLeft(contentResult)) {
      return Either.left(createBufferError('InvalidOperation', `Failed to get buffer content: ${contentResult.left}`));
    }

    const lines = contentResult.right.split('\n');
    if (line < 0 || line >= lines.length) {
      return Either.right(createNil());
    }

    const text = lines[line]!;
    const isDigit = (c: string | undefined): boolean => !!c && c >= '0' && c <= '9';

    // #381: digits that are part of a longer character (the 1 of a keycap
    // 1️⃣, a digit with a combining mark) are not a number: a range never
    // cuts a character, so replacing them would replace the whole character.
    // The scan goes on past such a character.
    let from = Math.max(0, col);
    let digitStart = 0;
    let end = 0;
    for (;;) {
      let i = from;
      if (!isDigit(text[i])) {
        // Not on a digit — scan forward for the first digit.
        while (i < text.length && !isDigit(text[i])) {
          i++;
        }
        if (i >= text.length) {
          return Either.right(createNil()); // no number on the rest of the line
        }
      } else {
        // On a digit — back up to the first digit of this run.
        while (i > 0 && isDigit(text[i - 1])) {
          i--;
        }
      }

      digitStart = i;
      end = digitStart;
      while (end < text.length && isDigit(text[end])) {
        end++;
      }
      const unitEnd = unitEndAfter(text, unitStartOf(text, end - 1));
      if (unitStartOf(text, digitStart) === digitStart && unitEnd === end) break;
      from = unitEnd;
    }

    // A leading '-' belongs to the number only when preceded by a non-digit.
    let start = digitStart;
    if (digitStart > 0 && text[digitStart - 1] === '-') {
      const prev = digitStart - 2 >= 0 ? text[digitStart - 2]! : '';
      if (!isDigit(prev)) {
        start = digitStart - 1;
      }
    }

    return Either.right(createList([
      createNumber(start),
      createNumber(end),
      createString(text.slice(start, end))
    ]));
  });

  /**
   * scan-visible-column - #333 factual display-geometry scan for the h/l
   * zero-width skip (cursor-skip-hidden in motions.tlisp). When the
   * wiki-link display transform is active, raw columns inside a link's
   * hidden zone ([[ ]], an alias's target| prefix, a markdown link's
   * ](target) part) have no display cell of their own. Returns the nearest
   * visible column at-or-before COL (DIR -1) or at-or-after COL (DIR +1);
   * COL unchanged when the transform is inactive, the line has no compacted
   * link, or the column is already visible. Pure scan — never moves the
   * cursor; the T-Lisp caller decides to apply the result.
   * Usage: (scan-visible-column LINE COL DIR) → number
   */
  api.set("scan-visible-column", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 3, "scan-visible-column");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const lineArg = args[0]!;
    const lineTypeValidation = validateArgType(lineArg, "number", 0, "scan-visible-column");
    if (Either.isLeft(lineTypeValidation)) {
      return Either.left(lineTypeValidation.left);
    }
    const colArg = args[1]!;
    const colTypeValidation = validateArgType(colArg, "number", 1, "scan-visible-column");
    if (Either.isLeft(colTypeValidation)) {
      return Either.left(colTypeValidation.left);
    }
    const dirArg = args[2]!;
    const dirTypeValidation = validateArgType(dirArg, "number", 2, "scan-visible-column");
    if (Either.isLeft(dirTypeValidation)) {
      return Either.left(dirTypeValidation.left);
    }

    const line = lineArg.value as number;
    const col = colArg.value as number;
    const dir = (dirArg.value as number) < 0 ? -1 : 1;

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    // Same activation gate as the render path (markdown buffer + minor mode
    // + markdown-language filename); an inactive transform has no hidden
    // columns, so the scan is the identity.
    const gate: WikiDisplayGate = getWikiDisplayGate
      ? getWikiDisplayGate()
      : {
          currentMajorMode: runModel(access, readModelField("currentMajorMode")),
          activeMinorModes: runModel(access, readModelField("activeMinorModes")),
          currentFilename: runModel(access, readModelField("currentFilename")),
        };
    if (!wikiDisplayActive(gate)) {
      return Either.right(createNumber(col));
    }
    const filename = gate.currentFilename;

    const lineResult = currentBuffer!.getLine(line);
    if (Either.isLeft(lineResult)) {
      return Either.right(createNumber(col));
    }

    // Perf (#333 audit): computeHighlightSpans primes tokenizer state from
    // the buffer start — O(cursor line) on EVERY horizontal move otherwise.
    // The spans-free collection is a SUPERSET of the hidden zones (spans
    // only REMOVE code-protected zones), so a column outside the superset
    // provably needs no snap and we never tokenize: plain movement on
    // link-free (or link-outside-the-path) lines is line-local. Only a
    // landing inside a candidate zone pays the accurate pass.
    if (snapToVisibleColumn(lineResult.right, undefined, col, dir) === col) {
      return Either.right(createNumber(col));
    }

    // The candidate-zone pass: recompute the SAME spans the render path
    // uses for this line, so code-span protection applies identically (a
    // `[[link]]` inside backticks is visible raw and must not be skipped).
    const spans = computeHighlightSpans(
      (ln) => {
        const r = currentBuffer!.getLine(ln);
        return r && Either.isRight(r) ? r.right : "";
      },
      line,
      line + 1,
      filename,
      makeWikiLinkResolver(currentBuffer!, filename),
    );

    const snapped = snapToVisibleColumn(lineResult.right, spans[line] ?? undefined, col, dir);
    return Either.right(createNumber(snapped));
  });

  /**
   * column-after-chars / column-before-chars - #381 factual character scans.
   * One character is what the terminal draws as one (#379, #381: a letter,
   * 中, an emoji with its sequence, a base with its marks). COUNT UTF-16
   * code units are not COUNT characters, and T-Lisp has no way to learn
   * where a character ends — `length`, `substring` and `string-char-at`
   * count code units. These two answer the question the commands ask: where
   * is the column COUNT characters after (before) column COL of TEXT — a
   * line of the buffer, a minibuffer's input. The walk stops at the end of
   * the text (at column 0). A column inside a character is that character's
   * start; a column past the end of the text is its end.
   * Usage: (column-after-chars TEXT COL COUNT) → number
   *        (column-before-chars TEXT COL COUNT) → number
   */
  const columnOfChars = (name: string, step: (text: string, column: number, count: number) => number) =>
    (args: TLispValue[]): Either<AppError, TLispValue> => {
      const argsValidation = validateArgsCount(args, 3, name);
      if (Either.isLeft(argsValidation)) {
        return Either.left(argsValidation.left);
      }

      const textArg = args[0]!;
      const textValidation = validateArgType(textArg, "string", 0, name);
      if (Either.isLeft(textValidation)) {
        return Either.left(textValidation.left);
      }
      const numbers: number[] = [];
      for (let i = 1; i < 3; i++) {
        const arg = args[i]!;
        const validation = validateArgType(arg, "number", i, name);
        if (Either.isLeft(validation)) {
          return Either.left(validation.left);
        }
        numbers.push(arg.value as number);
      }

      return Either.right(createNumber(step(textArg.value as string, numbers[0]!, Math.max(0, numbers[1]!))));
    };

  api.set("column-after-chars", columnOfChars("column-after-chars", columnAfterChars));
  api.set("column-before-chars", columnOfChars("column-before-chars", columnBeforeChars));

  /**
   * char-joins-before - #381 factual scan. Does KEY, put at column COL of
   * TEXT, complete the character before it (a combining mark, a joiner, a
   * modifier, the second flag of a pair) instead of starting a new one?
   * T-Lisp cannot know: what makes one character is the runtime's answer.
   * The replace mode asks it, so that the modifier of an emoji never
   * overwrites the next character.
   * Usage: (char-joins-before TEXT COL KEY) → t | nil
   */
  api.set("char-joins-before", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const name = "char-joins-before";
    const argsValidation = validateArgsCount(args, 3, name);
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }
    const strings: string[] = [];
    for (let i = 0; i < 3; i++) {
      const arg = args[i]!;
      const type = i === 1 ? "number" : "string";
      const validation = validateArgType(arg, type, i, name);
      if (Either.isLeft(validation)) {
        return Either.left(validation.left);
      }
      strings.push(arg.value as string);
    }
    return Either.right(createBoolean(joinsCharacterBefore(strings[0]!, Number(strings[1]), strings[2]!)));
  });
  api.set("column-before-chars", columnOfChars("column-before-chars", columnBeforeChars));

  api.set("cursor-move", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 2, "cursor-move");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const lineArg = args[0]!
    const lineTypeValidation = validateArgType(lineArg, "number", 0, "cursor-move");
    if (Either.isLeft(lineTypeValidation)) {
      return Either.left(lineTypeValidation.left);
    }

    const columnArg = args[1]!
    const columnTypeValidation = validateArgType(columnArg, "number", 1, "cursor-move");
    if (Either.isLeft(columnTypeValidation)) {
      return Either.left(columnTypeValidation.left);
    }

    const line = lineArg.value as number;
    const column = columnArg.value as number;

    const currentBuffer = getCurrentBuffer();
    const bufferValidation = validateBufferExists(currentBuffer);
    if (Either.isLeft(bufferValidation)) {
      return Either.left(bufferValidation.left);
    }

    const lineCountResult = currentBuffer!.getLineCount();
    if (Either.isLeft(lineCountResult)) {
      return Either.left(createBufferError('OutOfBounds', `Failed to get line count: ${lineCountResult.left}`));
    }

    const maxLine = lineCountResult.right;
    const targetLine = Math.max(0, Math.min(line, maxLine - 1));

    const lineResult = currentBuffer!.getLine(targetLine);
    if (Either.isLeft(lineResult)) {
      return Either.left(createBufferError('OutOfBounds', `Failed to get line: ${lineResult.left}`));
    }

    const lineLength = lineResult.right.length;
    const targetColumn = Math.max(0, Math.min(column, lineLength));

    setCursorLine(targetLine);
    setCursorColumn(targetColumn);

    // Update visual selection if in visual mode
    if (getMode && updateVisualSelection && getMode() === "visual") {
      try {
        updateVisualSelection();
      } catch (error) {
        // Ignore errors from visual update
      }
    }

    return Either.right(createList([createNumber(getCursorLine()), createNumber(getCursorColumn())]));
  });

  api.set("cursor-line", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 0, "cursor-line");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    return Either.right(createNumber(getCursorLine()));
  });

  api.set("cursor-column", (args: TLispValue[]): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 0, "cursor-column");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    return Either.right(createNumber(getCursorColumn()));
  });

  return api;
}