/**
 * @file protected-folder-guard-376.test.ts
 * @description #376 — the protected-folder guard and a symbolic link
 *   followed by `..`.
 *
 *   The guard that refuses to delete `/`, the home folder and the working
 *   folder compared `file-realpath` of the operand with those of the three.
 *   `file-realpath` folds `..` by hand, so `a/link-home/..` — which names
 *   the home folder, because the system follows the link first — read as
 *   `a`: not protected. The fix compares the entry's IDENTITY too
 *   (`file-entry-id`: kind, device and inode from lstat, which lets the
 *   system resolve `..` after a link).
 *
 * SAFETY — read this before you touch the file.
 *   - Every test here runs against a HOME that THIS FILE MAKES: a fresh,
 *     empty folder under the test's own temp root. It is put in
 *     process.env.HOME in beforeAll and the real value is restored in
 *     afterAll. So no test can reach the real home folder, whatever HOME the
 *     command line sets. A test that deletes something can only delete
 *     inside that private HOME or inside the temp root.
 *   - Nothing here ever asks the editor to delete `/` or the working
 *     folder — not even to see a test fail: a red run would then remove
 *     them. For those two trees the PREDICATE is tested (it deletes
 *     nothing); the commands are driven on the home folder only.
 *   - Paths with `..` are built by joining strings, never with path.join:
 *     path.join folds `..` by hand — the mistake of #376 — and would turn
 *     `a/link/..` into `a` before the editor ever saw it.
 *
 *   Each title says whether the test was red before the fix ("red first")
 *   or was written as a guard for what already worked ("guard").
 */
import { describe, test, expect, beforeAll, beforeEach, afterAll, afterEach } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const truthy = (ed: Editor, form: string): boolean => str(ed, form) === "true";
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const prompt = (ed: Editor): string => ed.getState().minibufferView?.prompt ?? "";

let root = "";
let home = "";
let vault = "";
let realHome = "";
let a = ""; // the folder that holds the links, with its trailing slash
/**
 * A folder directly under DIR, by its real path, such that `<link>/..` is DIR
 * for a link to it. Checked, not assumed: on macOS /home is a mount of
 * another volume, and `/home/..` is not `/`.
 */
function firstFolder(dir: string): string {
  const here = statSync(dir).ino;
  const name = readdirSync(dir)
    .filter(name => !name.startsWith("."))
    .map(name => `${dir}/${name}`)
    .map(path => { try { return realpathSync(path); } catch { return path; } })
    .find(path => statSync(path).isDirectory() && lstatSync(`${path}/..`).ino === here);
  if (!name) throw new Error(`no folder inside ${dir} to point a link at`);
  return name;
}

/** Answer the open prompt with YES. */
function yes(ed: Editor): void {
  expect(ed.getState().mode).toBe("mx");
  executeTlisp(ed, '(minibuffer-set-input "yes")');
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
}

/** What the private HOME holds that must survive: its entries, and their content. */
function homeSnapshot(): string {
  const walk = (dir: string, depth: number): string[] => {
    const out: string[] = [];
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue; // what the editor itself keeps in HOME
      const path = `${dir}/${name}`;
      if (statSync(path).isDirectory()) {
        out.push(`${name}/`);
        if (depth > 0) out.push(...walk(path, depth - 1).map(line => `  ${line}`));
      } else {
        out.push(`${name} ${readFileSync(path, "utf8").trim()}`);
      }
    }
    return out;
  };
  return walk(home, 1).join("\n");
}
const HOME_BEFORE = "keep/\n  deep.txt d\nmarker.txt m\nsub/\n  inner.txt i";
/** What the private HOME holds before every test. */
const HOME_FILES: readonly (readonly [string, string])[] = [["marker.txt", "m\n"], ["sub/inner.txt", "i\n"], ["keep/deep.txt", "d\n"]];

