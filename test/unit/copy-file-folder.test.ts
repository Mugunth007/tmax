/**
 * @file copy-file-folder.test.ts
 * @description #369 — `copy-file` copies a folder as a tree.
 *
 *   `file-copy` used `copyFileSync`, which fails on a folder: `C` in dired
 *   on a folder, and `M-x copy-file` on one, made no copy. Now the
 *   folder is copied with everything inside it. The rules of the
 *   destination do not change (taken means taken, link or not), and two
 *   rules are added and written down (SPEC-341, ADR-0331):
 *
 *   - a link INSIDE the folder is copied as a link: it is not followed;
 *   - a destination inside the source (through the written path or
 *     through a link) is refused.
 *
 *   Every case runs the real T-Lisp command (`copy-file-do`) on a started
 *   editor, and one case drives dired's `C` through the key handler and
 *   the minibuffer.
 */

import { describe, test, expect } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

/** A private folder with a tree to copy: `src` holds a file, an inner folder, a relative link and an absolute link. */
function tree(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-369-")));
  mkdirSync(join(root, "src", "inner"), { recursive: true });
  writeFileSync(join(root, "src", "note.txt"), "hello");
  writeFileSync(join(root, "src", "inner", "deep.txt"), "deep");
  writeFileSync(join(root, "outside.txt"), "outside");
  symlinkSync("../outside.txt", join(root, "src", "link.txt"));
  symlinkSync(join(root, "outside.txt"), join(root, "src", "abs-link.txt"));
  return root;
}

/** Run copy-file-do (the T-Lisp command both dired and M-x use) and return the message it reported. */
async function copy(src: string, dest: string): Promise<string> {
  const ed = await createStartedEditor("");
  executeTlisp(ed, "(require-module editor/commands/file-ops)");
  executeTlisp(ed, `(funcall "copy-file-do" "${src}" "${dest}")`);
  return String(ed.getState().statusMessage ?? "");
}

/** The files of a tree, relative paths and their contents. */
function filesOf(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (lstatSync(full).isSymbolicLink()) {
        out[`${prefix}${name}`] = `link -> ${realpathSync(full)}`;
      } else if (lstatSync(full).isDirectory()) {
        walk(full, `${prefix}${name}/`);
      } else {
        out[`${prefix}${name}`] = readFileSync(full, "utf8");
      }
    }
  };
  walk(folder, "");
  return out;
}

/** Whether this disk tells `PROBE` from `probe` (macOS: it does not). Measured once, on a folder of this file. */
const CASE_INSENSITIVE_DISK = (() => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tmax-369-case-")));
  mkdirSync(join(dir, "probe"));
  const insensitive = existsSync(join(dir, "PROBE"));
  rmSync(dir, { recursive: true, force: true });
  return insensitive;
})();

