/**
 * edit-units-typing.test.ts — #381, step 4: typing, in every input mode.
 *
 * Fact A: an emoji was refused by the insert mode — "Unbound key: 😀", the
 * buffer did not change. Five handlers took a key for text only when it was
 * ONE UTF-16 code unit (the `:` line and the replace mode: ASCII only).
 *
 * ONE predicate says what a key of text is (isTextKey,
 * src/editor/handlers/text-key.ts): the key has at least one code point, no
 * code point is a control character (below 32, 127, and the C1 range 128 to
 * 159), and the key is not a key NAME (Enter, Escape, Up, Tab, Backspace…).
 * The five handlers use it: insert, replace, the `:` line, M-x and the
 * terminal.
 *
 * A key arrives ONE CODE POINT at a time (the input layer splits a pasted
 * sequence so). So the family emoji is four keys, the skin tone two: the
 * base, then the modifier. Each is text; the buffer ends with the same code
 * points in the same order.
 *
 * Before the fix (main 4e73b8a8, with these very tests and the predicate's
 * module alone, not yet used): 68 tests, 45 FAIL, 23 pass. Those that
 * passed: the predicate itself (the module under test is the fix), the
 * T-Lisp string literal (it was already right, and stays as its guard),
 * and the guards that the named keys keep their meaning and that é and 中
 * reach the terminal (they did).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Editor } from "../../src/editor/editor.ts";
import { isTextKey } from "../../src/editor/handlers/text-key.ts";
import { handleTerminalMode } from "../../src/editor/handlers/terminal-handler.ts";
import { createEditorFixture, type EditorFixture } from "../helpers/editor-fixture.ts";
import { MockFileSystem } from "../mocks/filesystem.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Either as EitherValue } from "../../src/utils/task-either.ts";

const cp = (code: number): string => String.fromCodePoint(code);

/** What is typed in the tests: whole characters, and the keys they arrive as. */
const TYPED: ReadonlyArray<{ name: string; text: string }> = [
  { name: "😀", text: "😀" },
  { name: "👍🏽", text: "👍🏽" },
  { name: "the family 👨‍👩‍👧", text: "👨‍👩‍👧" },
  { name: "the flag 🇯🇵", text: "🇯🇵" },
  { name: "the keycap 1️⃣", text: "1️⃣" },
  { name: "e with an accent", text: "e" + cp(0x301) },
  { name: "中", text: "中" },
  { name: "《", text: "《" },
  { name: "é", text: "é" },
  { name: "a letter with a ZWJ", text: "a" + cp(0x200d) + "b" },
];

/** The keys a unit arrives as: one per code point. */
const keysOf = (text: string): string[] => Array.from(text);

/** The characters of TEXT as the runtime draws them (the oracle, used directly). */
const unitsOf = (text: string): string[] =>
  Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (part) => part.segment);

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

const type = async (...keys: string[]): Promise<void> => {
  for (const key of keys) await editor.handleKey(key);
};

const line0 = (): string => tl("(buffer-line 0)");
const status = (): string => String(editor.getState().statusMessage ?? "");

