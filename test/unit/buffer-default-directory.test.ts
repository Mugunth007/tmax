/**
 * @file buffer-default-directory.test.ts
 * @description #374 — each buffer has a directory; file prompts start there.
 *
 *   The Emacs rule of `default-directory`: the directory of a buffer is the
 *   folder of its file, or the daemon's working folder when the buffer has
 *   no file. File completion reads a typed relative path against that
 *   directory, the prompt shows the directory, and a relative path is made
 *   absolute against it before a buffer gets its file name.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp, minibufferRowText } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

let originalCwd = "";
let root = "";
let dirA = "";
let dirB = "";

beforeAll(() => {
  originalCwd = process.cwd();
  // The daemon's working folder for every test: a root with a/ and b/.
  root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-default-dir-")));
  process.chdir(root);
});
afterAll(() => {
  process.chdir(originalCwd);
  if (root) rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(dirA, { recursive: true, force: true });
  rmSync(dirB, { recursive: true, force: true });
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  dirA = join(root, "a");
  dirB = join(root, "b");
  writeFileSync(join(dirA, "one.md"), "one\n");
  writeFileSync(join(dirA, "sibling.md"), "sibling\n");
  writeFileSync(join(dirB, "two.md"), "two\n");
  writeFileSync(join(dirB, "three.md"), "three\n");
});

/** Open a file (an absolute path) and prove the editor is on it. */
const open = (ed: Editor, path: string): void => {
  executeTlisp(ed, `(find-file-open "${path}")`);
  expect(str(ed, "(buffer-filename)")).toBe(path);
};

/** The text of every completion row of the open prompt. */
const rows = (ed: Editor): string[] =>
  (ed.getState().minibufferView?.rows ?? []).map(minibufferRowText);

/** Replace the input of the open prompt and press Enter. */
const answer = (ed: Editor, input: string): void => {
  expect(ed.getState().mode).toBe("mx");
  executeTlisp(ed, `(minibuffer-set-input "${input}")`);
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
};

describe("#374: find-file starts in the folder of the current file", () => {
  test("completion from a buffer in another folder offers that folder (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    expect(ed.getState().mode).toBe("mx");
    const shown = rows(ed).join("\n");
    expect(shown).toContain("sibling.md");
    expect(shown).toContain("one.md");
    expect(shown).not.toContain("two.md"); // not the working folder's other folder
    expect(shown).not.toMatch(/package\.json|src\//); // not the daemon's folder
  });

  test("the prompt shows the folder: Find file: <folder>/ (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    const view = ed.getState().minibufferView!;
    expect(view.prompt).toBe("Find file: ");
    expect(view.input).toBe(dirA + "/");
  });

  test("a bare name typed over the prompt opens the sibling of the current file (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, "sibling.md");
    expect(str(ed, "(buffer-filename)")).toBe(join(dirA, "sibling.md"));
    expect(str(ed, "(buffer-current)")).toBe(join(dirA, "sibling.md"));
    expect(str(ed, "(buffer-text)")).toBe("sibling\n");
  });

  test("a bare NEW name saves next to the current file, not in the daemon's working folder (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, "new.md");
    expect(str(ed, "(buffer-current)")).toBe(join(dirA, "new.md"));
    executeTlisp(ed, "(buffer-insert \"saved\")");
    executeTlisp(ed, "(save-buffer)");
    expect(existsSync(join(dirA, "new.md"))).toBe(true);
    expect(existsSync(join(root, "new.md"))).toBe(false);
  });

  test("../ goes up from the current file's folder (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    executeTlisp(ed, '(minibuffer-set-input "../")');
    const shown = rows(ed).join("\n");
    expect(shown).toContain("a/");
    expect(shown).toContain("b/");
    expect(shown).not.toContain("one.md");
  });

  test("../ typed as a path opens the file of the parent folder under a plain name (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, "../b/three.md");
    expect(str(ed, "(buffer-filename)")).toBe(join(dirB, "three.md"));
  });

  test("a buffer without a file completes from the daemon's working folder (red first)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(switch-to-buffer "*scratch*")');
    expect(executeTlisp(ed, "(buffer-filename)").type).toBe("nil"); // no file
    executeTlisp(ed, "(find-file)");
    const view = ed.getState().minibufferView!;
    expect(view.input).toBe(root + "/");
    const shown = rows(ed).join("\n");
    expect(shown).toContain("a/");
    expect(shown).toContain("b/");
  });

  test("~ is what it was before #374 (guard: true before #374): the buffer keeps the name ~/..., read from and saved in the home folder", async () => {
    const home = process.env.HOME!;
    writeFileSync(join(home, "fix374-home.md"), "home content");
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    executeTlisp(ed, '(minibuffer-set-input "~/")');
    expect(rows(ed).join("\n")).toContain("~/fix374-home.md"); // the home folder is listed under ~
    answer(ed, "~/fix374-home.md");
    expect(str(ed, "(buffer-current)")).toBe("~/fix374-home.md"); // not expanded in the name
    expect(str(ed, "(buffer-filename)")).toBe("~/fix374-home.md");
    expect(str(ed, "(buffer-text)")).toBe("home content");
    executeTlisp(ed, "(buffer-insert \" and more\")");
    executeTlisp(ed, "(save-buffer)");
    expect(readFileSync(join(home, "fix374-home.md"), "utf8")).toContain("home content");
    expect(readFileSync(join(home, "fix374-home.md"), "utf8")).toContain("and more");
    // A ~ path is never joined to the directory of the buffer.
    executeTlisp(ed, `(switch-to-buffer "${join(dirA, "one.md")}")`);
    executeTlisp(ed, '(find-file-open "~/fix374-new.md")');
    expect(str(ed, "(buffer-current)")).toBe("~/fix374-new.md");
    expect(existsSync(join(dirA, "~"))).toBe(false);
    expect(existsSync(join(dirA, "fix374-new.md"))).toBe(false);
  });

  test("an absolute path is unchanged (guard: true before #374)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, join(dirB, "two.md"));
    expect(str(ed, "(buffer-filename)")).toBe(join(dirB, "two.md"));
    expect(str(ed, "(buffer-current)")).toBe(join(dirB, "two.md"));
  });
});

