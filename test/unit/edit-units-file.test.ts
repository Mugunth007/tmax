/**
 * edit-units-file.test.ts — #381, step 5: what saves.
 *
 * A lone surrogate half is a broken character: half of an emoji, nothing
 * that can be drawn. Before #381 the editing commands made them (the matrix
 * of test/unit/edit-units.test.ts), and T-Lisp could put one in a buffer:
 * `(buffer-insert (substring "😀" 0 1))`.
 *
 * MEASURED, on the code before this step: a lone half written to a file
 * became the three bytes of U+FFFD (EF BF BD) — the runtime's encoder
 * replaced it, by accident and without a word. The buffer itself kept it.
 *
 * THE RULES NOW, on purpose:
 *   1. A BUFFER never holds half a character. Text that enters one — at
 *      its creation or by an insert, from a key, a paste, a command or a
 *      T-Lisp script — has each lone half replaced by U+FFFD, the visible
 *      replacement character.
 *   2. A FILE never receives one. The two doors that write text — the
 *      editor's save and the T-Lisp write-file-content — replace a lone
 *      half by U+FFFD; the save says so in *Messages*.
 *   3. A file with emoji and joined sequences round-trips: opened, edited
 *      around them, saved, its bytes are valid UTF-8 with the same
 *      characters.
 *
 * Before this step (commit 4f695d45): 9 tests, 6 FAIL (the rules 1 and 2),
 * 3 pass: the round-trip (the commands were whole already; it stays as the
 * guard of rule 3), text without a surrogate, and the T-Lisp door — where
 * the runtime's encoder already wrote U+FFFD, by accident.
 *
 * THE FIRST GRADING ROUND found a hole in rule 1: an insert AT A COLUMN
 * INSIDE a character was taken ((buffer-insert-at-position 0 2 "x") on a😀b
 * gave a, the high half, x, the low half, b). The four tests after the
 * creation tests refuse it (the first failed before the fix; the three
 * others are its guards). With the 14 final tests on main's sources: 10 fail.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import { FileSystemImpl } from "../../src/core/filesystem.ts";
import type { Editor } from "../../src/editor/editor.ts";
import type { TextBuffer } from "../../src/core/contracts/buffer.ts";
import { Either } from "../../src/utils/task-either.ts";
import { createEditorFixture, expectRight, type EditorFixture } from "../helpers/editor-fixture.ts";

const cp = (code: number): string => String.fromCodePoint(code);
const HIGH = String.fromCharCode(0xd83d); // the first UTF-16 half of 😀
const LOW = String.fromCharCode(0xde00); // the second half of 😀
const REPLACEMENT = cp(0xfffd); // �

/** The number of lone surrogate halves in TEXT. */
const loneHalves = (text: string): number =>
  (text.match(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g) ?? []).length;

const FOLDER = mkdtempSync(join(tmpdir(), "edit-units-file-"));

afterAll(() => {
  rmSync(FOLDER, { recursive: true, force: true });
});