describe("#381 — isTextKey: one predicate says what a key of text is", () => {
  test("text: every printable character, whatever its length in UTF-16", () => {
    for (const { text } of TYPED) {
      expect(isTextKey(text, text), text).toBe(true);
      for (const key of keysOf(text)) expect(isTextKey(key, key), `code point of ${text}`).toBe(true);
    }
    expect(isTextKey("a", "a")).toBe(true);
    expect(isTextKey(" ", " ")).toBe(true);
    expect(isTextKey("~", "~")).toBe(true);
    expect(isTextKey(cp(0xa0), cp(0xa0))).toBe(true); // no-break space, right after the C1 range
    expect(isTextKey(cp(0xff), cp(0xff))).toBe(true); // ÿ, the last of Latin-1
    expect(isTextKey(cp(0x2028), cp(0x2028))).toBe(true); // line separator: not a control character
  });

  test("not text: every control character, named by the normalizer or not", () => {
    // Below 32.
    for (let code = 0; code < 32; code++) {
      expect(isTextKey(String.fromCharCode(code), "Enter-or-any-name"), `code ${code}`).toBe(false);
      expect(isTextKey(String.fromCharCode(code), String.fromCharCode(code)), `code ${code}, unnamed`).toBe(false);
    }
    expect(isTextKey("\x7f", "Backspace")).toBe(false); // 127
    expect(isTextKey("\x7f", "\x7f")).toBe(false);
    // The C1 range, 128 to 159.
    for (let code = 128; code <= 159; code++) {
      expect(isTextKey(String.fromCharCode(code), "X"), `C1 ${code}`).toBe(false);
    }
  });

  test("not text: a key NAME, and a key the normalizer named (a control character, an escape sequence)", () => {
    for (const name of ["Enter", "Escape", "Backspace", "Tab", "Space", "Up", "Down", "Left", "Right", "PageUp", "PageDown", "Home", "End", "Delete", "Insert"]) {
      expect(isTextKey(name, name), name).toBe(false);
    }
    expect(isTextKey("C-a", "C-a")).toBe(false);
    expect(isTextKey("M-x", "M-x")).toBe(false);
    // The raw key and the name it was given.
    expect(isTextKey("\r", "Enter")).toBe(false);
    expect(isTextKey("\x1b", "Escape")).toBe(false);
    expect(isTextKey("\x1b[A", "Up")).toBe(false);
    expect(isTextKey("\x1bx", "M-x")).toBe(false);
  });

  test("not text: no code point at all", () => {
    expect(isTextKey("", "")).toBe(false);
  });

  test("the normalizer's names are all refused: no name can be taken for text", () => {
    // The names the editor's own normalizer gives: ask it for every control character.
    const normalize = (editor as unknown as { normalizeKey: (key: string) => string }).normalizeKey.bind(editor);
    for (let code = 0; code < 32; code++) {
      const raw = String.fromCharCode(code);
      expect(isTextKey(raw, normalize(raw)), `code ${code} named ${JSON.stringify(normalize(raw))}`).toBe(false);
    }
    expect(normalize("\r")).toBe("Enter");
    expect(normalize("\x7f")).toBe("Backspace");
    expect(normalize("\x1b[A")).toBe("M-[A");
    expect(isTextKey("\x1b[A", normalize("\x1b[A"))).toBe(false);
    // A printable key keeps its own name.
    for (const { text } of TYPED) expect(normalize(text), text).toBe(text);
  });
});

describe("#381 — the T-Lisp string literal carries every character unchanged", () => {
  const escape = (key: string): string => editor.escapeKeyForTLisp(key);

  test("an emoji, a combining mark and a ZWJ are carried as they are", () => {
    for (const { text } of TYPED) {
      for (const key of [...keysOf(text), text]) expect(escape(key), `escaped ${JSON.stringify(key)}`).toBe(key);
    }
  });

  test("and through the reader: the literal reads back as the same string", () => {
    for (const { text } of TYPED) {
      expect(tl(`(concat "${escape(text)}" "")`), `read ${text}`).toBe(text);
      // a combining mark after a plain letter joins it in the runtime's reading of units
      expect(tl(`(concat "${escape("e" + cp(0x301))}" "")`)).toBe("e" + cp(0x301));
    }
  });

  test("the escapes that were there stay: backslash, quote, newline, tab, return", () => {
    expect(escape("a\\b")).toBe("a\\\\b");
    expect(escape("\"")).toBe("\\\"");
    expect(escape("\n")).toBe("\\n");
    expect(escape("\t")).toBe("\\t");
    expect(escape("\r")).toBe("\\r");
    // The reader itself is not asked about a backslash: it reads a
    // backslash twice (the literal "x\\qy" is xqy — FOUND ON THE WAY, #381).
  });
});