describe("#374: the other commands that prompt with the file table", () => {
  test("rename-file: a bare source and a bare destination land in the folder of the current file (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(rename-file)");
    answer(ed, "one.md"); // the source, typed bare
    expect(ed.getState().mode).toBe("mx"); // the destination prompt
    answer(ed, "renamed.md");
    expect(existsSync(join(dirA, "renamed.md"))).toBe(true);
    expect(existsSync(join(dirA, "one.md"))).toBe(false);
    expect(existsSync(join(root, "renamed.md"))).toBe(false);
  });

  test("copy-file: a bare destination lands in the folder of the current file (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(copy-file)");
    answer(ed, "one.md");
    answer(ed, "copy.txt");
    expect(existsSync(join(dirA, "copy.txt"))).toBe(true);
    expect(existsSync(join(dirA, "one.md"))).toBe(true);
    expect(existsSync(join(root, "copy.txt"))).toBe(false);
  });

  test("mkdir: the prompt shows the folder and a bare name is made there (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(mkdir)");
    expect(ed.getState().minibufferView!.input).toBe(dirA + "/");
    answer(ed, "made");
    expect(existsSync(join(dirA, "made"))).toBe(true);
    expect(existsSync(join(root, "made"))).toBe(false);
  });

  test("delete-file: a bare name deletes in the folder of the current file, after the confirm (red first)", async () => {
    writeFileSync(join(dirA, "victim.md"), "v");
    writeFileSync(join(root, "victim.md"), "keep me");
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(delete-file)");
    answer(ed, "victim.md");
    expect(ed.getState().mode).toBe("mx"); // the confirm
    expect(ed.getState().minibufferView!.prompt).toContain(dirA + "/victim.md");
    answer(ed, "yes");
    expect(existsSync(join(dirA, "victim.md"))).toBe(false);
    expect(existsSync(join(root, "victim.md"))).toBe(true); // not the working folder's file
  });

  test("insert-file: a bare name reads from the folder of the current file (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirB, "two.md"));
    executeTlisp(ed, "(insert-file)");
    answer(ed, "three.md");
    expect(str(ed, "(buffer-text)")).toContain("three");
    expect(str(ed, "(buffer-current)")).toBe(join(dirB, "two.md"));
  });

  test("a buffer without a file: mkdir starts in the daemon's working folder, not in ~ (red first)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(switch-to-buffer "*scratch*")');
    executeTlisp(ed, "(mkdir)");
    expect(ed.getState().minibufferView!.input).toBe(root + "/");
    answer(ed, "made-at-root");
    expect(existsSync(join(root, "made-at-root"))).toBe(true);
  });

  test("rename-file with an absolute destination is unchanged (guard: true before #374)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, `(rename-file "${join(dirA, "one.md")}" )`.replace('" )', '")'));
    answer(ed, join(dirB, "moved.md")); // the destination prompt
    expect(existsSync(join(dirB, "moved.md"))).toBe(true);
    expect(existsSync(join(dirA, "one.md"))).toBe(false);
  });
});

describe("#374: dired R, C and +", () => {
  const rowOf = (ed: Editor, name: string): number => {
    const lines = Number(str(ed, "(buffer-line-count)"));
    for (let i = 0; i < lines; i++) if (str(ed, `(buffer-line ${i})`).trim().replace(/\/$/, "") === name) return i;
    throw new Error(`no row for ${name}`);
  };

  test("R with a bare destination name lands in the listed folder (red first)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "one.md")} 0)`);
    await ed.handleKey("R");
    expect(ed.getState().mode).toBe("mx");
    answer(ed, "moved.txt");
    expect(existsSync(join(dirA, "moved.txt"))).toBe(true);
    expect(existsSync(join(dirA, "one.md"))).toBe(false);
    expect(existsSync(join(root, "moved.txt"))).toBe(false);
  });

  test("C with a bare destination name lands in the listed folder (red first)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "one.md")} 0)`);
    await ed.handleKey("C");
    answer(ed, "copied.txt");
    expect(existsSync(join(dirA, "copied.txt"))).toBe(true);
    expect(existsSync(join(dirA, "one.md"))).toBe(true);
    expect(existsSync(join(root, "copied.txt"))).toBe(false);
  });

  test("+ with a bare name makes the directory inside the listed folder (red first)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    await ed.handleKey("+");
    answer(ed, "plus-dir");
    expect(existsSync(join(dirA, "plus-dir"))).toBe(true);
    expect(existsSync(join(root, "plus-dir"))).toBe(false);
  });

  test("R with an absolute destination is unchanged (guard: true before #374)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "one.md")} 0)`);
    await ed.handleKey("R");
    answer(ed, join(dirB, "moved-abs.txt"));
    expect(existsSync(join(dirB, "moved-abs.txt"))).toBe(true);
    expect(readFileSync(join(dirB, "moved-abs.txt"), "utf8")).toBe("one\n");
  });
});
