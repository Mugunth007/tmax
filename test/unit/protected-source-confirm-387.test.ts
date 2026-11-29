/**
 * @file protected-source-confirm-387.test.ts
 * @description #387 — a protected folder as the SOURCE of a rename or a
 *   copy asks first.
 *
 *   `rename-file-do "~" "<dest>"` moved the home folder without a word.
 *   Now a rename — and a copy — whose source is the home folder, `/` or
 *   the working folder shows a warning that names the folder and what
 *   will happen, and only the exact word `yes` carries it out. Enter on
 *   the empty input cancels.
 *
 * SAFETY — read this before you touch the file.
 *   - Every test here runs against a HOME that THIS FILE MAKES: a fresh,
 *     empty folder under the test's own temp root. It is put in
 *     process.env.HOME in beforeAll and the real value is restored in
 *     afterAll. A test that moves something can only move the private
 *     HOME, or what lies inside the temp root.
 *   - Nothing here ever asks the editor to rename or copy `/` or the
 *     working folder — not even to see a test fail: a red run would move
 *     them. For those two trees the PREDICATE is asked (it moves
 *     nothing); the commands are driven on the private HOME only.
 *   - Paths with `..` are built by joining strings, never with path.join
 *     (path.join folds `..` by hand — the mistake of #376).
 *
 *   Each title says whether the test was red before the fix ("red first")
 *   or was written as a guard for what already worked ("guard").
 */

import { describe, test, expect, beforeAll, beforeEach, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const truthy = (ed: Editor, form: string): boolean => str(ed, form) === "true";
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const prompt = (ed: Editor): string => ed.getState().minibufferView?.prompt ?? "";
const mode = (ed: Editor): string => ed.getState().mode;
/** Answer the open prompt with INPUT and Enter. */
const feed = (ed: Editor, input: string): void => {
  expect(mode(ed), "a prompt is open").toBe("mx");
  executeTlisp(ed, `(minibuffer-set-input ${JSON.stringify(input)})`);
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
};
/** Escape a prompt that is open (Escape), for a test that must leave none behind. */
const escapePrompt = (ed: Editor): void => {
  if (mode(ed) === "mx") executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
};

let root = "";
let home = "";
let realHome = "";
let vault = "";
let dest = ""; // a folder that receives what is moved or copied
let a = ""; // the folder that holds the links

/** What the private HOME holds before every test. */
const HOME_FILES: readonly (readonly [string, string])[] = [["marker.txt", "m\n"], ["sub/inner.txt", "i\n"]];

/** The private HOME is whole, as it was made. */
function homeIsWhole(): boolean {
  return existsSync(`${home}/marker.txt`) && readFileSync(`${home}/marker.txt`, "utf8") === "m\n" && existsSync(`${home}/sub/inner.txt`);
}

/**
 * The row of the dired listing that shows the entry NAME (`  home/`,
 * `  zeta.txt`), or -1 when the listing has no such row.
 */
function rowOf(ed: Editor, name: string): number {
  const count = Number(str(ed, "(buffer-line-count)"));
  for (let row = 0; row < count; row += 1) {
    const line = str(ed, `(buffer-line ${row})`).trim();
    if (line === name || line === `${name}/` || line.endsWith(`/${name}`) || line.endsWith(`/${name}/`)) return row;
  }
  return -1;
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(`${tmpdir()}/tmax-confirm-387-`));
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
  rmSync(`${root}/vault`, { recursive: true, force: true });
  vault = `${root}/vault`;
  dest = `${vault}/dest`;
  a = `${vault}/a`;
  mkdirSync(dest, { recursive: true });
  mkdirSync(a, { recursive: true });
  mkdirSync(`${vault}/plain/sub`, { recursive: true });
  writeFileSync(`${vault}/plain/f.txt`, "f\n");
  symlinkSync(home, `${a}/link-home`); // the link itself names the home folder
  symlinkSync(`${home}/sub`, `${a}/link-inside`); // `a/link-inside/..` names the home folder
});
afterAll(() => {
  process.env.HOME = realHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

/** Where a moved or copied home folder would land: the destination, which must not exist. */
const onto = (): string => `${dest}/the-home`;

/** Start the command through its first prompt: `(funcall "rename-file")`, answer the source, answer the destination. */
async function askedFor(ed: Editor, command: "rename-file" | "copy-file", source: string): Promise<void> {
  executeTlisp(ed, `(require-module editor/commands/file-ops)`);
  executeTlisp(ed, `(funcall "${command}")`);
  feed(ed, source);
  expect(prompt(ed)).toMatch(new RegExp(`^${command === "rename-file" ? "Rename" : "Copy"} `));
  feed(ed, onto());
}

describe("#387 — the predicate names the three protected trees (the commands are not driven on two of them)", () => {
  test("guard: / and the working folder are protected; a plain folder is not", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(require-module editor/commands/file-ops)`);
    expect(truthy(ed, '(file-ops-destructive-p "/")')).toBe(true);
    expect(truthy(ed, "(file-ops-destructive-p (process-cwd))")).toBe(true);
    expect(truthy(ed, `(file-ops-destructive-p "${home}")`)).toBe(true);
    expect(truthy(ed, `(file-ops-destructive-p "${vault}/plain")`)).toBe(false);
  });

  test("red first: the predicate says WHICH of the three a protected path is — the root folder, the home folder, the working folder — and nothing for an ordinary one", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(require-module editor/commands/file-ops)`);
    expect(str(ed, '(file-ops-protected-name "/")')).toBe("the root folder");
    expect(str(ed, `(file-ops-protected-name "${home}")`)).toBe("the home folder");
    expect(str(ed, "(file-ops-protected-name (process-cwd))")).toBe("the working folder");
    expect(str(ed, `(file-ops-protected-name "${a}/link-inside/..")`)).toBe("the home folder");
    expect(str(ed, `(file-ops-protected-name "${vault}/plain")`)).toBe(str(ed, "nil"));
  });
});