describe("#369 — copy-file copies a folder", () => {
  test("the folder arrives at the destination with everything inside it, and the original stays", async () => {
    const root = tree();
    const dest = join(root, "copy-of-src");
    const message = await copy(join(root, "src"), dest);
    expect(message).toContain("Copied");
    expect(existsSync(join(root, "src", "note.txt"))).toBe(true);
    expect(filesOf(dest)).toEqual(filesOf(join(root, "src")));
    expect(readFileSync(join(dest, "inner", "deep.txt"), "utf8")).toBe("deep");
  });

  test("a link inside the folder is copied as a link, with its target text as it was, and is not followed", async () => {
    const root = tree();
    // A link to a file of the SAME folder (inside the tree that is copied).
    symlinkSync("../note.txt", join(root, "src", "inner", "to-note.txt"));
    const dest = join(root, "copy-of-src");
    await copy(join(root, "src"), dest);
    for (const name of ["link.txt", "abs-link.txt", "inner/to-note.txt"]) {
      expect(lstatSync(join(dest, name)).isSymbolicLink(), name).toBe(true);
      // The target text is the original's.
      expect(readlinkSync(join(dest, name)), name).toBe(readlinkSync(join(root, "src", name)));
      // Not followed: a link, not a second copy of the file.
      expect(lstatSync(join(dest, name)).isFile(), name).toBe(false);
    }
    // A link written with a RELATIVE target to something inside the folder leads to the COPY.
    expect(realpathSync(join(dest, "inner", "to-note.txt"))).toBe(join(dest, "note.txt"));
    // A link to a file outside, at the same depth here, leads to the same file as the original.
    expect(realpathSync(join(dest, "link.txt"))).toBe(join(root, "outside.txt"));
    expect(realpathSync(join(dest, "abs-link.txt"))).toBe(join(root, "outside.txt"));
  });

  test("a link inside the folder written with an ABSOLUTE target keeps naming the file it named: the original", async () => {
    const root = tree();
    symlinkSync(join(root, "src", "note.txt"), join(root, "src", "inner", "abs-to-note.txt"));
    const dest = join(root, "copy-of-src");
    await copy(join(root, "src"), dest);
    expect(lstatSync(join(dest, "inner", "abs-to-note.txt")).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(dest, "inner", "abs-to-note.txt"))).toBe(join(root, "src", "note.txt"));
  });

  test("a source that is a link to a folder is copied as the folder it leads to", async () => {
    const root = tree();
    symlinkSync(join(root, "src"), join(root, "alias"));
    const dest = join(root, "copy-of-alias");
    expect(await copy(join(root, "alias"), dest)).toContain("Copied");
    expect(lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(existsSync(join(dest, "inner", "deep.txt"))).toBe(true);
  });

  test("a plain file is still copied", async () => {
    const root = tree();
    const dest = join(root, "copy-of-note.txt");
    expect(await copy(join(root, "outside.txt"), dest)).toContain("Copied");
    expect(readFileSync(dest, "utf8")).toBe("outside");
  });

  test("a destination whose parent folders do not exist yet is made with them", async () => {
    const root = tree();
    const dest = join(root, "new-place", "deeper", "copy-of-src");
    expect(await copy(join(root, "src"), dest)).toContain("Copied");
    expect(existsSync(join(dest, "inner", "deep.txt"))).toBe(true);
  });

  test("an empty folder is copied as an empty folder", async () => {
    const root = tree();
    mkdirSync(join(root, "empty"));
    const dest = join(root, "copy-of-empty");
    expect(await copy(join(root, "empty"), dest)).toContain("Copied");
    expect(readdirSync(dest)).toEqual([]);
  });
});

describe("#369 — the destination rules", () => {
  test("a destination whose name is taken is refused, link or not, and nothing is overwritten", async () => {
    const root = tree();
    const src = join(root, "src");
    // A folder, a file, a link to a file, and a link that leads nowhere.
    mkdirSync(join(root, "taken-dir"));
    writeFileSync(join(root, "taken-file.txt"), "keep me");
    symlinkSync(join(root, "outside.txt"), join(root, "taken-link"));
    symlinkSync(join(root, "no-such-target"), join(root, "dangling-link"));
    for (const name of ["taken-dir", "taken-file.txt", "taken-link", "dangling-link"]) {
      const message = await copy(src, join(root, name));
      expect(message, name).toContain("destination exists");
    }
    expect(readdirSync(join(root, "taken-dir"))).toEqual([]);
    expect(readFileSync(join(root, "taken-file.txt"), "utf8")).toBe("keep me");
    expect(realpathSync(join(root, "taken-link"))).toBe(join(root, "outside.txt"));
    expect(lstatSync(join(root, "dangling-link")).isSymbolicLink()).toBe(true);
  });

  test("the source itself as the destination is refused", async () => {
    const root = tree();
    expect(await copy(join(root, "src"), join(root, "src"))).toContain("destination exists");
    expect(await copy(join(root, "src"), join(root, "src") + "/")).toContain("destination exists");
  });

  test("a destination inside the source is refused, and nothing is made there", async () => {
    const root = tree();
    const src = join(root, "src");
    // Written plainly, through a dot-dot, and deep inside.
    expect(await copy(src, join(src, "nested"))).toContain("inside the source");
    expect(await copy(src, `${src}/inner/../nested`)).toContain("inside the source");
    expect(await copy(src, join(src, "inner", "deeper", "copy"))).toContain("inside the source");
    expect(readdirSync(src).sort()).toEqual(["abs-link.txt", "inner", "link.txt", "note.txt"]);
    expect(readdirSync(join(src, "inner"))).toEqual(["deep.txt"]);
  });

  test("a destination that reaches into the source through a link is refused", async () => {
    const root = tree();
    const src = join(root, "src");
    symlinkSync(src, join(root, "way-in"));
    expect(await copy(src, join(root, "way-in", "nested"))).toContain("inside the source");
    expect(readdirSync(src).sort()).toEqual(["abs-link.txt", "inner", "link.txt", "note.txt"]);
  });

  test("a source that leads into the destination through a link is not refused: it is a different tree", async () => {
    const root = tree();
    // `alias` leads to `src`, which is NOT inside `copy-dest`.
    symlinkSync(join(root, "src"), join(root, "alias"));
    const dest = join(root, "copy-dest");
    expect(await copy(join(root, "alias"), dest)).toContain("Copied");
    expect(existsSync(join(dest, "note.txt"))).toBe(true);
  });

  test("a destination whose written path goes through a link is refused when it lands inside the source", async () => {
    const root = tree();
    const src = join(root, "src");
    // `shortcut` leads into the source; `shortcut/x` is really `src/x`.
    symlinkSync(src, join(root, "shortcut"));
    expect(await copy(src, join(root, "shortcut", "x"))).toContain("inside the source");
    expect(readdirSync(src).sort()).toEqual(["abs-link.txt", "inner", "link.txt", "note.txt"]);
  });
});

