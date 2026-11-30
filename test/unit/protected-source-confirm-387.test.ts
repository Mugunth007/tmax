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
 *   - Nothing here ever asks the editor to rename or copy `/` or the real
 *     working folder with a primitive that can reach the disk — not even
 *     to see a test fail: a red run would move them. The commands are
 *     driven on stand-ins: the private HOME, and (round 7) a PRIVATE
 *     folder the file makes and makes the process's working folder for
 *     the length of one row.
 *   - `/` is driven in ONE form only, by the owner's decision of
 *     2026-11-30 (a comment on #387): "Stubbed only" — BOTH file
 *     primitives of that editor are replaced by stubs that record the
 *     call and do nothing, and a probe proves first that the stubs are in
 *     place. Nothing touches the disk. This is an exception to the rule
 *     never to drive a destructive operation on `/`, and only in this
 *     form (round 8; until then the PREDICATE alone was asked for `/`).
 *     Through the prompts a typed `/` never reaches the command as `/`
 *     (the completion selects the first entry under it), so `/` is a
 *     source by code only.
 *   - Paths with `..` are built by joining strings, never with path.join
 *     (path.join folds `..` by hand — the mistake of #376).
 *
 *   Each title says whether the test was red before the fix ("red first")
 *   or was written as a guard for what already worked ("guard").
 *
 *   ROUND 2 (the coach's four classes, GRADE/387/COACH-1.md). From "the
 *   outcome contract" on, a row proves the WORK, not a message: the
 *   filesystem primitive of that test's editor is replaced by a spy that
 *   writes every call with its operands (spyPrimitive), so a status text
 *   two paths can print is no longer evidence. A row of round 2 says
 *   which it is: "red first (round 2)" fails on 6e0a71b4 (the code of round
 *   1 — GRADE/387/evidence/6-red-first-round-2-on-6e0a71b4.log); "red
 *   first (round 3)" fails on bafa0b89 (the code of round 2 —
 *   GRADE/387/evidence/12-red-first-round-3-on-bafa0b89.log); "red
 *   first (round 4)" fails on dd4debc1 (the code of round 3 —
 *   GRADE/387/evidence/15-red-first-round-4-on-dd4debc1.log); "guard"
 *   passes on all three and holds a protection that already worked. The
 *   two rows of round 7 ("red first", no round) are red on main
 *   (61263b09 — GRADE/387/evidence/27-the-file-on-main-61263b09.log).
 */

import { describe, test, expect, beforeAll, beforeEach, afterAll } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { Either } from "../../src/utils/task-either.ts";
import type { TLispFunction } from "../../src/tlisp/types.ts";
import { createValidationError } from "../../src/error/types.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const truthy = (ed: Editor, form: string): boolean => str(ed, form) === "true";
const isNil = (ed: Editor, form: string): boolean => str(ed, form) === str(ed, "nil");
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
  // Where the rows of round 2 put a folder they moved aside: gone before each test.
  for (const aside of ["moved-away", "referent-moved-away"]) rmSync(`${root}/${aside}`, { recursive: true, force: true });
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

describe("#387 — the predicate names the three protected trees (`/` is never driven)", () => {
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
    test(`red first: "${answer}" cancels; the home folder remains and the destination is absent`, async () => {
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
  test("red first: the warning names the folder and says COPY, and the disk is unchanged while it is shown", async () => {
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

  test("red first: yes is answered — the status line says the copy was made or that it could not be; it does not say Cancelled", async () => {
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

describe("#387 — in dired, R on a protected folder asks, and the status line does not say done before the answer", () => {
  test("red first: the question opens, the status line does not say done; yes moves the folder and the listing shows it", async () => {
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

  test("red first: C on a protected folder asks too, and the status line does not say done before the answer; Enter cancels", async () => {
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

// ══ ROUND 2 — the four classes of the coach (GRADE/387/COACH-1.md) ═════════
//
// From here on a row proves the WORK, not a message. The filesystem
// primitive of the test's own editor is replaced by a spy that writes every
// call with its operands into a log and answers without touching the disk;
// the rows that must see the disk (a file still there, a folder whole) look
// at the disk as well. A status text is asserted only next to the log.

/** What the editor DID while a row ran: one entry per call of a spied primitive. */
type Log = string[];

/** Replace the primitive NAME in THIS editor by a spy (#387, round 2). Every call is
 * written into LOG as `name[operand, …]`; the spy answers true and never touches the
 * disk — or, with FAIL, signals that error. The editor is the test's own, so nothing is
 * left behind. */
function spyPrimitive(ed: Editor, name: "file-rename" | "file-copy" | "file-remove" | "file-rmdir", log: Log, fail?: string): void {
  const primitive = ed.getInterpreter().builtinsEnv.lookup(name);
  if (!primitive || primitive.type !== "function") throw new Error(`no primitive ${name}`);
  ed.getInterpreter().defineBuiltin(name, (args) => {
    log.push(`${name}[${args.map((a) => String(a.value)).join(", ")}]`);
    // With FAIL the primitive signals an error, as a real one can.
    return fail === undefined ? Either.right({ type: "boolean", value: true }) : Either.left(createValidationError("FormatError", fail));
  });
}

/** Count the refreshes of the dired listing of DIR. Each rendering of the listing names
 * the folder it rendered as the buffer's file (dired-render → set-buffer-filename),
 * once per rendering; nothing else does so while a rename or a copy is under way. (The
 * folder read is no marker: a prompt's completion reads the listed folder too.) The
 * real primitive still answers. */
function spyRefresh(ed: Editor, dir: string, log: Log): void {
  const found = ed.getInterpreter().builtinsEnv.lookup("set-buffer-filename");
  if (!found || found.type !== "function") throw new Error("no primitive set-buffer-filename");
  const original = found as TLispFunction;
  const listed = realpathSync(dir);
  ed.getInterpreter().defineBuiltin("set-buffer-filename", (args, context) => {
    if (String(args[0]?.value) === listed) log.push("refresh");
    return original.value(args, context);
  });
}

/** Record every call of the primitive NAME of THIS editor and let the real one run: the
 * call is in LOG as `name[operand, …]`, and what the real primitive does or answers is
 * unchanged. */
function spyCall(ed: Editor, name: "file-rename" | "file-copy", log: Log): void {
  const found = ed.getInterpreter().builtinsEnv.lookup(name);
  if (!found || found.type !== "function") throw new Error(`no primitive ${name}`);
  const real = found as TLispFunction;
  ed.getInterpreter().defineBuiltin(name, (args, context) => {
    log.push(`${name}[${args.map((a) => String(a.value)).join(", ")}]`);
    return real.value(args, context);
  });
}

/** A follow-up for the warning of #387: counts its calls in `zz-after`. */
const AFTER = "(lambda () (setq zz-after (+ zz-after 1)))";
const followUps = (ed: Editor): number => Number(str(ed, "zz-after"));

/** Open the warning of #387 the way code and dired do — no prompts before it. */
function warn(ed: Editor, verb: "rename" | "copy", source: string, after?: string): void {
  executeTlisp(ed, `(funcall "${verb}-file-do" ${JSON.stringify(source)} ${JSON.stringify(onto())}${after ? ` ${after}` : ""})`);
  expect(mode(ed), "the warning is open").toBe("mx");
}

/** Replace the folder the link leads to by a new, empty folder of the same name; the
 * link itself is untouched. Answers where the old folder was put. */
function replaceReferent(link: string): string {
  const referent = realpathSync(link);
  const moved = `${root}/referent-moved-away`;
  renameSync(referent, moved);
  mkdirSync(referent);
  return moved;
}

describe("#387 round 2 — yes does only what the warning named: the folder the source NAMES is checked too", () => {
  test("red first (round 2): copy — the folder the link leads to is replaced while the warning is open; yes makes NO copy call", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-copy", log);
    const link = `${a}/link-home`;
    warn(ed, "copy", link);
    replaceReferent(link);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(existsSync(onto())).toBe(false);
    expect(status(ed)).toMatch(/refused/);
    expect(status(ed)).toContain("changed");
  });

  test("red first (round 2): rename — the folder the link leads to is replaced while the warning is open; yes makes NO rename call", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    const link = `${a}/link-home`;
    warn(ed, "rename", link);
    const moved = replaceReferent(link);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
    expect(status(ed)).toContain("changed");
    // The link is where it was, and leads to the new folder; the old one is where it was put.
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(home);
    expect(existsSync(`${moved}/marker.txt`)).toBe(true);
  });

  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";

    test(`guard: ${verb} — the source entry replaced while the warning is open; yes makes no ${primitive} call`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      warn(ed, verb, home);
      renameSync(home, `${root}/moved-away`);
      mkdirSync(home);
      feed(ed, "yes");
      expect(log).toEqual([]);
      expect(existsSync(onto())).toBe(false);
      expect(readFileSync(`${root}/moved-away/marker.txt`, "utf8")).toBe("m\n");
    });

    for (const [what, makeTaken] of [
      ["a folder", () => mkdirSync(onto())],
      ["a dangling link", () => symlinkSync(`${vault}/leads-nowhere`, onto())],
    ] as const) {
      test(`guard: ${verb} — the destination taken by ${what} while the warning is open; yes makes no ${primitive} call and leaves it`, async () => {
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        const log: Log = [];
        spyPrimitive(ed, primitive, log);
        warn(ed, verb, home);
        makeTaken();
        feed(ed, "yes");
        expect(log).toEqual([]);
        expect(status(ed)).toMatch(/destination exists/);
        expect(lstatSync(onto()).isSymbolicLink()).toBe(what === "a dangling link");
        expect(homeIsWhole()).toBe(true);
      });
    }

    test(`guard: ${verb} — an unchanged source and destination: yes makes exactly ONE ${primitive} call, with the operands the warning named`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      const source = home;
      warn(ed, verb, source);
      expect(log).toEqual([]);
      feed(ed, "yes");
      expect(log).toEqual([`${primitive}[${source}, ${onto()}]`]);
    });

    test(`guard: ${verb} — the LINK replaced by a new link to the same folder while the warning is open: yes makes no ${primitive} call`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      const link = `${a}/link-home`;
      warn(ed, verb, link);
      // A new entry of the same name, leading to the same folder: what the source
      // denotes did not change — the entry it is did.
      rmSync(link);
      symlinkSync(home, link);
      feed(ed, "yes");
      expect(log).toEqual([]);
      expect(status(ed)).toMatch(/refused/);
      expect(realpathSync(link)).toBe(home);
    });

    for (const answer of ["", "no", "y", "YES"]) {
      test(`guard: ${verb} — the answer "${answer}" makes no ${primitive} call`, async () => {
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        const log: Log = [];
        spyPrimitive(ed, primitive, log);
        warn(ed, verb, home);
        feed(ed, answer);
        expect(log).toEqual([]);
        expect(status(ed)).toBe("Cancelled");
      });
    }
  }
});

// The three confirmations of the file-ops module, each opened the way a user reaches it.
const CONFIRMS: readonly {
  handler: string;
  primitive: "file-rename" | "file-remove";
  open: (ed: Editor) => void;
  whole: () => boolean;
}[] = [
  {
    handler: "file-ops-protected-answer",
    primitive: "file-rename",
    open: (ed) => {
      executeTlisp(ed, "(defvar zz-after 0)");
      warn(ed, "rename", home, AFTER);
    },
    whole: homeIsWhole,
  },
  {
    handler: "delete-file-do",
    primitive: "file-remove",
    open: (ed) => executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`),
    whole: () => readFileSync(`${vault}/plain/f.txt`, "utf8") === "f\n",
  },
  {
    handler: "delete-directory-confirm-accept",
    primitive: "file-remove",
    open: (ed) => executeTlisp(ed, `(delete-directory "${vault}/plain")`),
    whole: () => existsSync(`${vault}/plain/f.txt`),
  },
];

/** The ways a question ends, or is left behind, without its answer being given, and
 * whether that ends the question. OBSERVED (and pinned by each row): Escape, C-g and
 * another command's prompt end it; a buffer change and a buffer kill leave it OPEN
 * (minibuffer-active stays true) — its real end is the Escape the row then presses. */
const ABANDONMENTS: readonly (readonly [string, (ed: Editor) => void, ends: boolean])[] = [
  ["Escape", (ed) => executeTlisp(ed, '(minibuffer-dispatch-key "Escape")'), true],
  ["C-g", (ed) => executeTlisp(ed, '(minibuffer-dispatch-key "C-g")'), true],
  ["another command's prompt", (ed) => executeTlisp(ed, '(funcall "mkdir")'), true],
  ["the buffer changing", (ed) => executeTlisp(ed, '(switch-to-buffer "*scratch*")'), false],
  ["the buffer being killed", (ed) => executeTlisp(ed, "(buffer-kill (buffer-current))"), false],
];

describe("#387 round 2 — an answer handler works only for its own question: three handlers, five ways a question ends or is left, a call by hand while it is open", () => {
  for (const { handler, primitive, open, whole } of CONFIRMS) {
    for (const [how, abandon, ends] of ABANDONMENTS) {
      test(`red first (round 2): ${handler} — after ${how}: the handler called by hand with yes makes no primitive call, calls no follow-up, and the file or folder is whole`, async () => {
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        executeTlisp(ed, "(defvar zz-after 0)");
        const log: Log = [];
        spyPrimitive(ed, primitive, log);
        open(ed);
        expect(mode(ed)).toBe("mx");
        const id = str(ed, "(file-ops-open-question)");
        expect(isNil(ed, "(file-ops-open-question)")).toBe(false);
        abandon(ed);
        // Escape, C-g and another command's prompt end the question; a buffer change or
        // kill leaves it open. What the row holds either way: no Enter was pressed on it,
        // so its handler has nothing to consume.
        expect(ends ? isNil(ed, "(file-ops-open-question)") : str(ed, "(file-ops-open-question)") === id).toBe(true);
        executeTlisp(ed, `(funcall "${handler}" "yes")`);
        expect(log).toEqual([]);
        expect(followUps(ed)).toBe(0);
        expect(status(ed)).toMatch(/refused/);
        expect(whole()).toBe(true);
        // The question still open (if it is) is now abandoned for real: still nothing.
        escapePrompt(ed);
        expect(isNil(ed, "(file-ops-open-question)")).toBe(true);
        executeTlisp(ed, `(funcall "${handler}" "yes")`);
        expect(log).toEqual([]);
        expect(followUps(ed)).toBe(0);
        expect(whole()).toBe(true);
      });
    }

    test(`red first (round 2): ${handler} — called by hand with yes while its question is OPEN: no primitive call; Enter on that question: one call`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      open(ed);
      executeTlisp(ed, `(funcall "${handler}" "yes")`);
      expect(log).toEqual([]);
      expect(status(ed)).toMatch(/refused/);
      // The question is still open, and still the same one.
      expect(mode(ed)).toBe("mx");
      executeTlisp(ed, '(minibuffer-set-input "yes")');
      executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
      expect(log.length).toBe(1);
      expect(log[0]).toMatch(new RegExp(`^${primitive}\\[`));
      if (handler === "file-ops-protected-answer") {
        expect(log).toEqual([`file-rename[${home}, ${onto()}]`]);
        expect(followUps(ed)).toBe(1);
      }
      // Answered once: replaying the answer does nothing more.
      executeTlisp(ed, `(funcall "${handler}" "yes")`);
      expect(log.length).toBe(1);
      expect(isNil(ed, "(file-ops-open-question)")).toBe(true);
    });
  }

  test("guard: a quit typed at the minibuffer reaches the editor as the quit signal", async () => {
    const ed = await createStartedEditor("");
    await ed.handleKey(" ");
    await ed.handleKey(";");
    expect(mode(ed)).toBe("mx");
    for (const ch of "editor-quit") await ed.handleKey(ch);
    // (BUG-83: the signal must not be swallowed — nor caught and re-raised as another error.)
    await expect(ed.handleKey("Enter")).rejects.toThrow("EDITOR_QUIT_SIGNAL");
  });

  test("red first (round 2): delete-file — after ANOTHER prompt's accept function failed: the handler called by hand with yes makes no primitive call, and the status line says refused", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-remove", log);
    // A prompt whose accept function is the quit signal: it fails, and the dispatch is over.
    executeTlisp(ed, '(read-from-minibuffer "quit: " "" "file-ops-history" "editor-quit")');
    expect(mode(ed)).toBe("mx");
    executeTlisp(ed, '(minibuffer-set-input "go")');
    expect(() => executeTlisp(ed, '(minibuffer-dispatch-key "Enter")')).toThrow();
    expect(log).toEqual([]);
    executeTlisp(ed, '(funcall "delete-file-do" "yes")');
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
  });

  test("red first (round 2): delete-file — the work FAILED after the question was taken; the handler called by hand with yes afterwards does nothing", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-remove", log, "the disk said no");
    executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`);
    expect(mode(ed)).toBe("mx");
    expect(() => feed(ed, "yes")).toThrow();
    expect(log.length).toBe(1);
    // The question was answered and its work failed: nothing of it is left to act on.
    expect(isNil(ed, "(file-ops-open-question)")).toBe(true);
    executeTlisp(ed, '(funcall "delete-file-do" "yes")');
    expect(log.length).toBe(1);
    expect(status(ed)).toMatch(/refused/);
    expect(readFileSync(`${vault}/plain/f.txt`, "utf8")).toBe("f\n");
  });

  test("red first (round 2): a cancelled warning cannot consume the one that replaced it — that one acts once, on its own operands", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    // Question A: the home folder through a link. Cancelled.
    warn(ed, "rename", `${a}/link-home`);
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    // Question B: the home folder itself.
    executeTlisp(ed, "(defvar zz-after 0)");
    warn(ed, "rename", home, AFTER);
    const id = str(ed, "(file-ops-open-question)");
    expect(isNil(ed, "(file-ops-open-question)")).toBe(false);
    executeTlisp(ed, '(funcall "file-ops-protected-answer" "yes")');
    expect(log).toEqual([]);
    expect(str(ed, "(file-ops-open-question)")).toBe(id);
    feed(ed, "yes");
    expect(log).toEqual([`file-rename[${home}, ${onto()}]`]);
    expect(followUps(ed)).toBe(1);
    executeTlisp(ed, '(funcall "file-ops-protected-answer" "yes")');
    expect(log.length).toBe(1);
    expect(followUps(ed)).toBe(1);
  });

  test("red first (round 2): two warnings in a row have two identities, and a follow-up belongs to one question", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    executeTlisp(ed, "(defvar zz-after 0)");
    warn(ed, "rename", home, AFTER);
    const first = str(ed, "(file-ops-open-question)");
    // Replaced by a warning with no follow-up.
    warn(ed, "rename", `${a}/link-inside/..`);
    const second = str(ed, "(file-ops-open-question)");
    expect(second).not.toBe(first);
    expect(prompt(ed)).toContain(`${a}/link-inside/..`);
    feed(ed, "yes");
    // What ran is the second warning's own entry — and the first warning's follow-up did not.
    expect(log).toEqual([`file-rename[${a}/link-inside/.., ${onto()}]`]);
    expect(followUps(ed)).toBe(0);
    expect(homeIsWhole()).toBe(true);
  });
});

describe("#387 round 2 — what the command answers: asked, ran, or refused", () => {
  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";
    const command = `${verb}-file`;
    const call = (ed: Editor, source: string, dest: string): string => `(funcall "${verb}-file-do" ${JSON.stringify(source)} ${JSON.stringify(dest)})`;

    test(`red first (round 2): ${command} answers ASKED while the question is open — with what the status line is told`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const res = call(ed, home, onto());
      expect(str(ed, `(funcall "file-ops-outcome" ${res})`)).toBe("file-ops-asked");
      expect(str(ed, `(funcall "file-ops-said" ${res})`)).toBe(`${command}: waiting for a confirmation`);
      expect(status(ed)).toBe(`${command}: waiting for a confirmation`);
      expect(mode(ed)).toBe("mx");
    });

    test(`red first (round 2): ${command} answers RAN when it did the work — the work is real, and the disk shows it`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const res = call(ed, `${vault}/plain/f.txt`, onto());
      expect(str(ed, `(funcall "file-ops-outcome" ${res})`)).toBe("file-ops-ran");
      expect(str(ed, `(funcall "file-ops-said" ${res})`)).toBe(status(ed));
      expect(readFileSync(onto(), "utf8")).toBe("f\n");
      expect(mode(ed)).not.toBe("mx");
    });

    test(`red first (round 2): ${command} answers REFUSED and does nothing when the destination is taken`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      mkdirSync(onto());
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      const res = call(ed, `${vault}/plain/f.txt`, onto());
      expect(str(ed, `(funcall "file-ops-outcome" ${res})`)).toBe("file-ops-refused");
      expect(str(ed, `(funcall "file-ops-said" ${res})`)).toMatch(/destination exists/);
      expect(log).toEqual([]);
    });

    test(`red first (round 2): ${command} answers RAN when the REAL primitive was called and failed — one call, the failure said, and the source where it was`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      // A destination whose folder is not there: the command is not refused (the name is
      // free), the primitive fails.
      const log: Log = [];
      spyCall(ed, primitive, log);
      const source = `${vault}/plain/f.txt`;
      const res = call(ed, source, `${vault}/no-such-folder/x`);
      expect(str(ed, `(funcall "file-ops-outcome" ${res})`)).toBe("file-ops-ran");
      // The real primitive was called once, with the two operands given.
      expect(log).toEqual([`${primitive}[${source}, ${vault}/no-such-folder/x]`]);
      expect(str(ed, `(funcall "file-ops-said" ${res})`)).toMatch(new RegExp(`failed to ${verb}`));
      expect(status(ed)).toBe(str(ed, `(funcall "file-ops-said" ${res})`));
      expect(readFileSync(`${vault}/plain/f.txt`, "utf8")).toBe("f\n");
      expect(existsSync(`${vault}/no-such-folder`)).toBe(false);
    });
  }

  test("red first (round 2): an outcome is read only from an outcome — each of the ten other shapes listed answers nil, and nothing throws", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    // Every wrong shape of the answer: no list, a list of the wrong kind, a list too short, a name that is not one of the three.
    for (const wrong of ["nil", "t", "1", '"file-ops-ran"', "(list)", "(list 1)", '(list "file-ops-ran")', '(list "file-ops-ran" 1)', '(list "file-ops-done" "x")', '(list nil "x")']) {
      expect(isNil(ed, `(funcall "file-ops-outcome" ${wrong})`), wrong).toBe(true);
      // What was not an outcome is said back as it is.
      expect(str(ed, `(funcall "file-ops-said" ${wrong})`), wrong).toBe(str(ed, wrong));
    }
    expect(str(ed, '(funcall "file-ops-outcome" (list "file-ops-asked" "a"))')).toBe("file-ops-asked");
    expect(str(ed, '(funcall "file-ops-outcome" (list "file-ops-refused" "a"))')).toBe("file-ops-refused");
  });
});