describe("#387 — rename-file: the home folder as the source asks first", () => {
  test("red first: the warning names the folder and what will happen, and nothing has moved while it is shown", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    // The question is open: the editor is still in the minibuffer, and the home folder is whole.
    expect(mode(ed)).toBe("mx");
    const question = prompt(ed);
    expect(question).toMatch(/[Ww]arning/);
    expect(question).toContain(home);
    expect(question).toContain("home folder");
    expect(question).toMatch(/[Rr]ename/);
    expect(question).toContain(onto());
    expect(question).toContain("Type yes to confirm");
    expect(homeIsWhole()).toBe(true);
    expect(existsSync(onto())).toBe(false);
    escapePrompt(ed);
  });

  test("Enter on the empty input cancels: nothing has moved", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    feed(ed, "");
    expect(status(ed)).toContain("Cancelled");
    expect(homeIsWhole()).toBe(true);
    expect(existsSync(onto())).toBe(false);
  });

  for (const answer of ["no", "y", "YES", "Yes", " yes", "yes please"]) {
    test(`red first: "${answer}" cancels — only the exact word yes carries it out`, async () => {
      const ed = await createStartedEditor("");
      await askedFor(ed, "rename-file", home);
      feed(ed, answer);
      expect(status(ed)).toContain("Cancelled");
      expect(homeIsWhole()).toBe(true);
      expect(existsSync(onto())).toBe(false);
    });
  }

  test("red first: yes moves the home folder to the destination the warning named", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    feed(ed, "yes");
    expect(status(ed)).toContain("Renamed");
    expect(existsSync(home)).toBe(false);
    expect(readFileSync(`${onto()}/marker.txt`, "utf8")).toBe("m\n");
    expect(existsSync(`${onto()}/sub/inner.txt`)).toBe(true);
  });

  test("red first: the question opens with an EMPTY input (the rule of #372)", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    expect(ed.getState().minibufferView?.input).toBe("");
    escapePrompt(ed);
  });

  test("red first: the source replaced while the question is open — refused, and the replacement is not moved", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    // Another folder now has the name of the home folder.
    renameSync(home, `${root}/moved-away`);
    mkdirSync(home);
    writeFileSync(`${home}/new.txt`, "new\n");
    feed(ed, "yes");
    expect(status(ed)).toMatch(/refused/);
    expect(status(ed)).toContain("changed");
    expect(readFileSync(`${home}/new.txt`, "utf8")).toBe("new\n");
    expect(readFileSync(`${root}/moved-away/marker.txt`, "utf8")).toBe("m\n");
    expect(existsSync(onto())).toBe(false);
  });

  test("red first: the destination taken while the question is open — refused", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", home);
    mkdirSync(onto());
    feed(ed, "yes");
    expect(status(ed)).toMatch(/destination exists/);
    expect(homeIsWhole()).toBe(true);
  });

  test("guard: a plain file does not ask — it is renamed at once", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", `${vault}/plain/f.txt`);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toContain("Renamed");
    expect(readFileSync(onto(), "utf8")).toBe("f\n");
  });

  test("guard: an ordinary folder does not ask — it is renamed at once", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", `${vault}/plain`);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toContain("Renamed");
    expect(existsSync(`${onto()}/f.txt`)).toBe(true);
  });

  test("guard: a destination that is taken refuses without asking", async () => {
    const ed = await createStartedEditor("");
    mkdirSync(onto());
    await askedFor(ed, "rename-file", home);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toMatch(/destination exists/);
    expect(homeIsWhole()).toBe(true);
  });

  test("guard: a source that is not there refuses without asking", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", `${vault}/no-such-folder`);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toMatch(/no such file/);
  });

  test("red first: the home folder named through a LINK asks too (the link itself names it)", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", `${a}/link-home`);
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toContain("home folder");
    expect(prompt(ed)).toContain(`${a}/link-home`);
    // What `yes` moves is the LINK — the entry the warning named — never the folder it leads to.
    feed(ed, "yes");
    expect(status(ed)).toContain("Renamed");
    expect(existsSync(`${a}/link-home`)).toBe(false);
    expect(homeIsWhole()).toBe(true);
  });

  test("red first: the home folder named through a link and `..` asks too", async () => {
    const ed = await createStartedEditor("");
    const source = `${a}/link-inside/..`;
    await askedFor(ed, "rename-file", source);
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toContain("home folder");
    feed(ed, "");
    expect(status(ed)).toContain("Cancelled");
    expect(homeIsWhole()).toBe(true);
  });

  test("red first: through the first prompt, ~ names the home folder and asks", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "rename-file", "~");
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toContain("home folder");
    feed(ed, "");
    expect(homeIsWhole()).toBe(true);
  });
});