beforeAll(() => {
  root = mkdtempSync(`${tmpdir()}/tmax-guard-376-`);
  home = `${root}/home`;
  realHome = process.env.HOME ?? "";
  // The private HOME of this file (see SAFETY at the top).
  process.env.HOME = home;
});
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const [name, content] of HOME_FILES) {
    mkdirSync(`${home}/${name}`.slice(0, `${home}/${name}`.lastIndexOf("/")), { recursive: true });
    writeFileSync(`${home}/${name}`, content);
  }
  rmSync(vault, { recursive: true, force: true });
  vault = `${root}/vault`;
  a = `${vault}/a/`;
  mkdirSync(a, { recursive: true });
  mkdirSync(`${vault}/plain/sub`, { recursive: true });
  mkdirSync(`${vault}/d`, { recursive: true });
  writeFileSync(`${a}one.md`, "one\n");
  writeFileSync(`${vault}/plain/f.txt`, "f\n");
  writeFileSync(`${vault}/plain/sub/p.txt`, "p\n");
  writeFileSync(`${vault}/d/file.txt`, "file\n");
  symlinkSync(`${home}/sub`, `${a}link-home`); // a/link-home/.. names the home folder
  symlinkSync(home, `${a}link-home-direct`); // the link itself names the home folder
  symlinkSync(firstFolder("/"), `${a}link-root`); // a/link-root/.. names /
  symlinkSync(firstFolder(process.cwd()), `${a}link-cwd`); // a/link-cwd/.. names the working folder
  symlinkSync(`${vault}/plain/sub`, `${a}link-plain`); // a/link-plain/.. names an ORDINARY folder
  symlinkSync(`${home}/sub`, `${vault}/d/link-home`);
});
afterAll(() => {
  process.env.HOME = realHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

const HOME_BY_LINK = (): string => `${a}link-home/..`;
const PROTECTED = /refusing to delete protected path/;

describe("#376: the predicate — a link followed by `..` that names a protected tree", () => {
  test("red first: the home folder", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${HOME_BY_LINK()}")`)).toBe(true);
  });

  test("red first: / — the predicate only, nothing is deleted", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${a}link-root/..")`)).toBe(true);
  });

  test("red first: the working folder — the predicate only, nothing is deleted", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${a}link-cwd/..")`)).toBe(true);
  });

  test("red first: dired's predicate says the same for the three trees", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    for (const link of ["link-home", "link-root", "link-cwd"]) {
      expect(truthy(ed, `(editor/commands/dired/dired-destructive-p "${a}${link}/..")`), link).toBe(true);
    }
  });

  test("guard: a link followed by `..` that names an ORDINARY folder is not protected — the guard does not refuse everything", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const plain = `${a}link-plain/..`;
    expect(str(ed, `(file-realpath "${plain}")`)).not.toBe(str(ed, `(file-realpath "${vault}/plain")`)); // the old comparison does not see this folder
    expect(truthy(ed, `(file-ops-destructive-p "${plain}")`)).toBe(false);
    expect(truthy(ed, `(editor/commands/dired/dired-destructive-p "${plain}")`)).toBe(false);
  });

  test("guard: the direct forms are protected as before", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    for (const path of ["~", "/", process.cwd()]) {
      expect(truthy(ed, `(file-ops-destructive-p "${path}")`), path).toBe(true);
      expect(truthy(ed, `(editor/commands/dired/dired-destructive-p "${path}")`), path).toBe(true);
    }
  });

  test("guard: a link that names a protected tree itself is protected (the old comparison's case)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${a}link-home-direct")`)).toBe(true);
    expect(truthy(ed, `(editor/commands/dired/dired-destructive-p "${a}link-home-direct")`)).toBe(true);
  });

  test("guard: a path that does not exist is not protected", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${a}nosuch/..")`)).toBe(false);
    expect(truthy(ed, `(file-ops-destructive-p "${a}nosuch")`)).toBe(false);
  });
});