/** Open dired on DIR with the cursor on the entry NAME. */
async function diredOn(ed: Editor, dir: string, entry: string): Promise<void> {
  executeTlisp(ed, `(require-module editor/commands/dired)`);
  executeTlisp(ed, `(dired "${dir}")`);
  expect(str(ed, "(buffer-current)")).toBe("*Dired*");
  const row = rowOf(ed, entry);
  expect(row).toBeGreaterThan(0);
  executeTlisp(ed, `(cursor-move ${row} 0)`);
}

describe("#387 round 2 — in dired: a refresh after a confirmed rename or copy and after an immediate rename; none while a question is open, after a cancel or after a refusal", () => {
  test("red first (round 2): R on a protected folder — no refresh while the question is open, none after a cancel", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, root, "home");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, root, log);
    spyPrimitive(ed, "file-rename", log);
    await ed.handleKey("R");
    feed(ed, onto());
    expect(prompt(ed)).toContain("home folder");
    expect(status(ed)).toBe("rename-file: waiting for a confirmation");
    expect(log).toEqual([]);
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    expect(log).toEqual([]);
    // (Observed: a prompt cancelled with Escape says nothing — as every prompt — so the
    // status line keeps its last note; what matters is that nothing says done.)
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).not.toMatch(/done/);
    expect(homeIsWhole()).toBe(true);
  });

  test("red first (round 2): R on a protected folder — yes: one rename call, then exactly one refresh", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, root, "home");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, root, log);
    spyPrimitive(ed, "file-rename", log);
    await ed.handleKey("R");
    feed(ed, onto());
    feed(ed, "yes");
    expect(log).toEqual([`file-rename[${home}, ${onto()}]`, "refresh"]);
    expect(status(ed)).toMatch(/^Renamed /);
  });

  for (const [what, change] of [
    ["the source is replaced", () => { renameSync(home, `${root}/moved-away`); mkdirSync(home); }],
    ["the destination is taken", () => mkdirSync(onto())],
  ] as const) {
    test(`red first (round 2): R on a protected folder — yes after ${what} while the question was open: no work, no refresh`, async () => {
      const ed = await createStartedEditor("");
      const log: Log = [];
      await diredOn(ed, root, "home");
      // The spies watch from after the listing is first shown.
      spyRefresh(ed, root, log);
      spyPrimitive(ed, "file-rename", log);
      await ed.handleKey("R");
      feed(ed, onto());
      change();
      feed(ed, "yes");
      expect(log).toEqual([]);
      expect(status(ed)).toMatch(/refused|destination exists/);
    });
  }

  test("red first (round 2): C on a protected folder — yes: one copy call, then exactly one refresh", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, root, "home");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, root, log);
    spyPrimitive(ed, "file-copy", log);
    await ed.handleKey("C");
    feed(ed, onto());
    feed(ed, "yes");
    expect(log).toEqual([`file-copy[${home}, ${onto()}]`, "refresh"]);
  });

  test("red first (round 2): R on a LINK to the protected folder — what the link leads to is replaced while the warning is open; yes: no work, no refresh", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, a, "link-home");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, a, log);
    spyPrimitive(ed, "file-rename", log);
    await ed.handleKey("R");
    feed(ed, `${vault}/the-link`);
    expect(prompt(ed)).toContain("home folder");
    replaceReferent(`${a}/link-home`);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
    expect(lstatSync(`${a}/link-home`).isSymbolicLink()).toBe(true);
  });

  test("guard: C on a LINK to the protected folder — what the link leads to is replaced before the destination is answered: dired refuses, nothing is asked, no work, no refresh", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, a, "link-home");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, a, log);
    spyPrimitive(ed, "file-copy", log);
    await ed.handleKey("C");
    replaceReferent(`${a}/link-home`);
    feed(ed, `${vault}/the-link`);
    expect(mode(ed)).not.toBe("mx");
    expect(status(ed)).toMatch(/refused — the source changed/);
    expect(log).toEqual([]);
    expect(existsSync(`${vault}/the-link`)).toBe(false);
  });

  test("guard: R on an ordinary folder — the work and one refresh, at once", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, vault, "plain");
    // The spy watches from after the listing is first shown. (The rename is the real
    // one: the listing can show its effect.)
    spyRefresh(ed, vault, log);
    await ed.handleKey("R");
    feed(ed, `${vault}/renamed-plain`);
    expect(log).toEqual(["refresh"]);
    expect(status(ed)).toMatch(/^Renamed /);
    expect(rowOf(ed, "plain")).toBe(-1);
    expect(rowOf(ed, "renamed-plain")).toBeGreaterThan(0);
  });

  test("guard: R on an ordinary folder — a destination that is already taken: no work, no refresh", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, vault, "plain");
    // The spies watch from after the listing is first shown.
    spyRefresh(ed, vault, log);
    spyPrimitive(ed, "file-rename", log);
    await ed.handleKey("R");
    mkdirSync(`${vault}/taken`);
    feed(ed, `${vault}/taken`);
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused — destination exists/);
    expect(existsSync(`${vault}/plain/f.txt`)).toBe(true);
  });
});
/** A second destination, for a row whose first one was used. */
const onto2 = (): string => `${dest}/the-second`;