describe("#369 — what a path names", () => {
  test("a source written as a link and then `..` names the folder BEHIND the link (the rule of #376)", async () => {
    const root = tree();
    const behind = join(root, "behind");
    mkdirSync(join(behind, "inner"), { recursive: true });
    writeFileSync(join(behind, "inner", "secret.txt"), "secret");
    symlinkSync(join(behind, "inner"), join(root, "src", "link-away"));
    // src/link-away/.. is the parent of the folder the link leads to: `behind`. The kernel
    // reads a path that way, and so does the editor (#376: what a path names). The path is
    // written by joining strings: path.join would fold the `..` before the editor saw it.
    const dest = join(root, "copy-by-dot-dot");
    expect(await copy(`${root}/src/link-away/..`, dest)).toContain("Copied");
    expect(existsSync(join(dest, "inner", "secret.txt"))).toBe(true);
    expect(existsSync(join(dest, "note.txt"))).toBe(false);
  });

  test("a destination written as a link and then `..` is written where the kernel puts it", async () => {
    const root = tree();
    const elsewhere = join(root, "elsewhere", "plain", "sub");
    mkdirSync(elsewhere, { recursive: true });
    symlinkSync(elsewhere, join(root, "way"));
    // way/.. is elsewhere/plain (written by joining strings, see the test above).
    expect(await copy(join(root, "outside.txt"), `${root}/way/../renamed.txt`)).toContain("Copied");
    expect(existsSync(join(root, "elsewhere", "plain", "renamed.txt"))).toBe(true);
  });

  test("a protected folder as a source asks first and is copied only on \"yes\": the home folder through a link and `..`, and the predicate on / and the working folder", async () => {
    // / and the working folder: the predicate only, nothing is copied (a copy of them would be huge).
    const probe = await createStartedEditor("");
    expect(str(probe, "(require-module editor/commands/file-ops)")).not.toContain("error");
    expect(str(probe, '(file-ops-destructive-p "/")')).toBe("true");
    expect(str(probe, `(file-ops-destructive-p "${realpathSync(process.cwd())}")`)).toBe("true");

    // The command, on a private HOME. `link-home` leads into it, so `link-home/..` IS the
    // home folder (the rule of #376: a link is read before a later `..`). The path is
    // written as a string: path.join would fold the `..` before the editor saw it.
    // The branch of #369 refused a protected source (a folder could not be copied then);
    // #387, the later decision of the user, asks: the warning opens, and only "yes" copies.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "tmax-369-home-")));
    const holder = realpathSync(mkdtempSync(join(tmpdir(), "tmax-369-holder-")));
    mkdirSync(join(home, "docs"), { recursive: true });
    writeFileSync(join(home, "docs", "mine.txt"), "mine");
    symlinkSync(join(home, "docs"), join(holder, "link-home"));
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(str(probe, `(file-ops-destructive-p "${holder}/link-home/..")`)).toBe("true");
      expect(str(probe, `(file-ops-destructive-p "${holder}/link-home")`)).toBe("false");
      const root = tree();
      const dest = join(root, "copy-of-home");
      // The warning opens; while it waits, nothing is copied and the source stays.
      executeTlisp(probe, `(funcall "copy-file-do" "${holder}/link-home/.." "${dest}")`);
      expect(String(probe.getState().statusMessage ?? "")).toContain("copy-file: waiting for a confirmation");
      expect(probe.getState().mode).toBe("mx");
      expect(existsSync(dest)).toBe(false);
      expect(existsSync(join(home, "docs", "mine.txt"))).toBe(true);
      // "yes" carries it out: the folder is copied as a tree (#369), and the source stays.
      executeTlisp(probe, '(minibuffer-set-input "yes")');
      executeTlisp(probe, '(minibuffer-dispatch-key "Enter")');
      expect(String(probe.getState().statusMessage ?? "")).toMatch(/^Copied /);
      expect(existsSync(join(dest, "docs", "mine.txt"))).toBe(true);
      expect(existsSync(join(dest, "copy-of-home"))).toBe(false);
      expect(existsSync(join(home, "docs", "mine.txt"))).toBe(true);
    } finally {
      process.env.HOME = saved;
    }
  });
});