describe("#381 — insert mode", () => {
  for (const unit of TYPED) {
    test(`typing ${unit.name} in an empty buffer`, async () => {
      editor.createBuffer("typing-" + encodeURIComponent(unit.name), "");
      await type("i", ...keysOf(unit.text), "Escape");
      expect(status(), "the status line").not.toMatch(/Unbound key/);
      expect(line0()).toBe(unit.text);
      expect(editor.getState().mode).toBe("normal");
    });

    test(`typing ${unit.name} in the middle of a line, and after it`, async () => {
      editor.createBuffer("typing-mid-" + encodeURIComponent(unit.name), "ab cd");
      // On the b: the unit goes before it.
      editor.getInterpreter().execute("(cursor-move 0 1)");
      await type("i", ...keysOf(unit.text), "Escape");
      expect(line0()).toBe(`a${unit.text}b cd`);
      // `A`: after the end of the line.
      editor.getInterpreter().execute("(cursor-move 0 0)");
      await type("A", ...keysOf(unit.text), "Escape");
      expect(line0()).toBe(`a${unit.text}b cd${unit.text}`);
    });
  }

  test("a pasted sequence arrives one code point at a time and lands whole, in order", async () => {
    const pasted = `x😀y👍🏽z👨‍👩‍👧w🇯🇵é中《v`;
    editor.createBuffer("typing-paste", "");
    await type("i", ...keysOf(pasted), "Escape");
    expect(line0()).toBe(pasted);
    expect(Array.from(line0())).toEqual(keysOf(pasted));
  });

  test("a combining mark typed alone is a character of its own until a base precedes it", async () => {
    // The mark arrives after its base: e, then the accent. Both go in.
    editor.createBuffer("typing-mark", "cb");
    editor.getInterpreter().execute("(cursor-move 0 1)");
    await type("i", "e", cp(0x301), "s", "Escape");
    expect(line0()).toBe(`ce${cp(0x301)}sb`);
    // Backspace then takes the whole character: e and its accent go together.
    editor.getInterpreter().execute("(cursor-move 0 4)");
    await type("i", "Backspace", "Backspace", "Escape");
    expect(line0()).toBe("cb");
  });

  test("the named keys keep their meaning: Enter, Tab and Backspace are not typed", async () => {
    editor.createBuffer("typing-named", "");
    await type("i", "Enter", "Tab", "Backspace", "Backspace", "a", "Escape");
    expect(tl("(buffer-text)")).toBe("a");
  });
});

describe("#381 — replace mode", () => {
  for (const unit of TYPED) {
    test(`R then ${unit.name} replaces the character at the cursor`, async () => {
      editor.createBuffer("replace-" + encodeURIComponent(unit.name), "😀x yz");
      editor.getInterpreter().execute("(cursor-move 0 0)");
      await type("R", ...keysOf(unit.text), "Escape");
      expect(status(), "the status line").not.toMatch(/Unbound key/);
      // Each CHARACTER of the unit replaces one character of the line; the
      // keys that complete a character (a joiner, a mark, a modifier)
      // replace none. The ZWJ letter is two characters: a with its joiner, b.
      const typed = unitsOf(unit.text).length;
      expect(line0()).toBe(`${unit.text}${["x", " ", "y", "z"].slice(typed - 1).join("")}`);
      expect(editor.getState().mode).toBe("normal");
    });
  }

  test("R at the end of the line appends, and é and 中 are accepted too", async () => {
    editor.createBuffer("replace-end", "ab");
    editor.getInterpreter().execute("(cursor-move 0 2)");
    await type("R", "é", "中", "😀", "👍", cp(0x1f3fd), "Escape");
    expect(line0()).toBe("abé中😀👍🏽");
  });
});