describe("#376: delete-directory — the home folder through a link and `..`", () => {
  test("red first: refused before any question is asked; the message says why; nothing changes", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    expect(before).toBe(HOME_BEFORE);
    executeTlisp(ed, `(delete-directory "${HOME_BY_LINK()}")`);
    expect(ed.getState().mode).toBe("normal"); // no confirm for the home folder
    expect(status(ed)).toMatch(PROTECTED);
    expect(status(ed)).toContain(HOME_BY_LINK());
    expect(homeSnapshot()).toBe(before);
  });

  test("red first: the recheck at the removal refuses too — the question was answered yes", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    // What runs when the confirm is answered yes (the confirm itself no longer opens).
    executeTlisp(ed, `(editor/commands/file-ops/delete-directory-do "${HOME_BY_LINK()}" "tree")`);
    expect(status(ed)).toMatch(PROTECTED);
    expect(existsSync(home)).toBe(true);
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: an ORDINARY folder through a link and `..` still asks, and deletes when confirmed", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    const plain = `${a}link-plain/..`; // names vault/plain
    executeTlisp(ed, `(delete-directory "${plain}")`);
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toContain("Recursively delete");
    expect(prompt(ed)).toContain("2 entries"); // f.txt and sub/
    yes(ed);
    expect(status(ed)).toMatch(/^Deleted directory /);
    // The folder's content is gone. The folder itself stays: a path that
    // ends in `..` cannot be removed by the system (measured before the
    // fix too; FOUND ON THE WAY — the message says "Deleted directory").
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(false);
    expect(existsSync(`${vault}/plain/sub/p.txt`)).toBe(false);
    expect(homeSnapshot()).toBe(before);
  });
});

describe("#376: delete-file — the home folder through a link and `..`", () => {
  test("red first: no question is asked for the home folder; refused, and the message says why", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(delete-file "${HOME_BY_LINK()}")`);
    expect(ed.getState().mode).toBe("normal");
    expect(prompt(ed)).toBe("");
    expect(status(ed)).toMatch(PROTECTED);
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: an ORDINARY file through a link and `..` still asks, and deletes when confirmed", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    const file = `${a}link-plain/../f.txt`; // names vault/plain/f.txt
    executeTlisp(ed, `(delete-file "${file}")`);
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toContain("Type yes to confirm");
    yes(ed);
    expect(status(ed)).toMatch(/^Deleted /);
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(false);
    expect(existsSync(`${vault}/plain/sub/p.txt`)).toBe(true);
    expect(homeSnapshot()).toBe(before);
  });
});

describe("#376: rename-file and copy-file — a destination or a source through a link and `..`", () => {
  // These two commands do not refuse a protected SOURCE outright (#387, the
  // user's decision): a source that names the home folder is warned about
  // and asked, and nothing moves before the answer. A destination that
  // exists is refused ("destination exists — not overwriting"). Both leave
  // the home folder as it was.
  for (const [command, verb] of [["rename-file", "rename"], ["copy-file", "copy"]] as const) {
    test(`guard: ${command} — a destination that names the home folder is refused; nothing is ${verb === "rename" ? "moved" : "copied"} into it`, { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      const before = homeSnapshot();
      executeTlisp(ed, `(editor/commands/file-ops/${command}-do "${a}one.md" "${HOME_BY_LINK()}")`);
      expect(status(ed)).toMatch(/destination exists — not overwriting/);
      expect(existsSync(`${a}one.md`)).toBe(true);
      expect(homeSnapshot()).toBe(before);
    });

    test(`guard (#387): ${command} — a source that names the home folder asks first; cancelled, the home folder stays where it is`, { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      const before = homeSnapshot();
      executeTlisp(ed, `(editor/commands/file-ops/${command}-do "${HOME_BY_LINK()}" "${vault}/taken-${command}")`);
      // The warning is open and nothing has been done: the command waits for the answer.
      expect(status(ed)).toContain("waiting for a confirmation");
      expect(prompt(ed)).toContain("home folder");
      expect(existsSync(`${vault}/taken-${command}`)).toBe(false);
      expect(existsSync(home)).toBe(true);
      // Escape cancels the question (as Enter on the empty input does).
      executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
      expect(homeSnapshot()).toBe(before);
    });

    test(`guard: ${command} — an ORDINARY destination through a link and ${"`..`"} still works`, { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      const before = homeSnapshot();
      // link-plain names vault/plain/sub, so link-plain/../renamed.md names vault/plain/renamed.md
      executeTlisp(ed, `(editor/commands/file-ops/${command}-do "${a}one.md" "${a}link-plain/../renamed.md")`);
      expect(status(ed), command).toMatch(command === "rename-file" ? /^Renamed / : /^Copied /);
      expect(existsSync(`${vault}/plain/renamed.md`), command).toBe(true);
      expect(existsSync(`${a}one.md`)).toBe(command === "copy-file");
      expect(homeSnapshot()).toBe(before);
    });
  }
});