describe("#369 — what a half-way failure and an odd destination leave behind", () => {
  test("the primitive does not remove a destination that leads nowhere (a dangling link) when it refuses", async () => {
    const root = tree();
    symlinkSync(join(root, "no-such-target"), join(root, "dangling"));
    const ed = await createStartedEditor("");
    const r = ed.getInterpreter().execute(`(file-copy "${join(root, "src")}" "${join(root, "dangling")}")`) as { _tag: string; right?: { value: unknown } };
    expect(r._tag === "Right" ? r.right?.value !== true : true).toBe(true);
    expect(lstatSync(join(root, "dangling")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(root, "no-such-target"))).toBe(false);
  });

  test("a destination inside a folder whose name merely starts with two dots is still seen as inside", async () => {
    const root = tree();
    const src = join(root, "src");
    mkdirSync(join(src, "..hidden"));
    expect(await copy(src, join(src, "..hidden", "copy"))).toContain("inside the source");
    expect(readdirSync(join(src, "..hidden"))).toEqual([]);
  });

  test.skipIf(!CASE_INSENSITIVE_DISK)("a destination spelled with another case than the source is still inside it on a case-insensitive disk", async () => {
    const root = tree();
    // The source is `src`; the destination is written `SRC/nested`, which is the same folder here.
    expect(existsSync(join(root, "SRC"))).toBe(true);
    const message = await copy(join(root, "src"), join(root, "SRC", "nested"));
    expect(message).toContain("inside the source");
    expect(readdirSync(join(root, "src")).sort()).toEqual(["abs-link.txt", "inner", "link.txt", "note.txt"]);
  });});

describe("#369 — what the copy leaves behind", () => {
  test("a destination whose path goes up through a missing or a dead component is refused: the kernel answers ENOENT", async () => {
    const root = tree();
    const src = join(root, "src");
    symlinkSync(join(root, "no-such-target"), join(root, "dangling"));
    // Written characters: root/copy. The kernel: no such path.
    for (const dest of [`${root}/missing/../copy`, `${root}/dangling/../copy`]) {
      expect(await copy(src, dest), dest).toContain("copy-file: failed to copy");
    }
    expect(existsSync(join(root, "copy"))).toBe(false);
    expect(readdirSync(root).sort()).toEqual(["dangling", "outside.txt", "src"]);
  });

  test("nothing is staged next to the destination: a copy leaves only the copy", async () => {
    const root = tree();
    const place = join(root, "place");
    mkdirSync(place);
    expect(await copy(join(root, "src"), join(place, "the-copy"))).toContain("Copied");
    expect(readdirSync(place)).toEqual(["the-copy"]);
    // A refused copy (the name is taken) leaves nothing behind either.
    writeFileSync(join(place, "the-copy", "kept.txt"), "kept");
    expect(await copy(join(root, "src"), join(place, "the-copy"))).toContain("destination exists");
    expect(readdirSync(place)).toEqual(["the-copy"]);
    expect(existsSync(join(place, "the-copy", "kept.txt"))).toBe(true);
    expect(readdirSync(join(place, "the-copy")).sort()).toEqual(["abs-link.txt", "inner", "kept.txt", "link.txt", "note.txt"]);
  });

  test("a copy that fails half-way leaves nothing: neither what it made nor the parent folders it made", async () => {
    const root = tree();
    const src = join(root, "src");
    // A file the copy cannot read.
    const unreadable = join(src, "secret.txt");
    writeFileSync(unreadable, "secret");
    chmodSync(unreadable, 0o000);
    try {
      const dest = join(root, "new-place", "deeper", "copy-of-src");
      expect(await copy(src, dest)).toContain("copy-file: failed to copy");
      expect(existsSync(join(root, "new-place"))).toBe(false);
      expect(existsSync(join(root, "src", "note.txt"))).toBe(true);
    } finally {
      chmodSync(unreadable, 0o600);
    }
  });

  test("the primitive does not write over an existing destination either: a file and a link to a folder stay as they were", async () => {
    const root = tree();
    writeFileSync(join(root, "kept.txt"), "keep me");
    mkdirSync(join(root, "real-folder"));
    symlinkSync(join(root, "real-folder"), join(root, "to-a-folder"));
    const ed = await createStartedEditor("");
    const call = (dest: string) => (ed.getInterpreter().execute(`(file-copy "${join(root, "src")}" "${dest}")`) as { right?: { value: unknown } }).right?.value;
    expect(call(join(root, "kept.txt"))).toBe(false);
    expect(readFileSync(join(root, "kept.txt"), "utf8")).toBe("keep me");
    // A plain FILE as the source, on an existing file: not replaced either.
    const fileTo = (dest: string) => (ed.getInterpreter().execute(`(file-copy "${join(root, "outside.txt")}" "${dest}")`) as { right?: { value: unknown } }).right?.value;
    expect(fileTo(join(root, "kept.txt"))).toBe(false);
    expect(readFileSync(join(root, "kept.txt"), "utf8")).toBe("keep me");
    expect(fileTo(join(root, "fresh.txt"))).toBe(true);
    expect(readFileSync(join(root, "fresh.txt"), "utf8")).toBe("outside");
    expect(call(join(root, "to-a-folder"))).toBe(false);
    expect(lstatSync(join(root, "to-a-folder")).isSymbolicLink()).toBe(true);
    expect(readdirSync(join(root, "real-folder"))).toEqual([]);
    expect(readdirSync(root).filter((name) => name.includes("tmax-copy"))).toEqual([]);
  });

  test("the asynchronous path of the primitive copies a folder too, and refuses a taken destination", async () => {
    const root = tree();
    const ed = await createStartedEditor("");
    const run = (dest: string) => ed.getInterpreter().executeAsync!(`(file-copy "${join(root, "src")}" "${dest}")`);
    const made = await run(join(root, "async-copy"));
    expect((made as { right?: { value: unknown } }).right?.value).toBe(true);
    expect(existsSync(join(root, "async-copy", "inner", "deep.txt"))).toBe(true);
    const refused = await run(join(root, "async-copy"));
    expect((refused as { right?: { value: unknown } }).right?.value).toBe(false);
    expect(readdirSync(root).filter((name) => name.includes("tmax-copy"))).toEqual([]);
  });
});

