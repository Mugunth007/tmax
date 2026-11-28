/**
 * @file escape-leaves.test.ts
 * @description HELP2 ORDER, items A and F — Escape leaves the help, info and
 *   man buffers the way q does, and cancels the dired delete plan; what
 *   takes Escape first; the help history is cleared on q.
 *
 *   Every key is driven THROUGH THE KEY HANDLER, as test/unit/help-quit.test.ts
 *   and test/unit/dired-delete-flow.test.ts do. Each title says whether the
 *   test was red before the change ("red first") or was written as a guard
 *   for what already worked ("guard").
 *
 * THE DECISIONS (the user's, 2026-11-28):
 *   1. Escape leaves the help, info and man buffers the same way q does, and
 *      returns to the buffer the reader was opened from. Escape also cancels
 *      the dired delete plan. While a vim operator or a prefix key is
 *      pending, Escape still cancels that first.
 *   6. The help history is cleared when the user leaves help with q.
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const buffer = (ed: Editor): string => str(ed, "(buffer-current)");
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const title = (ed: Editor): string => str(ed, "(buffer-line 0)");
const truthy = (ed: Editor, form: string): boolean => str(ed, form) === "true";

let root = "";
let file = "";
let vault = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-escape-leaves-")));
  file = join(root, "one.md");
  writeFileSync(file, "hello\n");
  vault = join(root, "vault");
  mkdirSync(vault);
  for (const name of ["alpha.txt", "beta.txt", "gamma.txt"]) writeFileSync(join(vault, name), `${name}\n`);
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** A started editor that visits FILE (so the buffer has a file). */
async function fileEditor(): Promise<Editor> {
  const ed = await createStartedEditor("");
  executeTlisp(ed, `(find-file-open "${file}")`);
  expect(buffer(ed)).toBe(file);
  return ed;
}

/** Open the dired listing of VAULT, mark its three files, press x: the plan is shown. */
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
  expect(buffer(ed)).toBe("*Dired-Delete-Plan*");
}

describe("item A: Escape leaves the three readers, as q does (decision 1)", () => {
  test("red first: help opened with its keys, SPC h m — Escape returns to the file", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    await ed.handleKey(" ");
    await ed.handleKey("h");
    await ed.handleKey("m");
    expect(buffer(ed)).toBe("*Help*");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    expect(ed.getState().mode).toBe("normal");
  });

  test("red first: help — Escape returns to the buffer help was opened from; the help buffer is buried, not killed", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(describe-mode)");
    expect(buffer(ed)).toBe("*Help*");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    expect(ed.getState().mode).toBe("normal");
    expect(str(ed, "(buffer-list)")).toContain("*Help*");
  });

  test("red first: info — Escape returns to the buffer the manual was opened from", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(info)");
    expect(buffer(ed)).toBe("*Info*");
    await ed.handleKey("n");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    expect(ed.getState().mode).toBe("normal");
  });

  test("red first: man — Escape returns to the buffer the man page was opened from", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, '(man "ls")');
    expect(buffer(ed)).toBe("*Man*");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    expect(ed.getState().mode).toBe("normal");
  });

  test("red first: one reader opened from another — each Escape leaves its own reader", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(describe-mode)");
    executeTlisp(ed, "(info)");
    expect(buffer(ed)).toBe("*Info*");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Help*");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
  });

  test("red first: dired — Escape cancels the delete plan: back in the listing, nothing deleted, the marks are kept", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openPlan(ed);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Dired*");
    expect(ed.getState().mode).toBe("normal");
    expect(str(ed, "(buffer-list)")).not.toContain("*Dired-Delete-Plan*");
    expect(str(ed, "(buffer-text)")).toContain("D alpha.txt");
    expect(str(ed, "(buffer-text)")).toContain("D gamma.txt");
    for (const name of ["alpha.txt", "beta.txt", "gamma.txt"]) expect(str(ed, `(file-exists-p "${join(vault, name)}")`)).toBe("true");
    // The message is the one q leaves: the plan's own, not an earlier command's.
    executeTlisp(ed, '(editor-set-status "")');
    await ed.handleKey("x");
    await ed.handleKey("q");
    const afterQ = status(ed);
    executeTlisp(ed, '(editor-set-status "")');
    await ed.handleKey("x");
    await ed.handleKey("Escape");
    expect(status(ed)).toBe(afterQ);
    expect(status(ed)).not.toBe("");
  });
});

