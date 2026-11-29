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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

  test("../ typed as a path opens the file of the parent folder (red first)", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, "../b/three.md");
    const opened = str(ed, "(buffer-filename)");
    expect(opened.startsWith("/")).toBe(true); // absolute
    // Grading round 1: the name is the typed path made absolute, NOT folded
    // (folding ".." by hand names the wrong file behind a symlink). It is
    // the file the path names:
    expect(statSync(opened).ino).toBe(statSync(join(dirB, "three.md")).ino); // the same file
    expect(str(ed, "(buffer-text)")).toBe("three\n");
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

describe("#374, grading round 1: a symlink followed by .. keeps the meaning the filesystem gives it", () => {
  /** a/link -> ../b/nested ; a/victim.md and b/victim.md are different files. */
  const withLink = (): void => {
    mkdirSync(join(dirB, "nested"));
    symlinkSync(join(dirB, "nested"), join(dirA, "link"));
    writeFileSync(join(dirA, "victim.md"), "the victim in a");
    writeFileSync(join(dirB, "victim.md"), "the victim in b");
    writeFileSync(join(dirB, "kept.md"), "kept\n");
  };
  /** The file a path names, by inode (statSync follows links; Bun's
   *  realpathSync folds ".." by hand too and cannot be used here). */
  const inode = (path: string): number => statSync(path).ino;

  test("delete-file: link/../victim.md deletes the file the path NAMES, in b, not the one in a (red first)", async () => {
    withLink();
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(delete-file)");
    answer(ed, "link/../victim.md");
    // The confirm shows the operand as typed, made absolute — not a folded name.
    expect(ed.getState().minibufferView!.prompt).toContain(`${dirA}/link/../victim.md`);
    // The premise, by the filesystem: the typed path and b/victim.md are one file.
    expect(inode(`${dirA}/link/../victim.md`)).toBe(inode(join(dirB, "victim.md")));
    expect(inode(`${dirA}/link/../victim.md`)).not.toBe(inode(join(dirA, "victim.md")));
    answer(ed, "yes");
    expect(existsSync(join(dirB, "victim.md"))).toBe(false);
    expect(existsSync(join(dirA, "victim.md"))).toBe(true); // survived
    expect(readFileSync(join(dirA, "victim.md"), "utf8")).toBe("the victim in a");
  });

  test("delete-directory: link/../victim-dir removes the folder the path NAMES, in b, not the one in a (red first)", async () => {
    withLink();
    mkdirSync(join(dirA, "victim-dir"));
    writeFileSync(join(dirA, "victim-dir", "keep.txt"), "keep");
    mkdirSync(join(dirB, "victim-dir"));
    writeFileSync(join(dirB, "victim-dir", "gone.txt"), "gone");
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(delete-directory)");
    answer(ed, "link/../victim-dir");
    expect(ed.getState().mode).toBe("mx"); // the confirm
    expect(ed.getState().minibufferView!.prompt).toContain(`${dirA}/link/../victim-dir`);
    answer(ed, "yes");
    expect(existsSync(join(dirB, "victim-dir"))).toBe(false); // the one the path names
    expect(existsSync(join(dirA, "victim-dir", "keep.txt"))).toBe(true); // survived
  });

  test("find-file: link/../kept.md opens the file the path names (red first)", async () => {
    withLink();
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    answer(ed, "link/../kept.md");
    const opened = str(ed, "(buffer-filename)");
    expect(opened.startsWith("/")).toBe(true);
    expect(opened).toBe(`${dirA}/link/../kept.md`); // as typed, not folded
    expect(inode(opened)).toBe(inode(join(dirB, "kept.md")));
    expect(str(ed, "(buffer-text)")).toBe("kept\n");
  });

  test("completion: link/../ lists the folder the path leads to (red first)", async () => {
    withLink();
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, "(find-file)");
    executeTlisp(ed, '(minibuffer-set-input "link/../")');
    const shown = rows(ed).join("\n");
    expect(shown).toContain("kept.md");
    expect(shown).toContain("nested/");
    expect(shown).not.toContain("one.md"); // an entry of a, not of b
  });

  test("dired R onto link/../exists.md, which exists: refused, and the check sees the file that exists (red first)", async () => {
    withLink();
    writeFileSync(join(dirB, "exists.md"), "taken");
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    const rowsNow = Number(str(ed, "(buffer-line-count)"));
    let row = -1;
    for (let i = 0; i < rowsNow; i++) if (str(ed, `(buffer-line ${i})`) === "  one.md") row = i;
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("R");
    answer(ed, "link/../exists.md");
    expect(existsSync(join(dirA, "one.md"))).toBe(true); // the source is intact
    expect(readFileSync(join(dirB, "exists.md"), "utf8")).toBe("taken"); // not overwritten
    expect(ed.getState().statusMessage ?? "").toContain("destination exists");
  });

  test("dired R with a bare destination whose name is taken in the working folder, but free in the listed folder: it proceeds (red first)", async () => {
    // The check and the operation must use the same operand (the one in the
    // listed folder), or a file of the working folder causes a false refusal.
    writeFileSync(join(root, "ghost.txt"), "a file of the working folder only");
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    const rowsNow = Number(str(ed, "(buffer-line-count)"));
    let row = -1;
    for (let i = 0; i < rowsNow; i++) if (str(ed, `(buffer-line ${i})`) === "  sibling.md") row = i;
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("R");
    answer(ed, "ghost.txt");
    expect(existsSync(join(dirA, "ghost.txt"))).toBe(true);
    expect(existsSync(join(dirA, "sibling.md"))).toBe(false);
    expect(readFileSync(join(root, "ghost.txt"), "utf8")).toBe("a file of the working folder only"); // untouched
  });

  test("dired R with a destination that exists in the LISTED folder is still refused (guard: true before the fix)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(dired "${dirA}")`);
    const rowsNow = Number(str(ed, "(buffer-line-count)"));
    let row = -1;
    for (let i = 0; i < rowsNow; i++) if (str(ed, `(buffer-line ${i})`) === "  sibling.md") row = i;
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("R");
    answer(ed, "one.md"); // exists in the listed folder
    expect(existsSync(join(dirA, "sibling.md"))).toBe(true);
    expect(readFileSync(join(dirA, "one.md"), "utf8")).toBe("one\n");
    expect(ed.getState().statusMessage ?? "").toContain("destination exists");
  });

  test("a symlink in the directory of the buffer's own file: a bare name lands next to the file (red first)", async () => {
    // The buffer is opened through the link; its directory must not be folded.
    mkdirSync(join(dirB, "nested"));
    writeFileSync(join(dirB, "nested", "deep.md"), "deep\n");
    symlinkSync(join(dirB, "nested"), join(dirA, "link"));
    const through = `${dirA}/link/../nested/deep.md`; // the same file, by a path with a link and ..
    const ed = await createStartedEditor("");
    open(ed, through);
    executeTlisp(ed, "(find-file)");
    answer(ed, "new-next-to-deep.md");
    executeTlisp(ed, "(buffer-insert \"saved\")");
    executeTlisp(ed, "(save-buffer)");
    expect(existsSync(join(dirB, "nested", "new-next-to-deep.md"))).toBe(true);
    expect(existsSync(join(dirA, "new-next-to-deep.md"))).toBe(false); // not folded into a
  });
});