describe("#381 — the : command line", () => {
  for (const unit of TYPED) {
    test(`:${unit.name} is taken as text`, async () => {
      await type(":", ...keysOf(unit.text));
      expect(editor.getState().mode).toBe("command");
      expect(editor.getState().commandLine).toBe(unit.text);
      // Backspace takes the whole last character.
      await type("Backspace");
      expect(editor.getState().commandLine).toBe(unitsOf(unit.text).slice(0, -1).join(""));
      await type("Escape");
      expect(editor.getState().mode).toBe("normal");
      expect(editor.getState().commandLine).toBe("");
    });
  }

  test("a file name with é, 中 and emoji can be typed after :e, and the file opens", async () => {
    // The command line says whether a file exists through the real file
    // system, and reads it through the editor's: the file is on the disk of
    // the private temporary folder and in the mock too.
    const folder = mkdtempSync(join(tmpdir(), "edit-units-"));
    const name = "é中😀👍🏽";
    const path = join(folder, name);
    await Bun.write(path, "hello 😀\n");
    (fixture.filesystem as MockFileSystem).files.set(path, "hello 😀\n");
    try {
      await type(":", "e", " ", ...keysOf(path));
      expect(editor.getState().commandLine).toBe(`e ${path}`);
      // Backspace takes the emoji with its skin tone (two keys) as one character.
      await type("Backspace");
      expect(editor.getState().commandLine).toBe(`e ${join(folder, "é中😀")}`);
      await type("👍", cp(0x1f3fd)); // and it can be typed again
      expect(editor.getState().commandLine).toBe(`e ${path}`);
      await type("Enter");
      expect(editor.getState().mode).toBe("normal");
      for (let i = 0; i < 40 && tl("(buffer-text)") === ""; i++) await Bun.sleep(25);
      expect(status()).not.toMatch(/New file|rror/);
      expect(tl("(buffer-text)")).toBe("hello 😀\n");
      expect(editor.getState().currentFilename).toBe(path);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a lone combining mark typed after :e cannot be left behind by Backspace", async () => {
    await type(":", "e", " ", "é" + cp(0x301), "Backspace");
    // The key of the precomposed é is one character; the mark after it joins it.
    expect(editor.getState().commandLine).toBe("e ");
    await type("Escape");
  });
});

describe("#381 — M-x", () => {
  const input = (): string => tl('(hashmap-get (minibuffer-state-get) "input")');

  for (const unit of TYPED) {
    test(`${unit.name} is taken as text by the minibuffer`, async () => {
      await type(" ", ";", ...keysOf(unit.text));
      expect(editor.getState().mode).toBe("mx");
      expect(status(), "the status line").not.toMatch(/Unbound key/);
      expect(input()).toBe(unit.text);
      // Backspace takes the whole last character.
      await type("Backspace");
      expect(input(), "after Backspace").toBe(unitsOf(unit.text).slice(0, -1).join(""));
      await type("Escape");
      expect(editor.getState().mode).toBe("normal");
    });
  }

  test("the letters of a key's name are letters: nothing named is typed", async () => {
    await type(" ", ";", "E", "n", "t", "e", "r");
    expect(editor.getState().mode).toBe("mx");
    expect(input()).toBe("Enter");
    await type("Escape");
    expect(editor.getState().mode).toBe("normal");
  });
});

describe("#381 — the terminal mode", () => {
  /** A stand-in editor for the terminal handler: it answers the active terminal and records what is sent. */
  const terminalEditor = (): { editor: Parameters<typeof handleTerminalMode>[0]; sent: string[] } => {
    const sent: string[] = [];
    const interpreter = {
      execute: (source: string): EitherValue<unknown, unknown> => {
        const send = /^\(shell-send "(.*)" "([\s\S]*)"\)$/.exec(source);
        if (send) {
          // the handler's own escaping: a backslash and a quote are escaped, nothing else
          sent.push(send[2]!.replace(/\\(["\\])/g, "$1"));
          return { _tag: "Right", right: { type: "nil", value: null } } as EitherValue<unknown, unknown>;
        }
        return { _tag: "Right", right: { type: "string", value: "term-1" } } as EitherValue<unknown, unknown>;
      },
    };
    return {
      sent,
      editor: {
        getInterpreter: () => interpreter,
        applyUpdate: () => undefined,
        getModel: () => editor.getState(),
      } as unknown as Parameters<typeof handleTerminalMode>[0],
    };
  };

  test("every character of text goes to the terminal as it is", async () => {
    const { editor: fake, sent } = terminalEditor();
    for (const { text } of TYPED) {
      for (const key of keysOf(text)) {
        await handleTerminalMode(fake, key, key);
        expect(sent.at(-1), `sent ${JSON.stringify(key)}`).toBe(key);
      }
    }
  });

  test("é and 中 go to the terminal too", async () => {
    const { editor: fake, sent } = terminalEditor();
    await handleTerminalMode(fake, "é", "é");
    await handleTerminalMode(fake, "中", "中");
    expect(sent).toEqual(["é", "中"]);
  });

  test("a control character is a key, not text: Enter, Backspace, Tab, C-c", async () => {
    const { editor: fake, sent } = terminalEditor();
    await handleTerminalMode(fake, "\r", "Enter");
    await handleTerminalMode(fake, "\x7f", "Backspace");
    await handleTerminalMode(fake, "\t", "Tab");
    await handleTerminalMode(fake, "\x03", "C-c");
    await handleTerminalMode(fake, "\x1b", "Escape");
    expect(sent).toEqual(["\r", "\x7f", "\t", "\x03", "\x1b"]);
  });
});