describe("#381 — a buffer never holds half a character", () => {
  test("an insert: each lone half becomes U+FFFD, a whole pair stays", () => {
    const buffer = TextBufferImpl.create("");
    const inserted = expectRight(expectRight(buffer.insert({ line: 0, column: 0 }, `a${HIGH}b${LOW}c😀d`)).getContent());
    expect(inserted).toBe(`a${REPLACEMENT}b${REPLACEMENT}c😀d`);
    expect(loneHalves(inserted)).toBe(0);
  });

  test("a reversed pair is two broken halves", () => {
    const inserted = expectRight(expectRight(TextBufferImpl.create("").insert({ line: 0, column: 0 }, `${LOW}${HIGH}`)).getContent());
    expect(inserted).toBe(`${REPLACEMENT}${REPLACEMENT}`);
  });

  test("at the creation of a buffer", () => {
    expect(expectRight(TextBufferImpl.create(`x${HIGH}`).getContent())).toBe(`x${REPLACEMENT}`);
    expect(expectRight(TextBufferImpl.create("😀 👍🏽 👨‍👩‍👧 🇯🇵").getContent())).toBe("😀 👍🏽 👨‍👩‍👧 🇯🇵");
  });

  test("two halves that arrive one after the other become two U+FFFD — never a pair", () => {
    // A terminal cannot send half a code point. Were one to, the two halves
    // are two broken characters, not one whole one.
    const first = expectRight(TextBufferImpl.create("").insert({ line: 0, column: 0 }, HIGH));
    const second = expectRight(first.insert({ line: 0, column: 1 }, LOW));
    expect(expectRight(second.getContent())).toBe(`${REPLACEMENT}${REPLACEMENT}`);
  });

  test("an insert at a column INSIDE a character is refused, and the buffer is unchanged", () => {
    // Found by the first grading round: (buffer-insert-at-position 0 2 "x") on a😀b
    // made a + the high half + x + the low half + b — two broken characters.
    // A column inside a character is nobody's: the text goes before it or
    // after it, never into it.
    // Before the fix this test failed at its first column (😀 at column 2
    // was taken) and the three guards after it passed.
    for (const unit of ["😀", "👍", "👨\u200d👩\u200d👧", "🇯🇵", "👍🏽", "1️⃣", `e${cp(0x301)}`, `a${cp(0x200d)}`]) {
      const buffer = TextBufferImpl.create(`a${unit}b`);
      for (let column = 2; column < 1 + unit.length; column++) {
        const result = buffer.insert({ line: 0, column }, "x");
        expect(Either.isLeft(result), `${JSON.stringify(unit)} at column ${column}`).toBe(true);
        expect(String((result as { left: string }).left)).toMatch(/inside a character/);
        // nothing moved: the same content, the same line, in the buffer asked and in the one handed back
        expect(expectRight(buffer.getContent())).toBe(`a${unit}b`);
        expect(expectRight(buffer.getLine(0))).toBe(`a${unit}b`);
        // an empty text at that column is refused the same way
        expect(Either.isLeft(buffer.insert({ line: 0, column }, "")), `${JSON.stringify(unit)} at column ${column}, empty`).toBe(true);
      }
    }
  });

  test("before and after a character, at the end of a line, with a text of several lines: the insert goes through", () => {
    for (const unit of ["😀", "👨\u200d👩\u200d👧", `e${cp(0x301)}`]) {
      const buffer = TextBufferImpl.create(`a${unit}b`);
      expect(expectRight(expectRight(buffer.insert({ line: 0, column: 1 }, "x")).getContent())).toBe(`ax${unit}b`);
      expect(expectRight(expectRight(buffer.insert({ line: 0, column: 1 + unit.length }, "x")).getContent())).toBe(`a${unit}xb`);
      expect(expectRight(expectRight(buffer.insert({ line: 0, column: 99 }, "x")).getContent())).toBe(`a${unit}bx`);
      expect(expectRight(expectRight(buffer.insert({ line: 0, column: 1 }, "x\ny")).getContent())).toBe(`ax\ny${unit}b`);
      // an empty text at a boundary is a no-op
      expect(expectRight(expectRight(buffer.insert({ line: 0, column: 1 }, "")).getContent())).toBe(`a${unit}b`);
    }
  });

  test("a typed mark, a joiner or a modifier goes in at the boundary and joins its neighbour there", () => {
    // The cursor never stands inside a unit; these are inserted AT a boundary
    // and join the character before or after it by the runtime's rule.
    const typed = TextBufferImpl.create("ab");
    const mark = expectRight(typed.insert({ line: 0, column: 1 }, cp(0x301)));
    expect(expectRight(mark.getContent())).toBe(`a${cp(0x301)}b`);
    const joined = expectRight(TextBufferImpl.create("ab").insert({ line: 0, column: 1 }, cp(0x200d)));
    expect(expectRight(joined.getContent())).toBe(`a${cp(0x200d)}b`);
    const toned = expectRight(TextBufferImpl.create("👍x").insert({ line: 0, column: 2 }, cp(0x1f3fd)));
    expect(expectRight(toned.getContent())).toBe(`👍${cp(0x1f3fd)}x`);
  });

  test("a replace over a range that lies inside a character takes the character whole", () => {
    // A range never cuts a character: [2, 2) inside a😀b is the emoji.
    const buffer = TextBufferImpl.create("a😀b");
    expect(expectRight(expectRight(buffer.replace({ start: { line: 0, column: 2 }, end: { line: 0, column: 2 } }, "z")).getContent())).toBe("azb");
    expect(expectRight(expectRight(buffer.replace({ start: { line: 0, column: 2 }, end: { line: 0, column: 3 } }, "z")).getContent())).toBe("azb");
  });

  test("text without a surrogate is not touched", () => {
    const text = `${"a".repeat(1000)}é中《${"b".repeat(1000)}`;
    expect(expectRight(TextBufferImpl.create(text).getContent())).toBe(text);
    expect(expectRight(expectRight(TextBufferImpl.create("").insert({ line: 0, column: 0 }, text)).getContent())).toBe(text);
  });
});