// ══ ROUND 3 — the two classes of the second coach (GRADE/387/COACH-2.md) ═══
//
// The session of an open question can be read and rewritten by any T-Lisp
// code (minibuffer-state-get / minibuffer-state-set): the first version of
// round 2 kept what a question promised there. From here on a row rewrites
// the session the way such code would (writeMark, copyMarks) and holds that
// `yes` does what the WARNING said — or refuses; never what the session says.

/** Rewrite one entry of the open question's session. VALUE is T-Lisp (a string in quotes). */
function writeMark(ed: Editor, name: string, value: string): void {
  executeTlisp(ed, `(minibuffer-state-set (hashmap-set (minibuffer-state-get) ${JSON.stringify(name)} ${value}))`);
}

/** Keep the session of the open question in `zz-session` (what code that wants to copy it would do). */
const keepSession = (ed: Editor): void => {
  executeTlisp(ed, "(defvar zz-session nil)");
  executeTlisp(ed, "(setq zz-session (minibuffer-state-get))");
};
/** Copy every entry a file-ops confirm of the first version of round 2 kept in a session, from `zz-session` into the open question. */
function copyMarks(ed: Editor): void {
  executeTlisp(ed, `(dolist (k (list "file-ops-question" "file-ops-handler" "file-ops-verb" "file-ops-source" "file-ops-entry" "file-ops-denoted" "file-ops-dest" "file-ops-path" "file-ops-kind"))
    (minibuffer-state-set (hashmap-set (minibuffer-state-get) k (hashmap-get zz-session k))))`);
}