describe("#374, grading round 1: a buffer whose file name is a bare relative name", () => {
  test("its directory is the daemon's working folder, not the file itself (red first)", async () => {
    const ed = await createStartedEditor("text");
    executeTlisp(ed, '(set-buffer-filename "relative.txt")');
    executeTlisp(ed, "(find-file)");
    expect(ed.getState().minibufferView!.input).toBe(root + "/");
    answer(ed, "made-next-to-relative.md");
    expect(str(ed, "(buffer-filename)")).toBe(root + "/made-next-to-relative.md");
    executeTlisp(ed, "(buffer-insert \"saved\")");
    executeTlisp(ed, "(save-buffer)");
    expect(existsSync(join(root, "made-next-to-relative.md"))).toBe(true);
    expect(existsSync(join(root, "relative.txt"))).toBe(false); // no folder of that name was made
  });

  test("the other prompts of such a buffer start in the working folder too (red first)", async () => {
    const ed = await createStartedEditor("text");
    executeTlisp(ed, '(set-buffer-filename "relative.txt")');
    executeTlisp(ed, "(mkdir)");
    expect(ed.getState().minibufferView!.input).toBe(root + "/");
    answer(ed, "made-from-relative");
    expect(existsSync(join(root, "made-from-relative"))).toBe(true);
    expect(existsSync(join(root, "relative.txt"))).toBe(false);
  });

  test("a bare relative DIRECTORY as the file of a buffer: that directory (guard: true before the fix)", async () => {
    mkdirSync(join(root, "listed"));
    const ed = await createStartedEditor("text");
    executeTlisp(ed, '(set-buffer-filename "listed")');
    executeTlisp(ed, "(find-file)");
    expect(ed.getState().minibufferView!.input).toBe(join(root, "listed") + "/");
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
  });
});

