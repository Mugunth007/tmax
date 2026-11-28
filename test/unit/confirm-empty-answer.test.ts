/**
 * @file confirm-empty-answer.test.ts
 * @description HELP2 ORDER, item G — a confirm question opens with an EMPTY
 *   input; Enter on the empty input cancels; only the exact word yes
 *   confirms; the question and the typed yes fit on one line at 40 columns.
 *
 *   THE DECISION (the user's, 2026-11-28, #372): as in Emacs yes-or-no-p. It
 *   holds for the dired delete question and for the file operations.
 *
 *   WHAT THE CODE HAS. Three questions are yes/no confirms, and they opened
 *   with the answer `no` already typed (typing y gave `noy`): the dired
 *   delete question, delete-file and delete-directory. Those open empty now.
 *   The prompts of mkdir, rename-file and copy-file are NAME prompts: they
 *   prefill a path (the working folder, or the entry's own name in dired).
 *   They are not confirm questions; their prefill is left as it is, and
 *   Enter on an EMPTIED input cancels — before, mkdir tried to create the
 *   working folder and rename/copy left their prompt open.
 *
 *   Keys are driven through the key handler, as test/unit/dired-delete-flow.test.ts
 *   does. Each title says whether the test was red before the change ("red
 *   first") or was written as a guard for what already worked ("guard").
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderMinibuffer } from "../../src/frontend/render/minibuffer.ts";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const input = (ed: Editor): string => ed.getState().minibufferView?.input ?? "";
const prompt = (ed: Editor): string => ed.getState().minibufferView?.prompt ?? "";
const exists = (ed: Editor, path: string): boolean => str(ed, `(file-exists-p "${path}")`) === "true";
const plain = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

let root = "";
let vault = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-confirm-empty-")));
  vault = join(root, "vault");
  mkdirSync(vault);
  for (const name of ["alpha.txt", "beta.txt", "gamma.txt"]) writeFileSync(join(vault, name), `${name}\n`);
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** Set the prompt's input (what the user typed) and press Enter. */
function submit(ed: Editor, typed: string): void {
  expect(ed.getState().mode).toBe("mx");
  executeTlisp(ed, `(minibuffer-set-input "${typed}")`);
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
}

/** Open the listing, mark its three files, press x: the plan is shown. */
async function openPlan(ed: Editor): Promise<void> {
  executeTlisp(ed, `(dired "${vault}")`);
  for (const name of ["alpha.txt", "beta.txt", "gamma.txt"]) {
    const rows = Number(str(ed, "(buffer-line-count)"));
    let row = -1;
    for (let i = 0; i < rows; i++) if (str(ed, `(buffer-line ${i})`) === `  ${name}`) row = i;
    expect(row, name).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("d");
    executeTlisp(ed, `(cursor-move ${row} 0)`);
  }
  await ed.handleKey("x");
  expect(str(ed, "(buffer-current)")).toBe("*Dired-Delete-Plan*");
}

const ALL = ["alpha.txt", "beta.txt", "gamma.txt"];
const allExist = (): boolean => ALL.every(name => existsSync(join(vault, name)));
const NOT_CONFIRMED = "Not confirmed";

describe("item G: the dired delete question opens with an empty input", () => {
  test("red first: y in the plan asks the question with NOTHING typed in it; typing y gives y", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openPlan(ed);
    await ed.handleKey("y");
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toBe("Delete 3 shown entries? Type yes: ");
    expect(input(ed)).toBe("");
    await ed.handleKey("y");
    expect(input(ed)).toBe("y"); // before: "noy"
    expect(status(ed)).not.toContain("hashmap");
  });

  test("red first: Enter on the empty input cancels, with the message that says what to type; nothing deleted, the marks kept", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openPlan(ed);
    await ed.handleKey("y");
    submit(ed, "");
    expect(allExist()).toBe(true);
    expect(status(ed)).toContain(NOT_CONFIRMED);
    expect(status(ed)).toContain("yes");
    expect(status(ed)).toContain("nothing deleted");
    expect(status(ed)).toContain("marks are kept");
    // back in the listing, where the marks still show
    executeTlisp(ed, '(editor-set-mode "normal")');
    await ed.handleKey("Escape"); // leaves the plan if the prompt returned there
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(str(ed, "(buffer-text)")).toContain("D alpha.txt");
  });

  test("red first: only the exact word yes confirms — y, ye and YES delete nothing", { timeout: 30_000 }, async () => {
    for (const typed of ["y", "ye", "YES"]) {
      const ed = await createStartedEditor("");
      await openPlan(ed);
      await ed.handleKey("y");
      submit(ed, typed);
      expect(allExist(), typed).toBe(true);
      expect(status(ed), typed).toContain(NOT_CONFIRMED);
    }
  });

  test("red first: yes, typed key by key, is the answer — and deletes the marked entries", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openPlan(ed);
    await ed.handleKey("y");
    for (const key of ["y", "e", "s"]) await ed.handleKey(key);
    expect(input(ed)).toBe("yes");
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    for (const name of ALL) expect(existsSync(join(vault, name)), name).toBe(false);
    expect(status(ed)).not.toContain(NOT_CONFIRMED);
  });
});

