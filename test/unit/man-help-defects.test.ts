/**
 * @file man-help-defects.test.ts
 * @description HELP2 ORDER, item J — four defects in the help and man
 *   readers, found by the first tab and not fixed then:
 *   - W1: S-TAB in *Help* reports an error at the first reference;
 *   - W2: `s` in *Man* (man-search) opens no prompt;
 *   - W3: Enter in a man page (man-follow) never follows a reference;
 *   - W6: `man` without a topic (M-x man, Enter) reports an error.
 *
 *   Every key is driven THROUGH THE KEY HANDLER, on the host's real `ls`
 *   page (as test/unit/help-quit.test.ts opens it). Each title says whether
 *   the test was red before the fix ("red first") or was written as a guard
 *   for what already worked ("guard").
 *
 * THE CAUSES (found while writing the tests):
 *   - W1: the walks of Tab and S-TAB ended with `(if (nilp refs) …)` — and
 *     an empty list is not nil in this interpreter (null is the test), so
 *     the walk never saw the end of the list and took `car` of nothing.
 *   - W2 and W6: the prompt's accept function was not given (W2), and the
 *     immediate return value of `read-from-minibuffer` was used as the
 *     answer (W6) — a prompt answers through its accept function, later.
 *   - W3: the pattern was written with backslash escapes. The T-Lisp reader
 *     takes every backslash out of a string literal (`"\\("` is held as
 *     `(`), so the pattern had groups where it meant literal parentheses —
 *     and the topic parser of `man` (name(section)) had the same defect.
 *     Both patterns are written without a backslash now.
 */
import { describe, test, expect } from "bun:test";
import { createStartedEditor, executeTlisp, minibufferRowText } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const buffer = (ed: Editor): string => str(ed, "(buffer-current)");
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const lines = (ed: Editor): string[] => str(ed, "(buffer-text)").split("\n");
const lineOfCursor = (ed: Editor): number => Number(str(ed, "(cursor-line)"));
const prompt = (ed: Editor): string => ed.getState().minibufferView?.prompt ?? "";

/** A started editor with the host's ls page open in *Man*. */
async function manEditor(): Promise<Editor> {
  const ed = await createStartedEditor("");
  executeTlisp(ed, '(man "ls")');
  expect(buffer(ed)).toBe("*Man*");
  return ed;
}

/** Type INPUT in the open prompt and press Enter. */
function answer(ed: Editor, input: string): void {
  expect(ed.getState().mode).toBe("mx");
  executeTlisp(ed, `(minibuffer-set-input "${input}")`);
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
}

describe("item J, W2: s in *Man* asks what to search for (man-search)", () => {
  test("red first: s opens a search prompt", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    executeTlisp(ed, '(editor-set-status "")');
    await ed.handleKey("s");
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toBe("Search man: ");
    expect(status(ed)).not.toContain("hashmap-get");
  });

  test("red first: a word of the page moves the cursor to its next line, from the cursor on", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    // The first line, from line 0 on, that holds the word NAME in upper case
    // after the cursor's line: search from line 1 so the cursor has to move.
    executeTlisp(ed, "(cursor-move 1 0)");
    const at = lines(ed).findIndex((line, i) => i >= 1 && line.includes("SYNOPSIS"));
    expect(at).toBeGreaterThan(1);
    await ed.handleKey("s");
    answer(ed, "SYNOPSIS");
    expect(lineOfCursor(ed)).toBe(at);
    expect(status(ed)).not.toContain("Not found");
  });

  test("red first: a word that is not in the page says so and the cursor stays", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    executeTlisp(ed, "(cursor-move 1 0)");
    await ed.handleKey("s");
    answer(ed, "zzqx-not-in-this-page");
    expect(lineOfCursor(ed)).toBe(1);
    expect(status(ed)).toBe("Not found: zzqx-not-in-this-page");
  });

  test("red first: Enter on the empty prompt closes it and moves nothing", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    executeTlisp(ed, "(cursor-move 3 0)");
    await ed.handleKey("s");
    answer(ed, "");
    expect(ed.getState().mode).toBe("normal");
    expect(lineOfCursor(ed)).toBe(3);
    expect(buffer(ed)).toBe("*Man*");
  });
});