describe("#376: dired — no listing can hand the guard a link followed by `..`", () => {
  // A dired entry is always `<listed folder>/<one name>`: a name has no
  // slash and no `..`. The entry `..` is the only one that could be a tree,
  // and d cannot mark it. So the path of the issue cannot be an entry —
  // whichever folder the listing came from. Since #374 dired resolves the
  // folder it is given by the system: a listing opened at a link and `..`
  // lists the folder that path NAMES (before, `..` was folded by hand and
  // another folder was listed).

  test("guard: a listing opened at a link and `..` lists the folder the path names; `..` cannot be marked; the folder itself is not an entry", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(dired "${vault}/d/link-home/..")`); // names the home folder
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    const rows = Number(str(ed, "(buffer-line-count)"));
    const names: string[] = [];
    for (let i = 0; i < rows; i++) names.push(str(ed, `(buffer-line ${i})`).slice(2).trim());
    expect(names[0]).toBe("..");
    expect(names).toContain("marker.txt"); // the home folder is what is listed
    expect(names).not.toContain("."); // … and the folder itself is not an entry
    const parent = names.indexOf("..");
    executeTlisp(ed, `(cursor-move ${parent} 0)`);
    await ed.handleKey("d"); // through the key handler
    expect(str(ed, `(buffer-line ${parent})`)).toBe("  .."); // no mark
    expect(str(ed, "(buffer-text)")).not.toMatch(/^D /m);
    await ed.handleKey("q");
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: an ORDINARY folder through a link and `..`: listed as the folder it is, and its entries are deleted as in any listing", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    symlinkSync(`${vault}/plain/sub`, `${vault}/d/link-plain`);
    executeTlisp(ed, `(dired "${vault}/d/link-plain/..")`); // names vault/plain
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(true);
    const rows = Number(str(ed, "(buffer-line-count)"));
    const names: string[] = [];
    for (let i = 0; i < rows; i++) {
      const line = str(ed, `(buffer-line ${i})`);
      const name = line.slice(2).trim(); // the two-character mark field, then the name
      if (name === "" || name === ".." || line.startsWith("D ")) continue;
      names.push(name);
      executeTlisp(ed, `(cursor-move ${i} 0)`);
      await ed.handleKey("d"); // mark, through the key handler
    }
    expect(names.sort()).toEqual(["f.txt", "sub/"]);
    await ed.handleKey("x");
    expect(str(ed, "(buffer-current)")).toBe("*Dired-Delete-Plan*");
    await ed.handleKey("y");
    yes(ed);
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(false); // the entries are gone
    expect(existsSync(`${vault}/plain/sub/p.txt`)).toBe(false);
    expect(existsSync(`${vault}/plain`)).toBe(true); // the folder itself stays: it is not an entry
    expect(homeSnapshot()).toBe(before); // and the home folder is as it was
    await ed.handleKey("q");
  });
});

describe("#374 on top of #376: the path typed relative to the buffer's folder (grading of #374, test gap 3)", () => {
  test("guard: delete-directory and delete-file, with `link-home/..` TYPED at the prompt from a buffer in another folder, refuse it; the same with an ordinary folder asks", { timeout: 30_000 }, async () => {
    // What the user types is made absolute against the directory of the
    // buffer first (joined as typed: `..` stays), then the guard sees it.
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(find-file-open "${a}one.md")`);
    expect(str(ed, "(buffer-filename)")).toBe(`${a}one.md`);
    for (const command of ["delete-directory", "delete-file"]) {
      executeTlisp(ed, `(${command})`);
      expect(ed.getState().mode, command).toBe("mx");
      expect(ed.getState().minibufferView?.input, command).toBe(`${a}`); // the prompt starts in the folder of the buffer
      executeTlisp(ed, '(minibuffer-set-input "link-home/..")');
      executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
      expect(ed.getState().mode, command).toBe("normal");
      expect(status(ed), command).toMatch(PROTECTED);
      expect(status(ed), command).toContain(`${a}link-home/..`);
    }
    expect(homeSnapshot()).toBe(before);
    // the negative control: the same form, an ordinary folder — the guard does not refuse it
    executeTlisp(ed, '(delete-directory)');
    expect(ed.getState().minibufferView?.input).toBe(`${a}`);
    executeTlisp(ed, '(minibuffer-set-input "link-plain/..")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(ed.getState().mode).toBe("mx");
    expect(prompt(ed)).toContain("Recursively delete");
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    executeTlisp(ed, '(editor-set-mode "normal")');
    expect(homeSnapshot()).toBe(before);
  });
});