describe("item G: the file-operation confirms open with an empty input", () => {
  test("red first: delete-file — the question opens empty; Enter on it cancels and the file is kept", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const path = join(vault, "alpha.txt");
    executeTlisp(ed, `(delete-file "${path}")`);
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toBe(`Delete ${path}? Type yes to confirm: `);
    expect(input(ed)).toBe("");
    submit(ed, "");
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toBe("Cancelled");
    expect(existsSync(path)).toBe(true);
  });

  test("red first: delete-directory — the question opens empty; Enter on it cancels and the folder is kept", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const path = join(root, "a-folder");
    mkdirSync(path);
    writeFileSync(join(path, "inside.txt"), "keep me\n");
    executeTlisp(ed, `(delete-directory "${path}")`);
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toContain("Type yes to confirm: ");
    expect(input(ed)).toBe("");
    submit(ed, "");
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toBe("Cancelled");
    expect(existsSync(join(path, "inside.txt"))).toBe(true);
  });

  test("guard: delete-file — the exact word yes deletes; y alone does not", { timeout: 30_000 }, async () => {
    const yes = await createStartedEditor("");
    const keep = join(root, "scratch.txt"); // not an entry the other tests mark
    writeFileSync(keep, "keep\n");
    executeTlisp(yes, `(delete-file "${keep}")`);
    submit(yes, "y");
    expect(existsSync(keep)).toBe(true);
    expect(status(yes)).toContain("Cancelled");
    executeTlisp(yes, `(delete-file "${keep}")`);
    submit(yes, "yes");
    expect(existsSync(keep)).toBe(false);
  });
});

describe("item G: Enter on an emptied name prompt cancels", () => {
  test("red first: mkdir — nothing is made, the prompt closes, and the message says cancelled", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = readdirSync(process.cwd()).length;
    executeTlisp(ed, "(mkdir)");
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toBe("Make directory: ");
    submit(ed, "");
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toBe("Cancelled");
    expect(readdirSync(process.cwd()).length).toBe(before);
  });

  test("red first: rename-file and copy-file — their first prompt closes with a message and nothing changes", { timeout: 30_000 }, async () => {
    for (const command of ["rename-file", "copy-file"]) {
      const ed = await createStartedEditor("");
      executeTlisp(ed, `(${command})`);
      expect(ed.getState().mode, command).toBe("mx");
      submit(ed, "");
      expect(ed.getState().mode, command).toBe("normal");
      expect(status(ed), command).toBe("Cancelled");
      expect(str(ed, "(buffer-list)"), command).not.toContain("*Minibuffer");
    }
  });

  test("guard: with a name typed, mkdir still makes the folder", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const path = join(root, "made-by-test");
    executeTlisp(ed, "(mkdir)");
    submit(ed, path);
    expect(existsSync(path)).toBe(true);
  });
});

describe("item G: the question and the typed yes fit on one line of 40 columns", () => {
  /** What the user reads on the one line of a 40-column terminal. */
  function lineAt40(ed: Editor): string {
    const rendered = renderMinibuffer(ed.getState().minibufferView!, 40);
    expect(rendered.lines).toHaveLength(1);
    return plain(rendered.lines[0]!);
  }

  test("guard: the dired question and the typed yes are complete on the line", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openPlan(ed);
    await ed.handleKey("y");
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    expect(lineAt40(ed).startsWith("Delete 3 shown entries? Type yes: yes")).toBe(true);
    expect(lineAt40(ed)).toHaveLength(40);
  });

  test("red first: delete-file with a long path — the end of the question and the typed yes are on the line", { timeout: 30_000 }, async () => {
    // The path does not fit in 40 columns with the question. What must be
    // read is the question's end and the answer. Before, the line was cut
    // after the path: neither was visible.
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(delete-file "${join(vault, "alpha.txt")}")`);
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    expect(prompt(ed).length).toBeGreaterThan(40);
    const line = lineAt40(ed);
    expect(line.endsWith("? Type yes to confirm: yes"), JSON.stringify(line)).toBe(true);
    expect(line).toHaveLength(40);
  });

  test("red first: delete-directory with a long path — the same", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const path = join(root, "a-folder");
    mkdirSync(path);
    executeTlisp(ed, `(delete-directory "${path}")`);
    expect(input(ed)).toBe("");
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    const line = lineAt40(ed);
    expect(line.endsWith("Type yes to confirm: yes"), JSON.stringify(line)).toBe(true);
  });

  test("guard: a prompt that fits is shown from its first character", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(delete-file "x.txt")`);
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    expect(lineAt40(ed).startsWith("Delete x.txt? Type yes to confirm: yes")).toBe(true);
  });
});