describe("item A: what takes Escape first (guards)", () => {
  test("guard: a pending operator — in *Info*, y then Escape cancels the operator and stays in the manual", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(info)");
    await ed.handleKey("y");
    expect(truthy(ed, "(vim-operator-pending-p)")).toBe(true);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Info*");
    expect(truthy(ed, "(vim-operator-pending-p)")).toBe(false);
  });

  test("guard: a pending find — f then Escape cancels the find and stays", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(info)");
    await ed.handleKey("f");
    expect(truthy(ed, "(vim-find-pending-p)")).toBe(true);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Info*");
    expect(truthy(ed, "(vim-find-pending-p)")).toBe(false);
  });

  test("guard: a pending register — the double quote then Escape cancels it and stays", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(info)");
    await ed.handleKey('"');
    expect(truthy(ed, "(vim-register-prefix-pending-p)")).toBe(true);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Info*");
    expect(truthy(ed, "(vim-register-prefix-pending-p)")).toBe(false);
  });

  test("guard: a prefix key — in *Help*, g then Escape cancels the prefix and stays", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(describe-mode)");
    await ed.handleKey("g");
    expect(ed.getState().whichKeyPrefix).toBe("g");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Help*");
    expect(ed.getState().whichKeyPrefix).toBe("");
  });

  test("guard: a count — 3 then Escape cancels the count and stays", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    executeTlisp(ed, "(info)");
    await ed.handleKey("3");
    expect(truthy(ed, "(vim-count-active-p)")).toBe(true);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe("*Info*");
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false);
  });

  test("guard: in an ordinary buffer Escape is what it was — it cancels what is pending and stays", { timeout: 30_000 }, async () => {
    const ed = await fileEditor();
    await ed.handleKey("y");
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    expect(ed.getState().mode).toBe("normal");
    expect(truthy(ed, "(vim-operator-pending-p)")).toBe(false);
    expect(status(ed)).toBe("");
  });
});

describe("item F: the help history is cleared on q (decision 6)", () => {
  /** Help opened from the file — an apropos list, whose references are all
   *  functions — with the cursor on its first reference. */
  async function helpAtFirstReference(): Promise<Editor> {
    const ed = await fileEditor();
    executeTlisp(ed, '(apropos-run "save")');
    expect(buffer(ed)).toBe("*Help*");
    await ed.handleKey("Tab"); // the next [name] reference
    return ed;
  }

  test("guard: within one visit the history works — Enter opens a page, l comes back", { timeout: 30_000 }, async () => {
    const ed = await helpAtFirstReference();
    const first = title(ed);
    await ed.handleKey("\r");
    expect(buffer(ed)).toBe("*Help*");
    expect(title(ed)).not.toBe(first);
    const second = title(ed);
    await ed.handleKey("l");
    expect(title(ed)).toBe(first);
    await ed.handleKey("r");
    expect(title(ed)).toBe(second);
  });

  test("red first: after q, a new visit to help does not start in the earlier one", { timeout: 30_000 }, async () => {
    const ed = await helpAtFirstReference();
    const first = title(ed);
    await ed.handleKey("\r");
    const second = title(ed);
    expect(second).not.toBe(first);
    await ed.handleKey("q");
    expect(buffer(ed)).toBe(file);
    executeTlisp(ed, "(describe-mode)");
    expect(buffer(ed)).toBe("*Help*");
    const again = title(ed);
    await ed.handleKey("l");
    expect(title(ed)).toBe(again);
    expect(title(ed)).not.toBe(second);
    // (The page just opened may be the history's one entry; what matters is
    // that the earlier visit's pages are gone.)
    expect(Number(str(ed, "(help-history-length)"))).toBeLessThan(2);
  });

  test("red first: after Escape, the same", { timeout: 30_000 }, async () => {
    const ed = await helpAtFirstReference();
    await ed.handleKey("\r");
    const second = title(ed);
    await ed.handleKey("Escape");
    expect(buffer(ed)).toBe(file);
    executeTlisp(ed, "(describe-mode)");
    await ed.handleKey("l");
    expect(title(ed)).not.toBe(second);
  });
});