describe("#369 — after the last grade: a file in the way of a dot-dot, and a read-only source", () => {
  test("a `..` after an ordinary FILE is no path (the kernel answers ENOTDIR): nothing is copied", async () => {
    const root = tree();
    writeFileSync(join(root, "ordinary"), "a file");
    expect(await copy(join(root, "src"), `${root}/ordinary/../copy`)).toContain("copy-file: failed to copy");
    expect(existsSync(join(root, "copy"))).toBe(false);
  });

  test("a read-only source folder: the copy succeeds, and a refused copy leaves nothing behind", async () => {
    const root = tree();
    const src = join(root, "src");
    chmodSync(src, 0o555);
    const ed = await createStartedEditor("");
    const call = (dest: string) => (ed.getInterpreter().execute(`(file-copy "${src}" "${dest}")`) as { right?: { value: unknown } }).right?.value;
    try {
      // To a free name: copied.
      expect(call(join(root, "ro-copy"))).toBe(true);
      expect(existsSync(join(root, "ro-copy", "inner", "deep.txt"))).toBe(true);
      // To a name that is taken: refused, and nothing is left next to it.
      expect(call(join(root, "ro-copy"))).toBe(false);
      expect(readdirSync(root).filter((name) => name.includes("tmax-copy"))).toEqual([]);
      expect(readdirSync(join(root, "ro-copy")).sort()).toEqual(["abs-link.txt", "inner", "link.txt", "note.txt"]);
    } finally {
      // Let the test's cleanup remove the trees.
      chmodSync(src, 0o755);
      chmodSync(join(root, "ro-copy"), 0o755);
    }
  });
});