describe("#376, grading round 1: the home folder whose own path is a link", () => {
  // HOME may name a LINK to the home folder (as /home often is on Linux).
  // lstat of "~" is then the link's identity, not the folder's — and a path
  // through a link and `..` names the FOLDER. The roots are compared by the
  // folder they denote.
  const HOME_LINK = (): string => `${root}/home-link`;
  beforeEach(() => {
    rmSync(HOME_LINK(), { force: true }); // the link of the test before
    symlinkSync(home, HOME_LINK());
    process.env.HOME = HOME_LINK();
  });
  afterEach(() => {
    process.env.HOME = home;
  });

  test("guard: the premise — the identity of ~ is that of a link", { timeout: 30_000 }, async () => {
    expect(lstatSync(HOME_LINK()).isSymbolicLink()).toBe(true);
    const ed = await createStartedEditor("");
    expect(str(ed, `(file-entry-id "~")`)).toMatch(/^symlink:/);
    expect(str(ed, `(file-entry-id "${HOME_BY_LINK()}")`)).toMatch(/^dir:/);
  });

  test("red first: the predicate", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${HOME_BY_LINK()}")`)).toBe(true);
  });

  test("red first: dired's predicate", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(editor/commands/dired/dired-destructive-p "${HOME_BY_LINK()}")`)).toBe(true);
  });

  test("red first: delete-directory is refused before any question; nothing changes", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(delete-directory "${HOME_BY_LINK()}")`);
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toMatch(PROTECTED);
    expect(homeSnapshot()).toBe(before);
  });

  test("red first: the recheck at the removal refuses too", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(editor/commands/file-ops/delete-directory-do "${HOME_BY_LINK()}" "tree")`);
    expect(status(ed)).toMatch(PROTECTED);
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: the direct form is protected as before, and a folder INSIDE the home folder is not", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, '(file-ops-destructive-p "~")')).toBe(true);
    expect(truthy(ed, '(file-ops-destructive-p "~/sub")')).toBe(false);
  });
});

describe("#376, grading round 1: a HOME that names no folder", () => {
  afterEach(() => {
    process.env.HOME = home;
  });

  test("red first: a path that does not exist is not protected — two failed resolutions are not a match", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    process.env.HOME = `${root}/no-such-home`; // after the editor started: nothing creates it
    expect(existsSync(process.env.HOME!)).toBe(false);
    expect(truthy(ed, `(file-ops-destructive-p "${a}nosuch")`)).toBe(false);
    expect(truthy(ed, '(file-ops-destructive-p "~")')).toBe(false);
    executeTlisp(ed, `(delete-directory "${a}nosuch")`);
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toMatch(/no such directory/);
    expect(status(ed)).not.toMatch(PROTECTED);
  });
});

describe("#376: the same paths with a trailing slash", () => {
  // delete-directory strips trailing slashes before the guard; the other
  // callers do not. Written to see whether `link/../` with `.` appended
  // (`link/..//.`) names a level higher — it does not: the empty part
  // between the two slashes is nothing, so the path is still the tree.
  test("guard: the predicate — the home folder, / and the working folder, each with a trailing slash", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, `(file-ops-destructive-p "${HOME_BY_LINK()}/")`)).toBe(true);
    expect(truthy(ed, `(file-ops-destructive-p "${a}link-root/../")`)).toBe(true);
    expect(truthy(ed, `(file-ops-destructive-p "${a}link-cwd/../")`)).toBe(true);
  });

  test("guard: delete-file with a trailing slash — no question is asked for the home folder", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(delete-file "${HOME_BY_LINK()}/")`);
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toMatch(PROTECTED);
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: delete-directory with a trailing slash is refused too", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const before = homeSnapshot();
    executeTlisp(ed, `(delete-directory "${HOME_BY_LINK()}/")`);
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toMatch(PROTECTED);
    expect(homeSnapshot()).toBe(before);
  });

  test("guard: the root with a trailing slash is still the root", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    expect(truthy(ed, '(file-ops-destructive-p "/")')).toBe(true);
    expect(existsSync("/")).toBe(true);
  });
});

describe("#376: what the kept file-realpath comparison still refuses although it is not protected (FOR THE USER)", () => {
  // The order kept the earlier comparison (the smallest change). It folds
  // `..` by hand, so a path whose TEXTUAL form is a protected tree is
  // refused although the path names something else. Nothing is deleted by
  // a refusal; the cost is a misleading message and a path the user must
  // write differently. Whether this comparison should go is the user's
  // question: the identity comparison alone decides both cases correctly.
  // Codex round 2, finding 1 and test gap 2. Guards of today's behaviour.
  test("guard: a missing entry followed by `..` whose textual form is the home folder is refused (misleading: nothing is there)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const path = `${home}/no-such/..`;
    expect(existsSync(`${home}/no-such`)).toBe(false);
    expect(truthy(ed, `(file-entry-id "${path}")`)).toBe(false);
    expect(truthy(ed, `(file-ops-destructive-p "${path}")`)).toBe(true); // the identity comparison says no; the realpath comparison says yes
    executeTlisp(ed, `(delete-directory "${path}")`);
    expect(status(ed)).toMatch(PROTECTED);
  });

  test("guard: an ORDINARY folder through a link and `..` whose textual form is the home folder is refused", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    symlinkSync(`${vault}/plain/sub`, `${home}/link-plain`); // a link inside the home folder
    const path = `${home}/link-plain/..`; // names vault/plain; textually the home folder
    expect(str(ed, `(file-realpath "${path}")`)).toBe(str(ed, `(file-realpath "~")`));
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(true);
    expect(truthy(ed, `(file-ops-destructive-p "${path}")`)).toBe(true);
    executeTlisp(ed, `(delete-directory "${path}")`);
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toMatch(PROTECTED);
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(true); // refused: the ordinary folder keeps its content
    for (const [name, content] of HOME_FILES) expect(readFileSync(`${home}/${name}`, "utf8"), name).toBe(content);
  });
});