/** Open a prompt by hand whose accept function is HANDLER (no command of the editor opened it). */
const handOpen = (ed: Editor, handler: string): void => {
  executeTlisp(ed, `(read-from-minibuffer "forged: " "" "file-ops-history" ${JSON.stringify(handler)})`);
  expect(mode(ed), "the hand-opened prompt is open").toBe("mx");
};

describe("#387 round 3 — yes does what the warning said when entries of the session are rewritten meanwhile", () => {
  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";
    const other = verb === "rename" ? "file-copy" : "file-rename";

    test(`red first (round 3): ${verb} — the destination rewritten in the session while the warning is open; yes acts on the destination the WARNING named`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      spyPrimitive(ed, other, log);
      executeTlisp(ed, "(defvar zz-after 0)");
      warn(ed, verb, home, AFTER);
      writeMark(ed, "file-ops-dest", `"${vault}/elsewhere"`);
      feed(ed, "yes");
      expect(log).toEqual([`${primitive}[${home}, ${onto()}]`]);
      expect(followUps(ed)).toBe(1);
      expect(status(ed)).toMatch(new RegExp(`^${verb === "rename" ? "Renamed" : "Copied"} `));
    });

    test(`red first (round 3): ${verb} — the verb rewritten in the session while the warning is open; yes runs the command the WARNING named`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      spyPrimitive(ed, other, log);
      warn(ed, verb, home);
      writeMark(ed, "file-ops-verb", `"${verb === "rename" ? "copy" : "rename"}"`);
      feed(ed, "yes");
      expect(log).toEqual([`${primitive}[${home}, ${onto()}]`]);
    });

    test(`red first (round 3): ${verb} — the source, both identities and the destination rewritten together, each matching the new source; yes acts on the source the WARNING named`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      spyPrimitive(ed, other, log);
      warn(ed, verb, home);
      // A coherent substitution: an ordinary folder, with its own two identities and its own destination.
      const standIn = `${vault}/plain`;
      writeMark(ed, "file-ops-source", `"${standIn}"`);
      writeMark(ed, "file-ops-entry", JSON.stringify(str(ed, `(file-entry-id "${standIn}")`)));
      writeMark(ed, "file-ops-denoted", JSON.stringify(str(ed, `(file-entry-id "${standIn}/.")`)));
      writeMark(ed, "file-ops-dest", `"${vault}/elsewhere"`);
      feed(ed, "yes");
      expect(log).toEqual([`${primitive}[${home}, ${onto()}]`]);
      expect(existsSync(`${vault}/plain/f.txt`)).toBe(true);
    });
  }

  test("red first (round 3): the source entry replaced and the new entry's identities written into the session; yes refuses and makes no call", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    warn(ed, "rename", home);
    renameSync(home, `${root}/moved-away`);
    mkdirSync(home);
    writeMark(ed, "file-ops-entry", JSON.stringify(str(ed, `(file-entry-id "${home}")`)));
    writeMark(ed, "file-ops-denoted", JSON.stringify(str(ed, `(file-entry-id "${home}/.")`)));
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
    expect(readFileSync(`${root}/moved-away/marker.txt`, "utf8")).toBe("m\n");
  });

  test("red first (round 3): the folder the link leads to replaced and its new identity written into the session; yes refuses and makes no call", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-copy", log);
    const link = `${a}/link-home`;
    warn(ed, "copy", link);
    replaceReferent(link);
    writeMark(ed, "file-ops-denoted", JSON.stringify(str(ed, `(file-entry-id "${link}/.")`)));
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
  });

  test("red first (round 3): the number of the opening rewritten in the session; yes still calls the question's own follow-up once", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    executeTlisp(ed, "(defvar zz-after 0)");
    warn(ed, "rename", home, AFTER);
    writeMark(ed, "file-ops-question", '"999"');
    feed(ed, "yes");
    expect(log).toEqual([`file-rename[${home}, ${onto()}]`]);
    expect(followUps(ed)).toBe(1);
  });
});