describe("#387 — copy-file: the home folder as the source asks first", () => {
  test("red first: the warning names the folder and says COPY, and nothing is asked of the disk while it is shown", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "copy-file", home);
    expect(mode(ed)).toBe("mx");
    const question = prompt(ed);
    expect(question).toMatch(/[Ww]arning/);
    expect(question).toContain(home);
    expect(question).toContain("home folder");
    expect(question).toMatch(/[Cc]opy/);
    expect(question).toContain(onto());
    expect(homeIsWhole()).toBe(true);
    expect(existsSync(onto())).toBe(false);
    escapePrompt(ed);
  });

  test("Enter on the empty input cancels: nothing is copied", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "copy-file", home);
    feed(ed, "");
    expect(status(ed)).toContain("Cancelled");
    expect(homeIsWhole()).toBe(true);
    expect(existsSync(onto())).toBe(false);
  });

  test("red first: yes is answered — the copy is made, or the command says that it could not be; it is not a cancel", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "copy-file", home);
    feed(ed, "yes");
    expect(status(ed)).not.toContain("Cancelled");
    // (A folder can be copied as a tree only with #369; until then the command says so.)
    expect(["Copied", "failed to copy"].some((word) => status(ed).includes(word))).toBe(true);
    expect(homeIsWhole()).toBe(true);
  });

  test("guard: a plain file does not ask — it is copied at once", async () => {
    const ed = await createStartedEditor("");
    await askedFor(ed, "copy-file", `${vault}/plain/f.txt`);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toContain("Copied");
    expect(readFileSync(onto(), "utf8")).toBe("f\n");
  });
});

describe("#387 — in dired, R on a protected folder asks, and nothing says done before the answer", () => {
  test("red first: the question opens, the listing does not say done; yes moves the folder and the listing shows it", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(require-module editor/commands/dired)`);
    executeTlisp(ed, `(dired "${root}")`);
    expect(str(ed, "(buffer-current)")).toBe("*Dired*");
    expect(rowOf(ed, "home")).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "home")} 0)`);
    await ed.handleKey("R");
    feed(ed, onto());
    // The question is open, nothing has moved, and dired has not said "done".
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toContain("home folder");
    expect(homeIsWhole()).toBe(true);
    expect(status(ed)).not.toMatch(/done/);
    feed(ed, "yes");
    expect(status(ed)).toContain("Renamed");
    expect(existsSync(home)).toBe(false);
    expect(existsSync(`${onto()}/marker.txt`)).toBe(true);
    // The listing was refreshed after the move: the entry is gone from it.
    expect(readdirSync(root).includes("home")).toBe(false);
    expect(rowOf(ed, "home")).toBe(-1);
  });

  test("red first: C on a protected folder asks too, and nothing says done before the answer; Enter cancels", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(require-module editor/commands/dired)`);
    executeTlisp(ed, `(dired "${root}")`);
    expect(rowOf(ed, "home")).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "home")} 0)`);
    await ed.handleKey("C");
    feed(ed, onto());
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toMatch(/[Ww]arning/);
    expect(prompt(ed)).toMatch(/[Cc]opy/);
    expect(status(ed)).not.toMatch(/done/);
    feed(ed, "");
    expect(status(ed)).toContain("Cancelled");
    expect(homeIsWhole()).toBe(true);
    expect(existsSync(onto())).toBe(false);
  });

  test("Enter on the empty input cancels in dired too: nothing has moved", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(require-module editor/commands/dired)`);
    executeTlisp(ed, `(dired "${root}")`);
    expect(rowOf(ed, "home")).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${rowOf(ed, "home")} 0)`);
    await ed.handleKey("R");
    feed(ed, onto());
    feed(ed, "");
    expect(status(ed)).toContain("Cancelled");
    expect(homeIsWhole()).toBe(true);
  });
});