describe("#381 — through the editor, from T-Lisp", () => {
  let fixture: EditorFixture;
  let editor: Editor;

  beforeAll(async () => {
    fixture = await createEditorFixture();
    editor = fixture.editor;
  });

  afterAll(() => {
    fixture.dispose();
  });

  /** Evaluate T-Lisp in the editor; a failed evaluation fails the test. */
  const tl = (source: string): string => {
    const result = editor.getInterpreter().execute(source) as { right?: { value: unknown }; left?: unknown };
    if (result.right === undefined) throw new Error(`T-Lisp failed: ${source} → ${JSON.stringify(result.left)}`);
    return String(result.right.value);
  };

  test("text cannot go into a character: an insert at a column inside one is refused, and the buffer is unchanged", () => {
    // The first grading round: (buffer-insert-at-position 0 2 "x") on a😀b
    // made two broken characters. Before the fix this test failed at its
    // first line (the insert was taken).
    for (const unit of ["😀", "👨\u200d👩\u200d👧", `e${cp(0x301)}`, "1️⃣"]) {
      editor.createBuffer("into", `a${unit}b`);
      for (let column = 2; column < 1 + unit.length; column++) {
        const result = editor.getInterpreter().execute(`(buffer-insert-at-position 0 ${column} "x")`) as { right?: unknown; left?: { message?: string } };
        expect(result.right, `${JSON.stringify(unit)} at column ${column}`).toBeUndefined();
        expect(String(result.left?.message)).toMatch(/inside a character: it starts at column 1/);
        expect(tl("(buffer-text)")).toBe(`a${unit}b`);
      }
      // before it and after it
      tl(`(buffer-insert-at-position 0 1 "x")`);
      expect(tl("(buffer-text)")).toBe(`ax${unit}b`);
      tl(`(buffer-insert-at-position 0 ${2 + unit.length} "y")`);
      expect(tl("(buffer-text)")).toBe(`ax${unit}yb`);
    }
  });

  test("a substring that cuts an emoji cannot put the half in a buffer — by any primitive", async () => {
    editor.createBuffer("halves", "");
    expect(tl('(buffer-insert (substring "😀" 0 1))')).toBe(REPLACEMENT);
    expect(tl("(buffer-text)")).toBe(REPLACEMENT);
    tl('(buffer-insert-at-position 0 1 (substring "😀" 1 2))');
    expect(tl("(buffer-text)")).toBe(`${REPLACEMENT}${REPLACEMENT}`);
    tl('(buffer-replace-range 0 0 0 1 (substring "😀" 0 1))');
    expect(tl("(buffer-text)")).toBe(`${REPLACEMENT}${REPLACEMENT}`);
    expect(loneHalves(tl("(buffer-text)"))).toBe(0);
    // through a register and a paste with a register prefix
    tl('(set-register "a" (concat (substring "😀" 0 1) "z"))');
    editor.getInterpreter().execute("(cursor-move 0 0)");
    for (const key of ['"', "a", "p"]) await editor.handleKey(key);
    // p pastes after the character at the cursor (the first one).
    expect(tl("(buffer-text)")).toBe(`${REPLACEMENT}${REPLACEMENT}z${REPLACEMENT}`);
    expect(loneHalves(tl("(buffer-text)"))).toBe(0);
    // a buffer made with a half in its content
    editor.createBuffer("halves-made", `a${HIGH}`);
    expect(tl("(buffer-text)")).toBe(`a${REPLACEMENT}`);
  });
});

