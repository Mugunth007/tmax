/**
 * @file read-only-operators.test.ts
 * @description #341 — the operators of normal and visual mode respect
 *   `buffer-set-read-only`.
 *
 *   The read-only flag used to be asked by five primitives only
 *   (`buffer-insert`, `buffer-delete-range`, ...). Every operator that goes
 *   through another primitive changed a flagged buffer anyway: `D`, `J`,
 *   `cw`, `p`, and with them `dw`, `~`, `S`, `r`, `>>`, `gUU`, the visual
 *   `d`/`c`/`x`/`r` and more. Now every primitive that changes the text of
 *   the CURRENT buffer asks first (`src/editor/api/buffer-readonly.ts`).
 *
 *   Every key goes through the key handler of a started editor. Each row
 *   runs twice: on a read-only buffer (the text must not change, and the
 *   status must say why) and on a writable one (the same keys must change
 *   the text — otherwise the row would prove nothing).
 */

import { describe, test, expect } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const TEXT = "hello\nworld\nthird line here\n";

/** A T-Lisp string form of the editor, as a string (JSON for anything else). */
const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

/** The T-Lisp form that reads the unnamed register (its name is the quote character). */
const UNNAMED_REGISTER = '(get-register "' + "\\" + '"' + '")';

/** `buffer-text` of the editor, as a string. */
const text = (ed: Editor): string => {
  const r = executeTlisp(ed, "(buffer-text)");
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

/** One row: keys pressed in normal mode at 0:1 of a fresh buffer with `text` (TEXT when not given). */
type Row = { name: string; keys: string[]; yankFirst?: boolean; text?: string };

const UPPER = "HELLO\nworld\nthird line here\n";
const INDENTED = "  hello\nworld\nthird line here\n";

const ROWS: Row[] = [
  // The four of the issue.
  { name: "D (delete to end of line)", keys: ["D"] },
  { name: "J (join lines)", keys: ["J"] },
  { name: "cw (change word)", keys: ["c", "w"] },
  { name: "p (paste after a yank)", keys: ["p"], yankFirst: true },
  // Measured on *Info*, *Help* and *Dired* (the comment of 2026-11-28).
  { name: "dw", keys: ["d", "w"] },
  { name: "~ (toggle case)", keys: ["~"] },
  { name: "S (substitute line)", keys: ["S"] },
  { name: "cc (change line)", keys: ["c", "c"] },
  { name: ">> (indent line)", keys: [">", ">"] },
  { name: "<< (outdent line)", keys: ["<", "<"], text: INDENTED },
  { name: "r + a character", keys: ["r", "x"] },
  { name: "v e d (visual delete)", keys: ["v", "e", "d"] },
  { name: "V d (line-wise visual delete)", keys: ["V", "d"] },
  // Found with the same measurement on a plain buffer.
  { name: "C (change to end of line)", keys: ["C"] },
  { name: "s (substitute character)", keys: ["s"] },
  { name: "gUU (uppercase line)", keys: ["g", "U", "U"] },
  { name: "g~~ (toggle case of line)", keys: ["g", "~", "~"] },
  { name: "guu (lowercase line)", keys: ["g", "u", "u"], text: UPPER },
  { name: "d$ (delete to end of line)", keys: ["d", "$"] },
  { name: "c$ (change to end of line)", keys: ["c", "$"] },
  { name: "dG (delete to the end)", keys: ["d", "G"] },
  { name: "cG (change to the end)", keys: ["c", "G"] },
  { name: "R then a character (replace mode)", keys: ["R", "X"] },
  { name: "x", keys: ["x"] },
  { name: "dd", keys: ["d", "d"] },
  { name: "daw", keys: ["d", "a", "w"] },
  { name: "ciw", keys: ["c", "i", "w"] },
  { name: "v e c (visual change)", keys: ["v", "e", "c"] },
  { name: "v e x (visual x)", keys: ["v", "e", "x"] },
  { name: "v e ~ (visual toggle case)", keys: ["v", "e", "~"] },
  { name: "v e > (visual indent)", keys: ["v", "e", ">"] },
  { name: "v e r x (visual replace)", keys: ["v", "e", "r", "x"] },
  { name: "v e u (visual lowercase)", keys: ["v", "e", "u"], text: UPPER },
  { name: "v e U (visual uppercase)", keys: ["v", "e", "U"] },
  { name: "Ctrl-v j r x (block replace)", keys: ["Ctrl-v", "j", "r", "x"] },
  { name: "yyp (paste a yanked line)", keys: ["y", "y", "p"] },
  { name: "P (paste before a yank)", keys: ["P"], yankFirst: true },
  // The text objects have primitives of their own.
  { name: "diw (delete inner word)", keys: ["d", "i", "w"] },
];

/** A started editor on TEXT, cursor at 0:1, read-only when `readOnly`; `yankFirst` yanks the line first (in a writable buffer). */
async function editorFor(row: Row, readOnly: boolean): Promise<Editor> {
  const ed = await createStartedEditor(row.text ?? TEXT);
  executeTlisp(ed, "(cursor-move 0 1)");
  if (row.yankFirst) {
    for (const key of ["y", "y"]) await ed.handleKey(key);
    // The yank itself changed nothing.
    expect(text(ed)).toBe(row.text ?? TEXT);
  }
  if (readOnly) {
    executeTlisp(ed, "(buffer-set-read-only t)");
  }
  return ed;
}

describe("#341 — every operator refuses a read-only buffer, and works on a writable one", () => {
  for (const row of ROWS) {
    test(`read-only: ${row.name} changes nothing and says why`, { timeout: 30_000 }, async () => {
      const ed = await editorFor(row, true);
      for (const key of row.keys) await ed.handleKey(key);
      expect(text(ed)).toBe(row.text ?? TEXT);
      expect(String(ed.getState().statusMessage ?? "")).toContain("read-only");
    });

    test(`writable: ${row.name} changes the text`, { timeout: 30_000 }, async () => {
      const ed = await editorFor(row, false);
      for (const key of row.keys) await ed.handleKey(key);
      expect(text(ed)).not.toBe(row.text ?? TEXT);
    });
  }
});

describe("#341 — the primitives themselves (what T-Lisp calls)", () => {
  /** Call a T-Lisp form on a read-only buffer at 0:1 of TEXT and report text and error. */
  async function onReadOnly(form: string): Promise<{ text: string; error: string }> {
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, "(cursor-move 0 1)");
    executeTlisp(ed, "(buffer-set-read-only t)");
    // The interpreter's own answer: `executeTlisp` throws on an error, and the error is what is measured here.
    const r = ed.getInterpreter().execute(form) as { _tag: string; left?: unknown };
    const error = r?._tag === "Left" ? String((r.left as { message?: string } | undefined)?.message ?? JSON.stringify(r.left)) : "";
    return { text: text(ed), error };
  }

  test("a primitive that changes the current buffer answers 'Buffer is read-only' and changes nothing", async () => {
    const forms = [
      "(delete-to-line-end)",
      "(delete-word)",
      "(change-word)",
      "(change-to-line-end)",
      '(buffer-replace-range 0 1 0 3 "XX")',
      "(indent-apply-line 0)",
      "(transpose-chars)",
      "(delete-inner-word)",
      "(delete-around-word)",
      "(change-inner-paren)",
      "(change-around-double-quote)",
    ];
    for (const form of forms) {
      const { text: after, error } = await onReadOnly(form);
      expect(after, form).toBe(TEXT);
      expect(error, form).toContain("read-only");
    }
  });

  test("a paste from a named register is refused and leaves the registers, and the next plain paste, as they were", async () => {
    for (const plain of ["p", "P"] as const) {
      const refused = ['"', "a", plain] as string[];
      const label = refused.join("");
      // Two editors: one gets the refused paste first, the other only the plain paste.
      const ed = await createStartedEditor(TEXT);
      const control = await createStartedEditor(TEXT);
      for (const editor of [ed, control]) {
        // The unnamed register gets the first line (a yank); the named one holds something else,
        // so a swap left behind by a refused paste could be seen.
        for (const key of ["y", "y"]) await editor.handleKey(key);
        executeTlisp(editor, '(set-register "a" "named")');
      }
      const unnamed = str(ed, UNNAMED_REGISTER);
      // Linewise: the yank keeps the end of the line.
      expect(unnamed, label).toBe("hello\n");

      executeTlisp(ed, "(buffer-set-read-only t)");
      for (const key of refused) await ed.handleKey(key);
      expect(text(ed), label).toBe(TEXT);
      expect(String(ed.getState().statusMessage ?? ""), label).toContain("read-only");
      expect(str(ed, UNNAMED_REGISTER), label).toBe(unnamed);
      expect(str(ed, '(get-register "a")'), label).toBe("named");

      // The prefix belonged to the refused command: the next plain paste reads the unnamed register.
      executeTlisp(ed, "(buffer-set-read-only nil)");
      await ed.handleKey(plain);
      await control.handleKey(plain);
      expect(text(ed), label).toBe(text(control));
      expect(text(ed), label).not.toContain("named");
    }
  });

  test("yank-pop is refused before the kill ring turns", async () => {
    const ed = await createStartedEditor("first\nsecond\nthird\n");
    // Two yanks, then a paste: yank-pop is armed.
    for (const key of ["y", "y", "j", "y", "y", "p"]) await ed.handleKey(key);
    const pasted = text(ed);
    const top = str(ed, UNNAMED_REGISTER);
    executeTlisp(ed, "(buffer-set-read-only t)");
    const r = ed.getInterpreter().execute("(yank-pop)") as { _tag: string; left?: { message?: string } };
    expect(r._tag).toBe("Left");
    expect(String(r.left?.message)).toContain("read-only");
    expect(text(ed)).toBe(pasted);
    expect(str(ed, UNNAMED_REGISTER)).toBe(top);
  });

  test("the dired writer primitives refuse any read-only buffer, and the dired commands still mark, unmark and refresh their listing", async () => {
    // 1. A buffer that is not a listing: nothing of dired writes it.
    const plain = await createStartedEditor(TEXT);
    executeTlisp(plain, "(buffer-set-read-only t)");
    for (const form of ['(dired-insert-lines (list "changed"))', '(dired-toggle-mark "D")', '(dired-mark-rows (list "x"))', '(dired-insert-listing "/no/such/dir" (list))']) {
      const r = plain.getInterpreter().execute(form) as { _tag: string; left?: { message?: string } };
      expect(r._tag, form).toBe("Left");
      expect(String(r.left?.message), form).toContain("read-only");
      expect(text(plain), form).toBe(TEXT);
    }

    // 2. The listing: read-only, and its own commands write it.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "tmax-341-dired-")));
    writeFileSync(join(dir, "a.txt"), "a");
    writeFileSync(join(dir, "b.txt"), "b");
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/dired)");
    executeTlisp(ed, `(dired "${dir}")`);
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(str(ed, "(buffer-read-only-p)")).toBe("true");
    const line = (n: number): string => str(ed, `(buffer-line ${n})`);
    // An entry row, and one more below it.
    const row = Number(str(ed, "(+ 0 1)"));
    expect(line(row)).not.toMatch(/^D /);
    expect(line(row + 1)).not.toMatch(/^D /);

    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("d");
    expect(line(row)).toMatch(/^D /);
    expect(str(ed, "(buffer-read-only-p)")).toBe("true");
    // `d` moves down one entry: back up before `u`.
    await ed.handleKey("k");
    await ed.handleKey("u");
    expect(line(row)).not.toMatch(/^D /);
    expect(str(ed, "(buffer-read-only-p)")).toBe("true");
    // A mark, then the refresh (g): the listing is written again and the mark stays.
    // (`u` moved down too: back up first.)
    await ed.handleKey("k");
    await ed.handleKey("d");
    expect(line(row)).toMatch(/^D /);
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("g");
    expect(line(row)).toMatch(/^D /);
    expect(str(ed, "(buffer-read-only-p)")).toBe("true");

    // 3. The dired-refresh primitive too, once a directory is set (it writes the current buffer).
    const other = await createStartedEditor(TEXT);
    executeTlisp(other, `(dired-insert-listing "${dir}" (list))`);
    const listed = text(other);
    expect(listed).not.toBe(TEXT);
    executeTlisp(other, "(buffer-set-read-only t)");
    const refused = other.getInterpreter().execute("(dired-refresh)") as { _tag: string; left?: { message?: string } };
    expect(refused._tag).toBe("Left");
    expect(String(refused.left?.message)).toContain("read-only");
    expect(text(other)).toBe(listed);
  }, 60_000);

  test("the flag is per editor and per buffer: another editor, and another buffer, stay writable", async () => {
    const a = await createStartedEditor(TEXT);
    const b = await createStartedEditor(TEXT);
    executeTlisp(a, '(buffer-create "*Other*")');
    const first = executeTlisp(a, "(buffer-current)");
    const firstName = first?.type === "string" ? String(first.value) : "";
    executeTlisp(a, "(buffer-set-read-only t)");
    expect(executeTlisp(a, "(buffer-read-only-p)")).toEqual({ type: "boolean", value: true });

    // Another buffer of the same editor is writable.
    executeTlisp(a, '(buffer-switch "*Other*")');
    expect(executeTlisp(a, "(buffer-read-only-p)")).toEqual({ type: "boolean", value: false });
    // Another editor is not affected by the first one's flag: its buffer can be changed.
    expect(executeTlisp(b, "(buffer-read-only-p)")).toEqual({ type: "boolean", value: false });
    executeTlisp(b, "(delete-to-line-end)");
    expect(text(b)).not.toBe(TEXT);
    // And the first editor's flagged buffer is still refused.
    executeTlisp(a, `(buffer-switch "${firstName}")`);
    const refused = a.getInterpreter().execute("(delete-to-line-end)") as { _tag: string; left?: { message?: string } };
    expect(refused._tag).toBe("Left");
    expect(String(refused.left?.message)).toContain("read-only");
  });

  test("the flag still lifts for the code that renders a generated buffer: set to nil, write, set back", async () => {
    const ed = await createStartedEditor(TEXT);
    const first = executeTlisp(ed, "(buffer-current)");
    const firstName = first?.type === "string" ? String(first.value) : "";
    executeTlisp(ed, '(buffer-create "*Generated*")');
    executeTlisp(ed, '(buffer-switch "*Generated*")');
    executeTlisp(ed, "(buffer-set-read-only t)");
    // What help, dired and the others do around their own writes.
    executeTlisp(ed, "(buffer-set-read-only nil)");
    // executeTlisp throws on an error: this call did not.
    executeTlisp(ed, '(buffer-insert "rendered")');
    executeTlisp(ed, "(buffer-set-read-only t)");
    expect(text(ed)).toBe("rendered");
    // Read-only is per buffer: the first one is writable.
    executeTlisp(ed, `(buffer-switch "${firstName}")`);
    const ro = executeTlisp(ed, "(buffer-read-only-p)");
    expect(ro).toEqual({ type: "boolean", value: false });
  });
});