describe("#369 — the copy keeps the source's mode, and a destination is judged by where it leads", () => {
  test("a destination that only LOOKS inside the source on paper is not refused: `src/link/../copy` is another folder", async () => {
    const root = tree();
    mkdirSync(join(root, "else", "deep"), { recursive: true });
    symlinkSync(join(root, "else", "deep"), join(root, "src", "link"));
    // The written characters say `src/copy`; the kernel says `else/copy`.
    expect(await copy(join(root, "src"), `${root}/src/link/../copy`)).toContain("Copied");
    expect(existsSync(join(root, "else", "copy", "note.txt"))).toBe(true);
    expect(existsSync(join(root, "src", "copy"))).toBe(false);
  });

  test("a copied folder keeps the mode of its root", async () => {
    const root = tree();
    for (const mode of [0o755, 0o750]) {
      chmodSync(join(root, "src"), mode);
      const dest = join(root, `copy-${mode.toString(8)}`);
      expect(await copy(join(root, "src"), dest)).toContain("Copied");
      expect(lstatSync(dest).isDirectory()).toBe(true);
      expect(lstatSync(dest).mode & 0o7777, mode.toString(8)).toBe(mode);
    }
  });

  test("a destination written with a trailing slash asks for a folder: a plain file is not copied there", async () => {
    const root = tree();
    expect(await copy(join(root, "outside.txt"), `${root}/newfile/`)).toContain("copy-file: failed to copy");
    expect(existsSync(join(root, "newfile"))).toBe(false);
    // A folder is.
    expect(await copy(join(root, "src"), `${root}/newfolder/`)).toContain("Copied");
    expect(existsSync(join(root, "newfolder", "note.txt"))).toBe(true);
  });

  test("a plain file is copied as a file of its own, with the source's mode", async () => {
    const root = tree();
    chmodSync(join(root, "outside.txt"), 0o640);
    const dest = join(root, "copy-of-outside.txt");
    expect(await copy(join(root, "outside.txt"), dest)).toContain("Copied");
    expect(lstatSync(dest).isFile()).toBe(true);
    expect(lstatSync(dest).nlink).toBe(1);
    expect(lstatSync(dest).mode & 0o7777).toBe(0o640);
    expect(readFileSync(dest, "utf8")).toBe("outside");
  });
});

describe("#369 — a folder destination written through a link and dot-dot", () => {
  test("the folder is made where the kernel puts it, not in a folder of the written characters", async () => {
    const root = tree();
    mkdirSync(join(root, "else", "deep"), { recursive: true });
    symlinkSync(join(root, "else", "deep"), join(root, "way"));
    // way/.. is `else`. An unrelated folder sits where the written characters point: beside `way`.
    mkdirSync(join(root, "copy"));
    writeFileSync(join(root, "copy", "untouched.txt"), "untouched");
    expect(await copy(join(root, "src"), `${root}/way/../copy`)).toContain("Copied");
    expect(existsSync(join(root, "else", "copy", "note.txt"))).toBe(true);
    expect(existsSync(join(root, "else", "copy", "inner", "deep.txt"))).toBe(true);
    expect(readdirSync(join(root, "copy"))).toEqual(["untouched.txt"]);
  });
});

describe("#369 — the primitive itself", () => {
  test("file-copy answers the refusal of a destination inside the source as an error; a missing source is still a plain false", async () => {
    const root = tree();
    const ed = await createStartedEditor("");
    const inside = ed.getInterpreter().execute(`(file-copy "${join(root, "src")}" "${join(root, "src", "x")}")`) as { _tag: string; left?: { message?: string } };
    expect(inside._tag).toBe("Left");
    expect(String(inside.left?.message)).toContain("inside the source");
    expect(existsSync(join(root, "src", "x"))).toBe(false);
    expect(executeTlisp(ed, `(file-copy "${join(root, "no-such-source")}" "${join(root, "y")}")`)).toEqual({ type: "boolean", value: false });
  });
});

describe("#369 — dired: C on a folder", () => {
  test("C copies the folder under the cursor, then refreshes the listing", async () => {
    const root = tree();
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(require-module editor/commands/dired)");
    executeTlisp(ed, `(dired "${root}")`);
    const rows = Number(str(ed, "(buffer-line-count)"));
    let row = -1;
    for (let i = 0; i < rows; i++) {
      if (str(ed, `(buffer-line ${i})`).endsWith("src/")) row = i;
    }
    expect(row).toBeGreaterThanOrEqual(0);
    executeTlisp(ed, `(cursor-move ${row} 0)`);
    await ed.handleKey("C");
    expect(ed.getState().mode).toBe("mx");
    const dest = join(root, "copied-from-dired");
    executeTlisp(ed, `(minibuffer-set-input "${dest}")`);
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(existsSync(join(dest, "inner", "deep.txt"))).toBe(true);
    expect(existsSync(join(root, "src", "note.txt"))).toBe(true);
    expect(String(ed.getState().statusMessage ?? "")).toContain("Copied");
    // The listing was refreshed: the copy is in it.
    expect(str(ed, "(buffer-text)")).toContain("copied-from-dired/");
  });
});