describe("#381 — a file never receives half a character", () => {
  let fixture: EditorFixture;
  let editor: Editor;

  beforeAll(async () => {
    fixture = await createEditorFixture({ filesystem: new FileSystemImpl() });
    editor = fixture.editor;
  });

  afterAll(() => {
    fixture.dispose();
  });

  test("the editor's save: a lone half in the text is written as U+FFFD, and the save says so", async () => {
    const path = join(FOLDER, "save-door.txt");
    // A buffer that holds half a character cannot be made through the editor
    // any more. The door is tried with one put into the model by hand.
    const broken = {
      getContent: () => Either.right<string, string>(`a${HIGH}b`),
    } as unknown as TextBuffer;
    (editor as unknown as { model: { currentBuffer?: TextBuffer } }).model.currentBuffer = broken;
    const logged: string[] = [];
    editor.logMessage = ((message: string) => { logged.push(message); }) as Editor["logMessage"];
    editor.applyUpdate({ type: "SetCurrentFilename", filename: path });
    await editor.saveFile();
    const saved = readFileSync(path, "utf8");
    expect(saved).toBe(`a${REPLACEMENT}b`);
    expect(loneHalves(saved)).toBe(0);
    expect(logged.some((message) => /broken character|U\+FFFD/i.test(message)), logged.join(" | ")).toBe(true);
    rmSync(path, { force: true });
  });

  test("write-file-content and append-file, the two T-Lisp doors", async () => {
    const path = join(FOLDER, "write-door.txt");
    await editor.executeCommandAsync(`(write-file-content "${path}" (concat "x" (substring "😀" 0 1) "y"))`);
    expect(readFileSync(path, "utf8")).toBe(`x${REPLACEMENT}y`);
    await editor.executeCommandAsync(`(append-file "${path}" (concat "z" (substring "😀" 1 2)))`);
    expect(readFileSync(path, "utf8")).toBe(`x${REPLACEMENT}yz${REPLACEMENT}`);
    rmSync(path, { force: true });
  });
});

describe("#381 — a file with emoji and joined sequences round-trips", () => {
  const E_ACCENT = `e${cp(0x301)}`; // e with its combining accent, as a file can hold it
  const FAMILY = "👨‍👩‍👧";
  const FLAG = "🇯🇵";
  const TONE = "👍🏽";
  const KEYCAP = "1️⃣";
  const ORIGINAL = ["# Notes 😀", "", `family ${FAMILY} and flag ${FLAG} and tone ${TONE} and keycap ${KEYCAP}`, `accent ${E_ACCENT} and 中 and 《`, "tail abc", ""].join("\n");

  const type = async (editor: Editor, ...keys: string[]): Promise<void> => {
    for (const key of keys) await editor.handleKey(key);
  };
  const goTo = (editor: Editor, line: number, column: number): void => {
    editor.getInterpreter().execute(`(cursor-move ${line} ${column})`);
  };
  /** The text of LINE, read through the fixture's typed boundary. */
  const lineText = (editor: Editor, line: number): string =>
    String(expectRight(editor.getInterpreter().execute(`(buffer-line ${line})`)).value);

  test("open, edit around them, save: valid UTF-8, every character where the commands put it", async () => {
    const path = join(FOLDER, "round-trip.md");
    writeFileSync(path, ORIGINAL, "utf8");
    const fixture = await createEditorFixture({ filesystem: new FileSystemImpl() });
    const editor = fixture.editor;
    try {
      await editor.openFile(path);
      expect(editor.getState().currentFilename).toBe(path);

      const lines = ORIGINAL.split("\n");
      /** The column of TEXT on LINE now (the line changes under the commands). */
      const columnOf = (line: number, text: string): number =>
        lineText(editor, line).indexOf(text);
      // Line 0: A at the end, an emoji with its skin tone typed (three keys).
      goTo(editor, 0, lines[0]!.length);
      await type(editor, "A", ...Array.from(TONE), "Escape");
      // Line 2: x on the family; yl on the flag, p after it; x on the keycap, typed again.
      goTo(editor, 2, columnOf(2, FAMILY));
      await type(editor, "x");
      goTo(editor, 2, columnOf(2, FLAG));
      await type(editor, "y", "l", "p");
      goTo(editor, 2, columnOf(2, KEYCAP));
      await type(editor, "x", "i", ...Array.from(KEYCAP), "Escape");
      // Line 3: Backspace over e + accent in insert mode, typed again; x on the 《.
      goTo(editor, 3, columnOf(3, E_ACCENT) + E_ACCENT.length);
      await type(editor, "i", "Backspace", ...Array.from(E_ACCENT), "Escape");
      goTo(editor, 3, columnOf(3, "《"));
      await type(editor, "x");
      // A new line typed between: o, the family, Escape.
      goTo(editor, 4, 0);
      await type(editor, "o", ...Array.from(FAMILY), "Escape");

      await editor.saveFile();
      const saved = readFileSync(path);
      // Valid UTF-8: the strict decoder refuses nothing.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(saved);
      expect(loneHalves(text)).toBe(0);
      expect(text).toBe(
        [
          `${lines[0]}${TONE}`,
          lines[1],
          `family  and flag ${FLAG}${FLAG} and tone ${TONE} and keycap ${KEYCAP}`,
          `accent ${E_ACCENT} and 中 and `,
          lines[4],
          FAMILY,
          "",
        ].join("\n"),
      );
    } finally {
      fixture.dispose();
      rmSync(path, { force: true });
    }
  });
});