describe("#341 — the state a refusal leaves behind", () => {
  /** Mode, cursor, text, the unnamed register and register `a` of the editor, as one string. */
  const state = (ed: Editor): string =>
    `${str(ed, "(editor-mode)")} ${str(ed, "(cursor-line)")}:${str(ed, "(cursor-column)")} ${JSON.stringify(text(ed))}`
    + ` unnamed=${JSON.stringify(str(ed, UNNAMED_REGISTER))} a=${JSON.stringify(str(ed, '(get-register "a")'))}`;

  /** A row whose last keys are typed AFTER the refused operator (`typedAfter` is the number of keys the operator has). */
  type RefusedRow = Row & { typedAfter?: number };

  /** Keys that are refused on a read-only buffer: with a count, with a register, with a character typed after them. */
  const REFUSED: RefusedRow[] = [
    { name: "dd", keys: ["d", "d"] },
    { name: "x", keys: ["x"] },
    { name: "cw", keys: ["c", "w"] },
    { name: "cw then a typed character", keys: ["c", "w", "Z"], typedAfter: 2 },
    { name: "C", keys: ["C"] },
    { name: "S", keys: ["S"] },
    { name: "s", keys: ["s"] },
    { name: "cc", keys: ["c", "c"] },
    { name: "3D", keys: ["3", "D"] },
    { name: "2J", keys: ["2", "J"] },
    { name: "3~", keys: ["3", "~"] },
    { name: "2>>", keys: ["2", ">", ">"] },
    { name: "3r x", keys: ["3", "r", "x"] },
    { name: "2cw", keys: ["2", "c", "w"] },
    { name: "3p", keys: ["3", "p"], yankFirst: true },
    { name: 'the register "a", then p', keys: ['"', "a", "p"], yankFirst: true },
  ];

  test("after a refused operator the editor is as one that never got the keys: text, mode and cursor; and the next command gets no count, no operator and no register from it", { timeout: 240_000 }, async () => {
    for (const row of REFUSED) {
      // Two editors: one gets the refused keys, the other none.
      const refused = await editorFor(row, true);
      const untouched = await editorFor(row, true);
      // Register `a` holds something of its own: a register prefix left by the refused command
      // would send the next `x` into it instead of the unnamed register.
      for (const ed of [refused, untouched]) executeTlisp(ed, '(set-register "a" "named")');
      const operator = row.keys.slice(0, row.typedAfter ?? row.keys.length);
      for (const key of operator) await refused.handleKey(key);
      expect(String(refused.getState().statusMessage ?? ""), row.name).toContain("read-only");
      // A character typed after the operator is refused too (its own message may replace the first).
      for (const key of row.keys.slice(operator.length)) await refused.handleKey(key);
      expect(state(refused), `${row.name}: after the refused keys`).toBe(state(untouched));
      // The count, the operator or the register belonged to the refused command: with the flag
      // lifted, the next key (`x`) does what it does on the untouched editor.
      executeTlisp(refused, "(buffer-set-read-only nil)");
      executeTlisp(untouched, "(buffer-set-read-only nil)");
      await refused.handleKey("x");
      await untouched.handleKey("x");
      expect(state(refused), `${row.name}: after x`).toBe(state(untouched));
    }
  });

  test("cG is refused and the unnamed register is as it was; the cursor is where the operator would have acted", { timeout: 60_000 }, async () => {
    // `c` with a motion goes the way every operator with a motion goes: the cursor is put
    // where the operator would act, then the operator runs. On a read-only buffer it is
    // refused there — the same line, its first column. So cG is not in the test above
    // (which compares the cursor too); its register is compared here.
    const ed = await createStartedEditor(TEXT);
    // Something else was yanked before: the second line.
    executeTlisp(ed, "(cursor-move 1 0)");
    for (const key of ["y", "y"]) await ed.handleKey(key);
    const unnamed = str(ed, UNNAMED_REGISTER);
    expect(unnamed).toBe("world\n");
    executeTlisp(ed, "(cursor-move 0 1)");
    executeTlisp(ed, '(set-register "a" "named")');
    executeTlisp(ed, "(buffer-set-read-only t)");
    for (const key of ["c", "G"]) await ed.handleKey(key);
    expect(text(ed)).toBe(TEXT);
    expect(String(ed.getState().statusMessage ?? "")).toContain("read-only");
    expect(str(ed, UNNAMED_REGISTER)).toBe(unnamed);
    expect(str(ed, '(get-register "a")')).toBe("named");
    expect(`${str(ed, "(cursor-line)")}:${str(ed, "(cursor-column)")}`).toBe("0:0");
  });

  test("R enters replace mode on a read-only buffer and stays there: every character typed is refused, and the text and the cursor are as they were", { timeout: 60_000 }, async () => {
    // Measured. `cw`, `C`, `S` and `s` leave the editor in normal mode; `R` is the one
    // operator that enters its mode before the first character is refused.
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, "(cursor-move 0 1)");
    executeTlisp(ed, "(buffer-set-read-only t)");
    await ed.handleKey("R");
    for (const key of ["X", "Y", "Z"]) {
      // Another message first: the refusal must be said again by THIS key.
      executeTlisp(ed, '(editor-set-status "probe")');
      await ed.handleKey(key);
      expect(String(ed.getState().statusMessage ?? ""), `typed ${key}`).toContain("read-only");
    }
    expect(text(ed)).toBe(TEXT);
    expect(str(ed, "(cursor-line)")).toBe("0");
    expect(str(ed, "(cursor-column)")).toBe("1");
    expect(str(ed, "(editor-mode)")).toBe("replace");
    // Nothing of the refused characters waits: with the flag lifted the next one replaces its own character only.
    executeTlisp(ed, "(buffer-set-read-only nil)");
    await ed.handleKey("Q");
    expect(text(ed)).toBe("hQllo\nworld\nthird line here\n");
  });
});