describe("#387 round 3 — a question opened by hand authorizes nothing; the six rewrites of a session the rows make change nothing", () => {
  test("red first (round 3): delete-file — the path rewritten in the session; yes calls file-remove with the file the QUESTION named", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    writeFileSync(`${vault}/other.txt`, "other\n");
    const log: Log = [];
    spyPrimitive(ed, "file-remove", log);
    executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`);
    expect(prompt(ed)).toContain(`${vault}/plain/f.txt`);
    writeMark(ed, "file-ops-path", `"${vault}/other.txt"`);
    feed(ed, "yes");
    expect(log).toEqual([`file-remove[${vault}/plain/f.txt]`]);
  });

  for (const [what, name, value] of [
    ["the kind", "file-ops-kind", "empty"],
    ["the path", "file-ops-path", "THE_A"],
  ] as const) {
    test(`red first (round 3): delete-directory — ${what} rewritten in the session; yes calls file-remove with the path and the way the QUESTION named`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      const log: Log = [];
      spyPrimitive(ed, "file-remove", log);
      spyPrimitive(ed, "file-rmdir", log);
      executeTlisp(ed, `(delete-directory "${vault}/plain")`);
      expect(prompt(ed)).toContain("Recursively delete");
      writeMark(ed, name, `"${value.replace("THE_A", `${vault}/a`)}"`);
      feed(ed, "yes");
      expect(log).toEqual([`file-remove[${vault}/plain, true]`]);
    });
  }

  test("red first (round 3): no question of the editor at all — a prompt opened by hand for a file-ops handler, with a path written into its session; yes: no primitive call, the status line says refused", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    writeFileSync(`${vault}/other.txt`, "other\n");
    const log: Log = [];
    spyPrimitive(ed, "file-remove", log);
    handOpen(ed, "delete-file-do");
    writeMark(ed, "file-ops-handler", '"delete-file-do"');
    writeMark(ed, "file-ops-question", '"1"');
    writeMark(ed, "file-ops-path", `"${vault}/other.txt"`);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(status(ed)).toMatch(/refused/);
  });

  test("red first (round 3): a cancelled warning's session copied onto a prompt opened by hand in its place; yes runs neither the work nor the follow-up", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    executeTlisp(ed, "(defvar zz-after 0)");
    warn(ed, "rename", home, AFTER);
    keepSession(ed);
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    handOpen(ed, "file-ops-protected-answer");
    copyMarks(ed);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(followUps(ed)).toBe(0);
    expect(homeIsWhole()).toBe(true);
  });

  test("red first (round 3): the accept function of a live warning rewritten to another file-ops handler, with a path for it; yes runs nothing", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    writeFileSync(`${vault}/other.txt`, "other\n");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    spyPrimitive(ed, "file-remove", log);
    warn(ed, "rename", home);
    executeTlisp(ed, '(minibuffer-state-set (hashmap-set (minibuffer-state-get) "accept-function" "delete-file-do"))');
    writeMark(ed, "file-ops-handler", '"delete-file-do"');
    writeMark(ed, "file-ops-path", `"${vault}/other.txt"`);
    feed(ed, "yes");
    expect(log).toEqual([]);
    expect(homeIsWhole()).toBe(true);
  });

  test("guard: the scope of the question — the work without a question is one call away for code (rename-file-run is exported)", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    executeTlisp(ed, `(funcall "rename-file-run" "${vault}/plain/f.txt" "${vault}/moved.txt")`);
    expect(log).toEqual([`file-rename[${vault}/plain/f.txt, ${vault}/moved.txt]`]);
    expect(mode(ed)).not.toBe("mx");
  });
});

describe("#387 round 3 — an outcome is a list of exactly two strings", () => {
  test("red first (round 3): a list with a third element is not an outcome — for the three outcome names and the four malformed lists below each", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    for (const tag of ["file-ops-asked", "file-ops-ran", "file-ops-refused"]) {
      expect(str(ed, `(funcall "file-ops-outcome" (list "${tag}" "said"))`)).toBe(tag);
      for (const wrong of [`(list "${tag}" "said" "extra")`, `(list "${tag}" "said" 1 2)`, `(list "${tag}" 1)`, `(list "${tag}")`]) {
        expect(isNil(ed, `(funcall "file-ops-outcome" ${wrong})`), wrong).toBe(true);
      }
    }
  });

  test("red first (round 3): dired-after-file-op — no refresh for each of the eleven values listed that are not outcomes, nor for asked or refused; one refresh for ran; the status line unchanged except that a bare string is said as it is", async () => {
    const ed = await createStartedEditor("");
    const log: Log = [];
    await diredOn(ed, root, "home");
    spyRefresh(ed, root, log);
    const before = status(ed);
    let said = before;
    for (const wrong of [`(list "file-ops-ran" "said" "extra")`, `(list "file-ops-ran" "said" 1 2)`, `(list "file-ops-ran" 1)`, `(list "file-ops-ran")`, `(list 1 "x")`, `(list "file-ops-done" "x")`, '"file-ops-ran"', "nil", "t", "5", "(list)"]) {
      executeTlisp(ed, `(funcall "dired-after-file-op" ${wrong})`);
      expect(log, wrong).toEqual([]);
      // A string that is not an outcome is said as it is (file-ops-said gives it back);
      // any other shape says nothing.
      if (wrong === '"file-ops-ran"') said = "file-ops-ran";
      expect(status(ed), wrong).toBe(said);
    }
    executeTlisp(ed, '(funcall "dired-after-file-op" (list "file-ops-refused" "not done"))');
    expect(log).toEqual([]);
    expect(status(ed)).toBe("not done");
    executeTlisp(ed, '(funcall "dired-after-file-op" (list "file-ops-asked" "waiting"))');
    expect(log).toEqual([]);
    executeTlisp(ed, '(funcall "dired-after-file-op" (list "file-ops-ran" "it ran"))');
    expect(log).toEqual(["refresh"]);
    expect(status(ed)).toBe("it ran");
  });
});

// ══ ROUND 4 — the class of the third coach (GRADE/387/COACH-3.md) ═════════
//
// The authority of an answer exists for the length of its accept call and
// no longer, on EVERY exit. The rows below end that call abnormally — the
// accept function replaced by one that signals an error or the editor's quit
// signal before the handler takes its number, a failure while the question is
// being closed — and then call the handler by hand. The interpreter form that
// makes it so, `unwind-protect`, has its own tests (test/unit/unwind-protect.test.ts).

/** Make the primitive NAME of this editor signal an error (FAIL), as a failing one does. */
function failPrimitive(ed: Editor, name: string, fail: string): void {
  ed.getInterpreter().defineBuiltin(name, () => Either.left(createValidationError("FormatError", fail)));
}

/** Replace the accept function of the open question by NAME (a function the minibuffer can call). */
const acceptBecomes = (ed: Editor, name: string): void => {
  executeTlisp(ed, `(minibuffer-state-set (hashmap-set (minibuffer-state-get) "accept-function" ${JSON.stringify(name)}))`);
};

/** The four confirms of the file-ops module, each opened the way a user reaches it. */
const FOUR: readonly {
  command: string;
  handler: string;
  primitive: "file-rename" | "file-copy" | "file-remove";
  verb?: "rename" | "copy";
  open: (ed: Editor) => void;
  whole: () => boolean;
}[] = [
  {
    command: "rename-file", handler: "file-ops-protected-answer", primitive: "file-rename", verb: "rename",
    open: (ed) => warn(ed, "rename", home, AFTER),
    whole: homeIsWhole,
  },
  {
    command: "copy-file", handler: "file-ops-protected-answer", primitive: "file-copy", verb: "copy",
    open: (ed) => warn(ed, "copy", home, AFTER),
    whole: homeIsWhole,
  },
  {
    command: "delete-file", handler: "delete-file-do", primitive: "file-remove",
    open: (ed) => executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`),
    whole: () => readFileSync(`${vault}/plain/f.txt`, "utf8") === "f\n",
  },
  {
    command: "delete-directory", handler: "delete-directory-confirm-accept", primitive: "file-remove",
    open: (ed) => executeTlisp(ed, `(delete-directory "${vault}/plain")`),
    whole: () => existsSync(`${vault}/plain/f.txt`),
  },
];