describe("#374 on the current main — grading round 1: the rule reaches the two places it did not", () => {
  // Codex, grading on main f492239e: (1) write-file / save-file / `:w name`
  // still saved a bare name in the working folder and gave the buffer that
  // relative name; (2) dired listed the working folder's idea of a path that
  // goes through a link and `..` — it folded `..` by hand, as the first
  // version of this work did.

  test("red first: write-file and save-file with a bare name save next to the current file; the buffer is named by the absolute path", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, '(write-file "saved.md")');
    expect(existsSync(join(dirA, "saved.md"))).toBe(true);
    expect(existsSync(join(root, "saved.md"))).toBe(false);
    expect(str(ed, "(buffer-filename)")).toBe(join(dirA, "saved.md"));
    open(ed, join(dirA, "sibling.md"));
    executeTlisp(ed, '(save-file "saved-2.md")');
    expect(existsSync(join(dirA, "saved-2.md"))).toBe(true);
    expect(existsSync(join(root, "saved-2.md"))).toBe(false);
    expect(str(ed, "(buffer-filename)")).toBe(join(dirA, "saved-2.md"));
  });

  test("guard: `:w` on the command line saves the buffer's own file, where it is", async () => {
    // (There is no `:w <name>` on the command line; write-file and save-file
    // are the save-as commands.)
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, '(cursor-move 0 3)');
    executeTlisp(ed, '(buffer-insert "changed")');
    executeTlisp(ed, '(editor-dispatch-command-line "w")');
    expect(readFileSync(join(dirA, "one.md"), "utf8")).toBe("onechanged\n");
    expect(str(ed, "(buffer-filename)")).toBe(join(dirA, "one.md"));
  });

  test("red first: a buffer without a file: write-file with a bare name saves in the working folder and the buffer is named by the absolute path", async () => {
    const ed = await createStartedEditor("text");
    executeTlisp(ed, '(write-file "no-file-buffer.md")');
    expect(existsSync(join(root, "no-file-buffer.md"))).toBe(true);
    expect(str(ed, "(buffer-filename)")).toBe(join(root, "no-file-buffer.md"));
  });

  test("red first: a primitive that resolves a path WITHOUT folding `..`: file-canonical-path", async () => {
    mkdirSync(join(dirB, "nested"));
    writeFileSync(join(dirB, "file.md"), "file\n"); // what a/link/../file.md names: b/file.md
    symlinkSync(join(dirB, "nested"), join(dirA, "link"));
    const throughLink = dirA + "/link/../file.md"; // names b/file.md — joined as a string: path.join would fold it
    const ed = await createStartedEditor("");
    expect(str(ed, `(file-canonical-path "${throughLink}")`)).toBe(join(dirB, "file.md"));
    expect(str(ed, `(file-canonical-path "${dirA}/link")`)).toBe(join(dirB, "nested"));
    expect(str(ed, `(file-canonical-path "${dirA}/one.md")`)).toBe(join(dirA, "one.md"));
    expect(str(ed, `(file-canonical-path "${dirA}/no-such")`)).toBe(""); // nothing there: empty, as file-realpath
    // What the old primitive does — the reason for the new one: it folds `..`
    // by hand and answers ANOTHER file of the same name.
    writeFileSync(join(dirA, "file.md"), "another file\n");
    expect(str(ed, `(file-realpath "${throughLink}")`)).toBe(join(dirA, "file.md"));
    expect(readFileSync(join(dirB, "file.md"), "utf8")).toBe("file\n");
  });

  test("red first: dired with no path, from a buffer whose file name goes through a link and `..`, lists the folder the name denotes", async () => {
    mkdirSync(join(dirB, "nested"));
    writeFileSync(join(dirB, "file.md"), "file\n");
    symlinkSync(join(dirB, "nested"), join(dirA, "link"));
    const ed = await createStartedEditor("");
    open(ed, dirA + "/link/../file.md"); // the buffer's file is b/file.md
    expect(str(ed, "(buffer-text)")).toBe("file\n");
    executeTlisp(ed, "(dired)");
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(str(ed, "(buffer-filename)")).toBe(join(dirB)); // the folder the name denotes, not a
    const listing = str(ed, "(buffer-text)");
    expect(listing).toContain("file.md");
    expect(listing).toContain("nested/");
    expect(listing).not.toContain("one.md");
  });

  test("red first: dired with a RELATIVE path, from a buffer in another folder, lists that folder's subfolder", async () => {
    mkdirSync(join(dirA, "sub"));
    writeFileSync(join(dirA, "sub", "inside.md"), "inside\n");
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, '(dired "sub")');
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(str(ed, "(buffer-filename)")).toBe(join(dirA, "sub"));
    expect(str(ed, "(buffer-text)")).toContain("inside.md");
  });

  test("guard: dired with an absolute path is as before", async () => {
    const ed = await createStartedEditor("");
    open(ed, join(dirA, "one.md"));
    executeTlisp(ed, `(dired "${dirB}")`);
    expect(str(ed, "(buffer-filename)")).toBe(join(dirB));
    expect(str(ed, "(buffer-text)")).toContain("three.md");
  });
});