describe("item J, W3: Enter in a man page follows a reference (man-follow)", () => {
  /** The first line of the ls page with a name(section) reference whose page is installed. */
  function referenceLine(ed: Editor): { line: number; name: string; section: string } {
    const re = /([a-zA-Z_][a-zA-Z0-9_+-]*)\(([0-9][a-zA-Z0-9+-]*)\)/g;
    const found = lines(ed).map((text, line) => ({ text, line }));
    for (const { text, line } of found) {
      for (const m of text.matchAll(re)) {
        const name = m[1]!;
        const section = m[2]!;
        if (str(ed, `(if (man-format "${name}" "${section}") "installed" "missing")`) === "installed") {
          return { line, name, section };
        }
      }
    }
    throw new Error("the ls page has no reference whose page is installed");
  }

  test("red first: Enter on a line with a name(section) reference opens that page", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    const { line, name } = referenceLine(ed);
    executeTlisp(ed, `(cursor-move ${line} 0)`);
    expect(status(ed)).not.toContain("No man-page reference");
    await ed.handleKey("\r");
    expect(buffer(ed)).toBe("*Man*");
    // The page's title line names it: NAME(SECTION) in upper case.
    expect(lines(ed)[0]!.toUpperCase()).toContain(name.toUpperCase());
    expect(status(ed)).not.toContain("No man-page reference");
  });

  test("red first: anywhere on the line, not only under the reference", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    const { line, name } = referenceLine(ed);
    const width = Array.from(lines(ed)[line]!).length;
    for (const column of [0, Math.max(0, width - 1)]) {
      executeTlisp(ed, '(cursor-move 0 0)');
      executeTlisp(ed, `(cursor-move ${line} ${column})`);
      await ed.handleKey("\r");
      expect(lines(ed)[0]!.toUpperCase(), `column ${column}`).toContain(name.toUpperCase());
      await ed.handleKey("q"); // back to the buffer man was opened from…
      executeTlisp(ed, '(man "ls")');
    }
  }, 60_000);

  test("red first: Enter on a line without a reference says so and stays", { timeout: 30_000 }, async () => {
    const ed = await manEditor();
    const re = /[a-zA-Z_][a-zA-Z0-9_+-]*\([0-9][a-zA-Z0-9+-]*\)/;
    const at = lines(ed).findIndex((line, i) => i > 0 && !re.test(line) && line.trim() !== "");
    expect(at).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${at} 0)`);
    await ed.handleKey("\r");
    expect(buffer(ed)).toBe("*Man*");
    expect(lines(ed)[0]).toContain("LS(1)");
    expect(lineOfCursor(ed)).toBe(at);
    expect(status(ed)).toBe("No man-page reference on this line");
  });

  test("red first: the topic parser splits name(section) — the form Enter hands on (the same backslash defect)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const parse = (topic: string): string => str(ed, `(editor/commands/man/man--parse-topic "${topic}")`);
    expect(parse("printf(3)")).toBe(str(ed, '(list "printf" "3")'));
    expect(parse("3 printf")).toBe(str(ed, '(list "printf" "3")'));
    expect(parse("printf")).toBe(str(ed, '(list "printf" nil)'));
  });
});

describe("item J, W6: man without a topic", () => {
  /** M-x man through the keys: SPC, then ;, then the command's name, then Enter. */
  async function manFromMx(ed: Editor): Promise<void> {
    await ed.handleKey(" ");
    await ed.handleKey(";");
    expect(ed.getState().mode).toBe("mx");
    answer(ed, "man");
  }

  test("red first: M-x man opens the prompt; Enter on its answer runs the search and reports no error", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello\n");
    await manFromMx(ed);
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toBe("Man page: ");
    executeTlisp(ed, '(editor-set-status "")');
    // The answer is a page that exists: ls.
    executeTlisp(ed, '(minibuffer-set-input "ls")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(status(ed)).not.toContain("string-trim");
    expect(buffer(ed)).toBe("*Man*");
    expect(lines(ed)[0]).toContain("LS(1)");
  });

  test("red first: Enter alone on the prompt (the word at point) reports no error", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello\n");
    await manFromMx(ed);
    expect(ed.getState().minibufferView?.input).toBe("hello");
    executeTlisp(ed, '(editor-set-status "")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(status(ed)).not.toContain("string-trim");
    expect(status(ed)).toBe("No manual entry for hello");
    expect(ed.getState().mode).toBe("normal");
  });
});

describe("item J, W1: S-TAB in *Help* goes to the previous reference (help-prev-ref)", () => {
  /** *Help* with an apropos list: its [name] references are on known lines. */
  async function helpEditor(): Promise<{ ed: Editor; first: number; second: number }> {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(apropos-run "save")');
    expect(buffer(ed)).toBe("*Help*");
    executeTlisp(ed, "(cursor-move 0 0)");
    executeTlisp(ed, "(editor-set-status \"\")");
    // Tab walks to the references, line by line.
    await ed.handleKey("Tab");
    const first = lineOfCursor(ed);
    await ed.handleKey("Tab");
    const second = lineOfCursor(ed);
    expect(second).toBeGreaterThan(first);
    return { ed, first, second };
  }

  test("guard: from the second reference, S-TAB goes back to the first", { timeout: 30_000 }, async () => {
    const { ed, first } = await helpEditor();
    await ed.handleKey("\x1b[Z"); // Shift-Tab, as the terminal sends it
    expect(status(ed)).not.toContain("nth second argument");
    expect(lineOfCursor(ed)).toBe(first);
  });

  test("red first: at the first reference, S-TAB says so and stays", { timeout: 30_000 }, async () => {
    const { ed, first } = await helpEditor();
    await ed.handleKey("\x1b[Z"); // Shift-Tab, as the terminal sends it
    executeTlisp(ed, "(cursor-move 0 0)");
    await ed.handleKey("Tab");
    expect(lineOfCursor(ed)).toBe(first);
    await ed.handleKey("\x1b[Z"); // Shift-Tab, as the terminal sends it
    expect(status(ed)).toBe("No previous reference");
    expect(lineOfCursor(ed)).toBe(first);
  });

  test("red first: Tab at the LAST reference says so and stays (the same end-of-list defect)", { timeout: 30_000 }, async () => {
    const { ed, second } = await helpEditor();
    // Walk to the end: the walk must end with a message, not an error.
    let last = second;
    for (let i = 0; i < 60; i++) {
      executeTlisp(ed, '(editor-set-status "")');
      await ed.handleKey("Tab");
      if (lineOfCursor(ed) === last) break;
      last = lineOfCursor(ed);
    }
    expect(status(ed)).toBe("No next reference");
    expect(status(ed)).not.toContain("nth second argument");
    expect(lineOfCursor(ed)).toBe(last);
    // and from there S-TAB walks back, without an error
    await ed.handleKey("\x1b[Z");
    expect(status(ed)).not.toContain("nth second argument");
    expect(lineOfCursor(ed)).toBeLessThan(last);
  });

  test("guard: Tab still walks forward", { timeout: 30_000 }, async () => {
    const { ed, first, second } = await helpEditor();
    expect(second).toBeGreaterThan(first);
    expect(status(ed)).toBe("");
  });
});