describe("#387 round 4 — the authority of an answer ends with its accept call — each exit the rows drive", () => {
  for (const { command, handler, primitive, open, whole } of FOUR) {
    test(`red first (round 4): ${command} — the accept function replaced by one that signals an error BEFORE the handler takes its number; Enter; the handler called by hand with yes makes no primitive call and calls no follow-up`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      executeTlisp(ed, "(defvar zz-after 0)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      open(ed);
      expect(mode(ed)).toBe("mx");
      // `error` is a primitive of the interpreter: called with what was typed, it signals that.
      acceptBecomes(ed, "error");
      executeTlisp(ed, '(minibuffer-set-input "the accept function failed")');
      // The error is observable, as it was signalled.
      expect(() => executeTlisp(ed, '(minibuffer-dispatch-key "Enter")')).toThrow(/the accept function failed/);
      executeTlisp(ed, `(funcall "${handler}" "yes")`);
      expect(log).toEqual([]);
      expect(followUps(ed)).toBe(0);
      expect(whole()).toBe(true);
      expect(isNil(ed, "(file-ops-open-question)")).toBe(true);
    });

    test(`red first (round 4): ${command} — a failure while the question is being CLOSED, after the number of the dispatch was set; the handler called by hand with yes makes no primitive call and calls no follow-up`, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      executeTlisp(ed, "(defvar zz-after 0)");
      const log: Log = [];
      spyPrimitive(ed, primitive, log);
      open(ed);
      expect(mode(ed)).toBe("mx");
      // The last thing closing a question does: put the cursor back.
      failPrimitive(ed, "editor-set-cursor-focus", "could not put the cursor back");
      expect(() => feed(ed, "")).toThrow(/could not put the cursor back/);
      executeTlisp(ed, `(funcall "${handler}" "yes")`);
      expect(log).toEqual([]);
      expect(followUps(ed)).toBe(0);
      expect(whole()).toBe(true);
    });
  }

  test("guard: the number of a dispatch is handed out once — a second take in the same dispatch gets nothing", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`);
    const taken: unknown[] = [];
    // An accept function that takes the number of the dispatch twice, while the dispatch lasts.
    ed.getInterpreter().defineBuiltin("zz-take-twice", () => {
      taken.push(
        (executeTlisp(ed, "(minibuffer-take-answer)") as { value: unknown }).value,
        (executeTlisp(ed, "(minibuffer-take-answer)") as { value: unknown }).value,
      );
      return Either.right({ type: "nil", value: null });
    });
    acceptBecomes(ed, "zz-take-twice");
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(taken[0]).toEqual(expect.any(Number));
    expect(taken[1]).toBeNull();
    expect(mode(ed)).not.toBe("mx");
  });

  test("guard: rename-file — the question answered with no during the dispatch, then the handler called by hand with yes: nothing, either time", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    executeTlisp(ed, "(defvar zz-after 0)");
    const log: Log = [];
    spyPrimitive(ed, "file-rename", log);
    warn(ed, "rename", home, AFTER);
    feed(ed, "no");
    expect(status(ed)).toBe("Cancelled");
    expect(log).toEqual([]);
    executeTlisp(ed, '(funcall "file-ops-protected-answer" "yes")');
    expect(log).toEqual([]);
    expect(followUps(ed)).toBe(0);
    expect(homeIsWhole()).toBe(true);
  });

  test("guard: delete-file — the accept function replaced by a function that OPENS another prompt and returns; the handler called by hand does nothing, and the new prompt is alive", async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/file-ops)");
    const log: Log = [];
    spyPrimitive(ed, "file-remove", log);
    spyPrimitive(ed, "file-rename", log);
    executeTlisp(ed, `(delete-file "${vault}/plain/f.txt")`);
    // rename-file, given a source, opens its destination prompt for it: another prompt, inside the first's dispatch.
    acceptBecomes(ed, "rename-file");
    feed(ed, "home");
    expect(mode(ed)).toBe("mx");
    expect(prompt(ed)).toBe("Rename home to: ");
    executeTlisp(ed, '(funcall "delete-file-do" "yes")');
    expect(log).toEqual([]);
    expect(readFileSync(`${vault}/plain/f.txt`, "utf8")).toBe("f\n");
    // Left behind, the new prompt is cancelled: nothing asks anything any more.
    escapePrompt(ed);
    expect(mode(ed)).not.toBe("mx");
  });
});

// ══ ROUND 7 — the working folder as the source (GRADE/387/COACH-6.md) ═══════
//
// The commands are driven on a PRIVATE folder that the file makes and that is
// the process's working folder for the length of the row. Both primitives of
// that editor are recording stubs that never call the real ones, and the row
// proves the stubs are in place before the command runs. `/` is never a
// source: it has no private stand-in (the question is the owner's — the
// report, section 6).

describe("#387 round 7 — the working folder as the source, on a private folder that is the working folder for the row", () => {
  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";
    const other = verb === "rename" ? "file-copy" : "file-rename";

    test(`red first: ${verb}: the private working folder asks; yes calls ${primitive} with the warned paths and nothing else`, async () => {
      const working = `${root}/the-private-working-folder`;
      rmSync(working, { recursive: true, force: true });
      mkdirSync(working, { recursive: true });
      writeFileSync(`${working}/marker.txt`, "w\n");
      const was = process.cwd();
      process.chdir(working);
      try {
        expect(process.cwd()).toBe(working);
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        expect(str(ed, "(process-cwd)")).toBe(working);
        const log: Log = [];
        spyPrimitive(ed, primitive, log);
        spyPrimitive(ed, other, log);
        // Both stubs answer a probe before the command is driven: neither real primitive can run.
        executeTlisp(ed, '(file-rename "probe" "probe")');
        executeTlisp(ed, '(file-copy "probe" "probe")');
        expect(log).toEqual(["file-rename[probe, probe]", "file-copy[probe, probe]"]);
        expect(existsSync("probe")).toBe(false);
        log.length = 0;
        executeTlisp(ed, `(funcall "${verb}-file-do" ${JSON.stringify(working)} ${JSON.stringify(onto())})`);
        // The warning names the working folder, the source, the verb and the destination; nothing was called.
        expect(mode(ed)).toBe("mx");
        expect(prompt(ed)).toContain("the working folder");
        expect(prompt(ed)).toContain(working);
        expect(prompt(ed)).toMatch(new RegExp(verb === "rename" ? "Rename" : "Copy"));
        expect(prompt(ed)).toContain(onto());
        expect(log).toEqual([]);
        feed(ed, "yes");
        expect(log).toEqual([`${primitive}[${working}, ${onto()}]`]);
        expect(readFileSync(`${working}/marker.txt`, "utf8")).toBe("w\n");
        expect(existsSync(onto())).toBe(false);
      } finally {
        process.chdir(was);
      }
    });
  }
});

// ══ ROUND 8 — each protected folder, each command, each door ═════════════
//
// The issue asks a test for each of the three folders and each command. This
// block is that matrix: folder × command × door (by code, through the
// prompts, from dired). Every cell runs with BOTH file primitives of its editor
// replaced by stubs that record the call and do nothing, and a probe proves the
// stubs are in place before the command runs — so the real primitive cannot
// run on any code, the earlier code included. `/` itself is a source in this
// form only, by the owner's decision (a comment on #387, 2026-11-30). Two
// doors have no cell for `/`: a dired listing cannot have `/` as an entry,
// and through the prompts a typed `/` is completed to the first entry under
// it (the candidate is selected, not the typed text), so `/` never reaches
// the command by that door. Every cell is red on main, where the command
// reaches the stub at once.
//
// The stand-in of the working folder is computed INSIDE a row: the private
// root exists only from beforeEach on. A path computed at the load of the
// file would be "/…" — at the root of the disk.

type ProtectedTree = "the home folder" | "the working folder" | "the root folder";
type Door = "by code" | "the prompts" | "dired";
const workingFolder = (): string => `${root}/the-private-working-folder`;
const TREES: readonly { folder: ProtectedTree; source: () => string; listedAs?: string }[] = [
  { folder: "the home folder", source: () => home, listedAs: "home" },
  { folder: "the working folder", source: workingFolder, listedAs: "the-private-working-folder" },
  { folder: "the root folder", source: () => "/" },
];
const CELLS = TREES.flatMap((tree) =>
  (["by code", "the prompts", "dired"] as const)
    .filter((door) => (door === "by code" || tree.folder !== "the root folder") && (door !== "dired" || tree.listedAs !== undefined))
    .flatMap((door) => (["rename", "copy"] as const).map((verb) => ({ tree, door, verb }))),
);

describe("#387 round 8 — the matrix: each protected folder, each command, each door, both primitives stubbed", () => {
  for (const { tree, door, verb } of CELLS) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";

    test(`red first: ${verb}, ${tree.folder}, ${door}: the warning is open and names the folder, the source and the destination; yes calls ${primitive} with the warned paths and nothing else`, async () => {
      const source = tree.source();
      // The source is `/` or a stand-in under the private root of this file — never anything else.
      expect(source === "/" || (root.length > 1 && source.startsWith(`${root}/`))).toBe(true);
      const was = process.cwd();
      let restore = (): void => {};
      if (tree.folder === "the working folder") {
        expect(source.startsWith(`${root}/`)).toBe(true);
        rmSync(source, { recursive: true, force: true });
        mkdirSync(source, { recursive: true });
        writeFileSync(`${source}/marker.txt`, "w\n");
        process.chdir(source);
        restore = () => process.chdir(was);
      }
      try {
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        executeTlisp(ed, "(require-module editor/commands/dired)");
        const log: Log = [];
        spyPrimitive(ed, "file-rename", log);
        spyPrimitive(ed, "file-copy", log);
        // The probe: both stubs answer, and no file is made — neither real primitive can run.
        executeTlisp(ed, '(file-rename "probe" "probe")');
        executeTlisp(ed, '(file-copy "probe" "probe")');
        expect(log).toEqual(["file-rename[probe, probe]", "file-copy[probe, probe]"]);
        expect(existsSync("probe")).toBe(false);
        log.length = 0;
        if (door === "by code") {
          executeTlisp(ed, `(funcall "${verb}-file-do" ${JSON.stringify(source)} ${JSON.stringify(onto())})`);
        } else if (door === "the prompts") {
          executeTlisp(ed, `(funcall "${verb}-file")`);
          expect(prompt(ed)).toMatch(new RegExp(`^${verb === "rename" ? "Rename" : "Copy"} file: `));
          feed(ed, source);
          expect(prompt(ed)).toMatch(new RegExp(`^${verb === "rename" ? "Rename" : "Copy"} `));
          feed(ed, onto());
        } else {
          await diredOn(ed, root, tree.listedAs ?? "");
          await ed.handleKey(verb === "rename" ? "R" : "C");
          expect(prompt(ed)).toMatch(new RegExp(`^${verb === "rename" ? "Rename" : "Copy"} `));
          feed(ed, onto());
        }
        // What each door delivers as the source: the path itself, except through the prompts,
        // where the completion hands a folder over with a trailing slash.
        const delivered = door === "the prompts" ? `${source}/` : source;
        // The warning names the folder, the source, the verb and the destination; nothing was called.
        expect(mode(ed)).toBe("mx");
        expect(prompt(ed)).toContain(tree.folder);
        expect(prompt(ed)).toContain(delivered);
        expect(prompt(ed)).toMatch(new RegExp(verb === "rename" ? "Rename" : "Copy"));
        expect(prompt(ed)).toContain(onto());
        expect(log).toEqual([]);
        feed(ed, "yes");
        expect(log).toEqual([`${primitive}[${delivered}, ${onto()}]`]);
        expect(existsSync(onto())).toBe(false);
        if (tree.folder === "the home folder") expect(homeIsWhole()).toBe(true);
      } finally {
        restore();
      }
    });
  }
});

// ══ ROUND 9 — a relative destination keeps its meaning for the whole confirmation ══
//
// The coach of round 8 read the change as a whole and named one class: the destination
// was kept as given, and a RELATIVE one was checked and used against the working folder
// at answer time — so a change of working folder while the question was open could turn
// `yes` into a move to another place than the one named when the warning opened.

describe("#387 round 9 — a relative destination is bound to the working folder of the moment the warning opens", () => {
  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";

    test(`red first (round 9): ${verb} — the destination "target" named in folder A, the working folder changed to folder B while the warning is open; yes calls ${primitive} with A's target, never B's`, async () => {
      const was = process.cwd();
      const folderA = `${root}/folder-a`;
      const folderB = `${root}/folder-b`;
      // Both folders are under the private root of this file, and so is the working folder at every moment.
      expect(folderA.startsWith(`${root}/`) && folderB.startsWith(`${root}/`)).toBe(true);
      mkdirSync(folderA, { recursive: true });
      mkdirSync(folderB, { recursive: true });
      try {
        process.chdir(folderA);
        const ed = await createStartedEditor("");
        executeTlisp(ed, "(require-module editor/commands/file-ops)");
        const log: Log = [];
        spyPrimitive(ed, primitive, log);
        spyPrimitive(ed, verb === "rename" ? "file-copy" : "file-rename", log);
        executeTlisp(ed, `(funcall "${verb}-file-do" ${JSON.stringify(home)} "target")`);
        expect(mode(ed)).toBe("mx");
        expect(prompt(ed)).toContain("target");
        expect(log).toEqual([]);
        process.chdir(folderB);
        feed(ed, "yes");
        expect(log).toEqual([`${primitive}[${home}, ${folderA}/target]`]);
      } finally {
        process.chdir(was);
      }
    });
  }
});

// ══ ROUND 10 — the destination is bound to what its path DENOTED when the warning opened ══
//
// Round 9 bound a relative destination against a change of the working folder. The grader of
// round 9 showed the class one level deeper: a destination whose PARENT PATH contains a link
// (`link/target`, `link` pointing to folder A) went to folder B when the link was retargeted
// while the warning was open. The coach of round 9 closed the class: every fact the warning
// names is bound to what it denotes at the opening and required again at `yes`; a fact whose
// denotation cannot be read is a refusal. Both primitives are stubs in every row.

describe("#387 round 10 — the folder of the destination must be the one it denoted when the warning opened", () => {
  for (const verb of ["rename", "copy"] as const) {
    const primitive = verb === "rename" ? "file-rename" : "file-copy";
    const other = verb === "rename" ? "file-copy" : "file-rename";

    /** Open the warning for the private HOME with DEST, both primitives stubbed; answers what the stubs recorded. */
    const open = async (ed: Editor, dest: string, log: Log): Promise<void> => {
      executeTlisp(ed, "(require-module editor/commands/file-ops)");
      spyPrimitive(ed, primitive, log);
      spyPrimitive(ed, other, log);
      executeTlisp(ed, `(funcall "${verb}-file-do" ${JSON.stringify(home)} ${JSON.stringify(dest)})`);
      expect(mode(ed)).toBe("mx");
      expect(prompt(ed)).toContain(dest);
      expect(log).toEqual([]);
    };

    for (const change of [
      { what: "the link in the destination's path is retargeted to another folder", dest: () => `${vault}/dest-link/target`, act: () => { rmSync(`${vault}/dest-link`); symlinkSync(`${vault}/dest-b`, `${vault}/dest-link`); } },
      { what: "the link in the path of a destination with trailing slashes is retargeted", dest: () => `${vault}/dest-link/target/`, act: () => { rmSync(`${vault}/dest-link`); symlinkSync(`${vault}/dest-b`, `${vault}/dest-link`); } },
      { what: "the folder of the destination is replaced by another of the same name", dest: () => `${vault}/parent/target`, act: () => { renameSync(`${vault}/parent`, `${vault}/parent-aside`); mkdirSync(`${vault}/parent`); } },
      { what: "the folder of the destination disappears", dest: () => `${vault}/parent/target`, act: () => { renameSync(`${vault}/parent`, `${vault}/parent-aside`); } },
      { what: "the folder of the destination did not exist at the opening and appears", dest: () => `${vault}/not-there-yet/target`, act: () => { mkdirSync(`${vault}/not-there-yet`, { recursive: true }); } },
      { what: "HOME changes for a destination under ~", dest: () => "~/target", act: () => { mkdirSync(`${vault}/other-home`, { recursive: true }); process.env.HOME = `${vault}/other-home`; } },
    ]) {
      test(`red first (round 10): ${verb} — ${change.what} while the warning is open; yes is refused and no primitive is called`, async () => {
        const ed = await createStartedEditor("");
        // The fixtures: two folders and a link to the first; a folder that will be replaced or removed.
        mkdirSync(`${vault}/dest-a`, { recursive: true });
        mkdirSync(`${vault}/dest-b`, { recursive: true });
        rmSync(`${vault}/dest-link`, { recursive: true, force: true });
        symlinkSync(`${vault}/dest-a`, `${vault}/dest-link`);
        mkdirSync(`${vault}/parent`, { recursive: true });
        const log: Log = [];
        await open(ed, change.dest(), log);
        try {
          change.act();
          feed(ed, "yes");
          expect(log).toEqual([]);
          expect(status(ed)).toMatch(/refused/);
          expect(status(ed)).toMatch(/destination/);
          expect(homeIsWhole()).toBe(true);
          // Nothing landed in any of the folders the destination could have meant.
          for (const folder of ["dest-a", "dest-b", "parent", "parent-aside", "not-there-yet", "other-home"]) {
            expect(existsSync(`${vault}/${folder}/target`)).toBe(false);
          }
        } finally {
          process.env.HOME = home;
        }
      });
    }

    test(`guard: ${verb} — the folder of the destination unchanged while the warning is open: yes calls ${primitive} once, with the bound destination`, async () => {
      const ed = await createStartedEditor("");
      mkdirSync(`${vault}/dest-a`, { recursive: true });
      rmSync(`${vault}/dest-link`, { recursive: true, force: true });
      symlinkSync(`${vault}/dest-a`, `${vault}/dest-link`);
      const log: Log = [];
      await open(ed, `${vault}/dest-link/target`, log);
      feed(ed, "yes");
      expect(log).toEqual([`${primitive}[${home}, ${vault}/dest-link/target]`]);
    });
  }
});

