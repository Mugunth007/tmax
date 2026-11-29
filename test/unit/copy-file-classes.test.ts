/**
 * @file copy-file-classes.test.ts
 * @description #369 — the classes behind the findings of five grading rounds, each run as a whole.
 *
 *   The coach document of the branch (GRADE/369/COACH-5.md) named five
 *   classes. For each, this file runs every case of the class as one table,
 *   through both ways of the copy (the synchronous and the asynchronous):
 *
 *   1. KERNEL PATH SEMANTICS — every kind of component of a destination,
 *      with every spelling that can follow it. Run through the primitive
 *      `file-copy`, where the destination is read.
 *   2. OWNERSHIP — no entry is ever written over (each call that makes an
 *      entry refuses a taken name); a failed copy removes what it made and
 *      only that; what cannot be removed, or told from another's, is
 *      reported. Another process is played by a hook that acts before one
 *      call of the copy.
 *   3. FAILURE AND MODE INTEGRITY — the modes are the source's; a failure
 *      leaves nothing, or says what stayed.
 *   4. LINKS — a link is copied as its text; where it leads from the copy
 *      is said for each kind of text.
 *
 *   The two instants this platform leaves open are pinned at the end, by
 *   name (ADR-0331): the tests say what they are, not more.
 */

import { beforeAll, describe, test, expect } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { copy, copySync, readDestination, residueMessage, type CopyHooks, type CopyOp, type CopyOutcome } from "../../src/editor/api/file-ops.ts";
import { createStartedEditor } from "../helpers/editor-fixture.ts";

// ── the sandbox ────────────────────────────────────────────────────────────

/** A private folder with one of every kind of component a destination can go through. */
function sandbox(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-369-classes-")));
  const folder = (path: string): void => { mkdirSync(join(root, path), { recursive: true }); };
  const file = (path: string, text: string): void => writeFileSync(join(root, path), text);
  // The sources.
  folder("src/inner");
  file("src/note.txt", "the note");
  file("src/inner/deep.txt", "deep");
  symlinkSync("note.txt", join(root, "src", "link.txt"));
  file("file.txt", "a plain file");
  // The components.
  folder("folder");
  folder("else/deep");
  folder("locked");
  file("ordinary", "an ordinary file");
  folder("..hidden/src");
  file("..hidden/src/note.txt", "hidden note");
  symlinkSync(join(root, "else/deep"), join(root, "link-to-folder"));
  symlinkSync(join(root, "ordinary"), join(root, "link-to-ordinary"));
  symlinkSync(join(root, "no-such-target"), join(root, "dangling"));
  symlinkSync(join(root, "loop"), join(root, "loop"));
  chmodSync(join(root, "locked"), 0o000);
  return root;
}

/** Remove a sandbox, after opening every folder that was closed in it (a copy of a read-only source keeps its mode). */
function drop(root: string): void {
  const open = (dir: string): void => {
    let names: string[];
    try {
      chmodSync(dir, 0o700);
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (lstatSync(join(dir, name)).isDirectory()) open(join(dir, name));
    }
  };
  open(root);
  rmSync(root, { recursive: true, force: true });
}

/** One entry as a string: what tells it from another entry at the same name, and what it holds. */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, prefix: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return; // a folder that cannot be read is an entry; it has no entries here
    }
    for (const name of names) {
      const full = `${dir}/${name}`;
      const rel = `${prefix}${name}`;
      const st = lstatSync(full, { bigint: true });
      const id = `${st.dev}:${st.ino}:${st.birthtimeNs}`;
      const mode = (st.mode & 0o7777n).toString(8);
      if (st.isSymbolicLink()) out.set(rel, `link ${id} ${mode} -> ${readlinkSync(full)}`);
      else if (st.isDirectory()) {
        out.set(rel, `folder ${id} ${mode}`);
        walk(full, `${rel}/`);
      } else {
        let content: string;
        try {
          content = JSON.stringify(readFileSync(full, "utf8"));
        } catch {
          content = "unreadable";
        }
        out.set(rel, `file ${id} ${mode} ${content}`);
      }
    }
  };
  walk(root, "");
  return out;
}

type Diff = { added: string[]; changed: string[]; removed: string[] };

/** What changed under a folder between two snapshots. */
function changes(before: Map<string, string>, after: Map<string, string>): Diff {
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  const changed = [...before.keys()].filter((key) => after.has(key) && after.get(key) !== before.get(key)).sort();
  return { added, changed, removed };
}

const NOTHING: Diff = { added: [], changed: [], removed: [] };

/** Nothing of the sandbox changed, and nothing was added. */
function expectUntouched(root: string, before: Map<string, string>): void {
  expect(changes(before, snapshot(root))).toEqual(NOTHING);
}

// ── the two ways of the copy ───────────────────────────────────────────────

type Args = { source: string; target: string; folder: boolean; parents: string[]; hooks?: CopyHooks };

const DRIVERS: { name: "sync" | "async"; run: (args: Args) => CopyOutcome | Promise<CopyOutcome> }[] = [
  { name: "sync", run: (args) => copySync(args.source, args.target, args.folder, args.parents, args.hooks) },
  { name: "async", run: (args) => copy(args.source, args.target, args.folder, args.parents, args.hooks) },
];

/** One started editor for the whole file: the primitive keeps no state in it. */
let ed: Awaited<ReturnType<typeof createStartedEditor>>;
beforeAll(async () => {
  ed = await createStartedEditor("");
});

/** The primitive `file-copy`, through its synchronous or its asynchronous way: what it answered. */
async function callPrimitive(src: string, dest: string, way: "sync" | "async"): Promise<{ value?: unknown; error?: string }> {
  const form = `(file-copy ${JSON.stringify(src)} ${JSON.stringify(dest)})`;
  const answer = way === "sync" ? ed.getInterpreter().execute(form) : await ed.getInterpreter().executeAsync!(form);
  if ((answer as { _tag?: string })._tag === "Left") return { error: String((answer as { left?: { message?: string } }).left?.message) };
  return { value: (answer as { right?: { value: unknown } }).right?.value };
}

/** What `file-copy` decides before it calls a driver: where the destination leads. */
function plan(src: string, dest: string): Args {
  const source = realpathSync(src);
  const where = readDestination(dest);
  if (where.kind === "noPath") throw new Error(`the test's destination is no path: ${where.code}`);
  return { source, target: where.target, folder: lstatSync(source).isDirectory(), parents: where.kind === "free" ? where.parents : [] };
}

const failure = (code: string): Error & { code: string } => Object.assign(new Error(code), { code });

/** The path a call is about. */
function pathOf(call: CopyOp): string {
  return "path" in call ? call.path : "to" in call ? call.to : "";
}

/** Act before the n-th call of kind `op` on `path`. */
function actBefore(op: CopyOp["op"], path: string, act: () => void, nth = 1): CopyHooks {
  let seen = 0;
  return {
    before(call) {
      if (call.op !== op || pathOf(call) !== path) return;
      seen += 1;
      if (seen === nth) act();
    },
  };
}

/** Record every call the copy makes, in order. */
function recorder(): { hooks: CopyHooks; ops: () => CopyOp[] } {
  const ops: CopyOp[] = [];
  return { hooks: { before: (call) => { ops.push(call); } }, ops: () => ops };
}

/** Every call a copy can make. A call that moves or writes onto a name is not among them, and none stages. */
const THE_CALLS_OF_A_COPY = new Set<string>([
  "mkdir", "open", "fdentry", "copyInto", "fchmod", "close", "link", "readdir", "lstat", "readlink", "chmod", "unlink", "rmdir",
]);

/** A source folder with `a.txt`, `b.txt` and `c.txt` (the copy makes them in that order). */
function abc(root: string): string {
  mkdirSync(join(root, "abc"));
  writeFileSync(join(root, "abc", "a.txt"), "aaa");
  writeFileSync(join(root, "abc", "b.txt"), "bbb");
  writeFileSync(join(root, "abc", "c.txt"), "ccc");
  return join(root, "abc");
}

// ── 1. kernel path semantics ───────────────────────────────────────────────

describe("#369 class 1 — kernel path semantics: every kind of component, every spelling after it", () => {
  type Outcome = { kind: "copied"; lands: string } | { kind: "refused" };
  type Spelling = { text: string; folder: Outcome; file?: Outcome };
  type Row = { name: string; component: string; spellings: Spelling[] };

  const copied = (lands: string): Outcome => ({ kind: "copied", lands });
  const refused = (): Outcome => ({ kind: "refused" });
  const both = (text: string, outcome: Outcome): Spelling => ({ text, folder: outcome, file: outcome });
  const refuse = (text: string): Spelling => both(text, refused());
  const copyTo = (text: string, lands: string): Spelling => both(text, copied(lands));

  const ROWS: Row[] = [
    { name: "a folder", component: "folder", spellings: [copyTo("name", "folder/name"), copyTo("./name", "folder/name"), copyTo("../name", "name"), refuse("."), refuse("..")] },
    { name: "a link to a folder", component: "link-to-folder", spellings: [copyTo("name", "else/deep/name"), copyTo("./name", "else/deep/name"), copyTo("../name", "else/name"), refuse("."), refuse("..")] },
    { name: "a plain file", component: "ordinary", spellings: ["name", "./name", "../name", ".", ".."].map(refuse) },
    { name: "a link to a plain file", component: "link-to-ordinary", spellings: ["name", "./name", "../name", ".", ".."].map(refuse) },
    { name: "a component that is not there", component: "missing", spellings: [
      // The folders of the written path are made for a folder; a plain file needs its folder.
      { text: "name", folder: copied("missing/name"), file: refused() },
      ...["../name", "./../name", "..", "."].map(refuse),
    ] },
    { name: "a link that leads nowhere", component: "dangling", spellings: ["name", "../name", "./../name", ".."].map(refuse) },
    { name: "a link loop", component: "loop", spellings: ["name", "../name"].map(refuse) },
    { name: "a folder that cannot be read", component: "locked", spellings: ["name", "../name"].map(refuse) },
  ];

  for (const driver of DRIVERS) {
    for (const row of ROWS) {
      for (const spelling of row.spellings) {
        for (const sourceKind of ["folder", "file"] as const) {
          const expected = sourceKind === "folder" ? spelling.folder : spelling.file ?? spelling.folder;
          test(`${driver.name}: ${row.name} / ${spelling.text}, a ${sourceKind} as the source: ${expected.kind}`, async () => {
            const root = sandbox();
            try {
              const src = join(root, sourceKind === "folder" ? "src" : "file.txt");
              const dest = `${root}/${row.component}/${spelling.text}`;
              const where = readDestination(dest);
              const before = snapshot(root);
              const answer = await callPrimitive(src, dest, driver.name);
              const diff = changes(before, snapshot(root));
              expect(diff.changed, "nothing that was there changed").toEqual([]);
              expect(diff.removed, "nothing that was there is gone").toEqual([]);
              if (expected.kind === "copied") {
                expect(where.kind).toBe("free");
                expect(answer).toEqual({ value: true });
                const lands = join(root, expected.lands);
                expect(lstatSync(lands).isSymbolicLink(), "the copy is not a link").toBe(false);
                if (sourceKind === "folder") {
                  expect(readdirSync(lands).sort()).toEqual(["inner", "link.txt", "note.txt"]);
                  expect(readlinkSync(join(lands, "link.txt")).toString()).toBe("note.txt");
                }
                else expect(readFileSync(lands, "utf8")).toBe("a plain file");
                // Everything new is the copy, or a folder made to hold it.
                const holders = where.kind === "free" ? where.parents.map((parent) => parent.slice(root.length + 1)) : [];
                for (const added of diff.added) expect(added === expected.lands || added.startsWith(`${expected.lands}/`) || holders.includes(added), added).toBe(true);
              } else {
                // A plain false, and nothing made.
                expect(answer, "not copied").toEqual({ value: false });
                expect(diff.added, "nothing was made").toEqual([]);
                if (where.kind === "free") {
                  // The one refusal that is neither the kernel's nor a taken name: a plain file needs its folder.
                  expect(sourceKind).toBe("file");
                  expect(where.parents.length > 0).toBe(true);
                }
              }
            } finally {
              drop(root);
            }
          });
        }
      }
    }
  }

  // The spellings that are about the last component, the separators, or the whole path.
  const WHOLE: { name: string; src: string; dest: (root: string) => string; kind: "copied" | "refused" | "inside"; lands?: string }[] = [
    { name: "a destination written with two slashes in a row", src: "src", dest: (root) => `${root}//double`, kind: "copied", lands: "double" },
    { name: "a FOLDER as the source, to a destination written with a trailing slash", src: "src", dest: (root) => `${root}/with-slash/`, kind: "copied", lands: "with-slash" },
    { name: "a plain file as the source, to a destination written with a trailing slash", src: "file.txt", dest: (root) => `${root}/with-slash/`, kind: "refused" },
    { name: "a plain file as the source, to a name that merely ENDS in a backslash (a character of the name)", src: "file.txt", dest: (root) => `${root}/ends-with-backslash\\`, kind: "copied", lands: "ends-with-backslash\\" },
    { name: "the root", src: "src", dest: () => "/", kind: "refused" },
    { name: "a destination beside the source, in a folder whose name starts with two dots", src: "..hidden/src", dest: (root) => join(root, "..hidden", "copy"), kind: "copied", lands: "..hidden/copy" },
    { name: "a destination inside the source, in a folder whose name starts with two dots", src: "..hidden/src", dest: (root) => join(root, "..hidden", "src", "copy"), kind: "inside" },
    { name: "the source itself, spelled through its folder and a dot", src: "src", dest: (root) => `${join(root, "src")}/.`, kind: "inside" },
    { name: "the parent of the source, spelled through the source and `..`", src: "src", dest: (root) => `${join(root, "src")}/..`, kind: "refused" },
  ];
  for (const driver of DRIVERS) {
    for (const row of WHOLE) {
      test(`${driver.name}: ${row.name}: ${row.kind}`, async () => {
        const root = sandbox();
        try {
          const src = join(root, row.src);
          const dest = row.dest(root);
          const before = snapshot(root);
          if (row.lands?.endsWith("\\")) {
            // The T-Lisp reader reads a backslash its own way: this one spelling goes to the driver.
            expect(await driver.run(plan(src, dest))).toEqual(row.kind === "copied" ? { ok: true } : { ok: false, residue: [] });
          } else {
            const answer = await callPrimitive(src, dest, driver.name);
            if (row.kind === "inside") expect(answer.error).toContain("inside the source");
            else expect(answer).toEqual({ value: row.kind === "copied" });
          }
          const diff = changes(before, snapshot(root));
          expect(diff.changed).toEqual([]);
          expect(diff.removed).toEqual([]);
          if (row.kind !== "copied") expect(diff.added).toEqual([]);
          else for (const added of diff.added) expect(added === row.lands || added.startsWith(`${row.lands}/`), added).toBe(true);
        } finally {
          drop(root);
        }
      });
    }
  }
});

// ── 2. ownership ───────────────────────────────────────────────────────────

describe("#369 class 2 — nothing is written over an entry; a failed copy removes what it made and only that", () => {
  /** An entry somebody else has at a name: how it is made at `at`, and a string that says what it holds. */
  const TAKEN: { name: string; make: (at: string) => void; holds: (at: string) => unknown }[] = [
    { name: "a file", make: (at) => writeFileSync(at, "user"), holds: (at) => readFileSync(at, "utf8") },
    { name: "an empty folder", make: (at) => mkdirSync(at), holds: (at) => readdirSync(at) },
    { name: "a folder with a file", make: (at) => { mkdirSync(at); writeFileSync(`${at}/user.txt`, "user"); }, holds: (at) => readdirSync(at) },
    { name: "a link to a folder", make: (at) => symlinkSync("else", at), holds: (at) => readlinkSync(at) },
    { name: "a link that leads nowhere", make: (at) => symlinkSync("nope", at), holds: (at) => readlinkSync(at) },
  ];

  for (const driver of DRIVERS) {
    for (const taken of TAKEN) {
      test(`${driver.name}: the destination is ${taken.name}: refused by the call that would make the copy, and it is the same entry afterwards`, async () => {
        const root = sandbox();
        try {
          const source = abc(root);
          const target = join(root, "the-copy");
          taken.make(target);
          const before = snapshot(root);
          expect(await driver.run(plan(source, target))).toEqual({ ok: false, residue: [] });
          expectUntouched(root, before);
        } finally {
          drop(root);
        }
      });

      test(`${driver.name}: somebody puts ${taken.name} at the destination between the look and the make: refused, and it stays as it was put`, async () => {
        const root = sandbox();
        try {
          const source = abc(root);
          const target = join(root, "the-copy");
          // The same entry beside it, to know what the put entry holds.
          const twin = join(root, "the-twin");
          taken.make(twin);
          const put = taken.holds(twin);
          const { hooks: log, ops } = recorder();
          const act = actBefore("mkdir", target, () => taken.make(target));
          const outcome = await driver.run({ ...plan(source, target), hooks: { before: (call) => { log.before?.(call); act.before?.(call); } } });
          expect(outcome).toEqual({ ok: false, residue: [] });
          // The calls stopped at the one that would have made the destination.
          expect(ops().map((call) => call.op)).toEqual(["lstat", "mkdir"]);
          expect(taken.holds(target)).toEqual(put);
          expect(readdirSync(source).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
        } finally {
          drop(root);
        }
      });
    }

    for (const sourceKind of ["folder", "file"] as const) {
      test(`${driver.name}: a ${sourceKind} source: the calls the copy makes — each entry made by a call that refuses a taken name, nothing staged, nothing moved onto a name`, async () => {
        const root = sandbox();
        try {
          const src = sourceKind === "folder" ? join(root, "src") : join(root, "file.txt");
          const target = join(root, "made");
          const { hooks, ops } = recorder();
          expect(await driver.run({ ...plan(src, target), hooks })).toEqual({ ok: true });
          const kinds = ops().map((call) => call.op);
          for (const kind of kinds) expect(THE_CALLS_OF_A_COPY.has(kind), kind).toBe(true);
          if (sourceKind === "file") {
            // Made through a descriptor of its own; its mode put on through the same descriptor.
            expect(kinds).toEqual(["lstat", "open", "fdentry", "copyInto", "fchmod", "close"]);
          } else {
            // The destination folder: made, then identified, then filled.
            expect(kinds.slice(0, 3)).toEqual(["lstat", "mkdir", "lstat"]);
            expect(kinds).toContain("open");
            expect(kinds).toContain("link");
          }
          expect(readdirSync(root).filter((name) => name.includes("tmax-copy"))).toEqual([]);
        } finally {
          drop(root);
        }
      });
    }

    test(`${driver.name}: somebody puts a file at the name of a file of the copy before it is made: that file stays, the entries the copy made go, and the folder that holds the foreign file is reported`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const foreign = join(target, "b.txt");
        const hooks = actBefore("open", foreign, () => writeFileSync(foreign, "user"));
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [target] });
        expect(readdirSync(target)).toEqual(["b.txt"]);
        expect(readFileSync(foreign, "utf8")).toBe("user");
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: somebody puts a file into the folder of the copy just before the undo removes that folder: the file stays with its folder, and the folder is reported`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        // The copy fails on c.txt; the undo removes b.txt, then a.txt, then is about to remove the folder.
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open" && call.path === join(target, "c.txt")) throw failure("EIO");
          if (call.op === "unlink" && call.path === join(target, "b.txt")) writeFileSync(join(target, "user.txt"), "user");
        } };
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [target] });
        expect(readdirSync(target)).toEqual(["user.txt"]);
        expect(readFileSync(join(target, "user.txt"), "utf8")).toBe("user");
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a folder made to hold the destination, replaced by somebody else's before the undo looks at it: not removed, not reported`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const dest = join(root, "p1", "p2", "the-copy");
        const p1 = join(root, "p1");
        const p2 = join(root, "p1", "p2");
        // The copy fails on its first file. In the undo, the second look at p2 is the first look of the
        // undo: p2 (with the copy inside) is moved away by its name, and another folder is put there.
        let looks = 0;
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open") throw failure("EIO");
          if (call.op === "lstat" && call.path === p2) looks += 1;
          if (call.op === "lstat" && call.path === p2 && looks === 2) { renameSync(p2, join(root, "moved-away")); mkdirSync(p2); }
        } };
        // p1 is the copy's, and holds somebody's p2: it stays, and is said.
        expect(await driver.run({ ...plan(source, dest), hooks })).toEqual({ ok: false, residue: [p1] });
        expect(readdirSync(p2)).toEqual([]);
        expect(readdirSync(p1)).toEqual(["p2"]);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: the destination folder replaced by somebody else's before its final mode is put on: the mode is not put on the replacement`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "read-only");
        mkdirSync(join(source, "inner"), { recursive: true });
        writeFileSync(join(source, "inner", "deep.txt"), "deep");
        chmodSync(join(source, "inner"), 0o555);
        chmodSync(source, 0o555);
        const target = join(root, "the-copy");
        const moved = join(root, "moved-away");
        // The second look at the destination folder is the one before its final mode.
        const act = actBefore("lstat", target, () => { renameSync(target, moved); mkdirSync(target, 0o755); }, 2);
        const { hooks: log, ops } = recorder();
        const outcome = await driver.run({ ...plan(source, target), hooks: { before: (call) => { act.before?.(call); log.before?.(call); } } });
        expect(outcome).toEqual({ ok: true });
        expect(ops().filter((call) => call.op === "chmod" && call.path === target)).toEqual([]);
        expect(lstatSync(target).mode & 0o777).toBe(0o755);
      } finally {
        drop(root);
      }
    });
  }
});

// ── 3. failure and mode integrity ──────────────────────────────────────────

describe("#369 class 3 — failure and mode integrity: the modes are the source's; a failure leaves nothing, or says what stayed", () => {
  for (const driver of DRIVERS) {
    for (const mode of [0o755, 0o750, 0o555]) {
      for (const inner of [0o755, 0o555]) {
        test(`${driver.name}: the copy of a folder in ${mode.toString(8)} with a folder in ${inner.toString(8)} inside has those modes, and the source keeps its own`, async () => {
          const root = sandbox();
          try {
            const source = join(root, "modes");
            mkdirSync(join(source, "inner"), { recursive: true });
            writeFileSync(join(source, "a.txt"), "a");
            writeFileSync(join(source, "inner", "deep.txt"), "deep");
            chmodSync(join(source, "inner"), inner);
            chmodSync(source, mode);
            const target = join(root, "the-copy");
            const args = plan(source, target);
            try {
              expect(await driver.run(args)).toEqual({ ok: true });
              expect(lstatSync(target).mode & 0o777).toBe(mode);
              expect(lstatSync(join(target, "inner")).mode & 0o777).toBe(inner);
              expect(readFileSync(join(target, "inner", "deep.txt"), "utf8")).toBe("deep");
              expect(lstatSync(source).mode & 0o777).toBe(mode);
              expect(lstatSync(join(source, "inner")).mode & 0o777).toBe(inner);
            } finally {
              chmodSync(join(source, "inner"), 0o755);
              chmodSync(source, 0o755);
            }
          } finally {
            drop(root);
          }
        });
      }
    }

    for (const mode of [0o644, 0o640, 0o600, 0o664, 0o755]) {
      test(`${driver.name}: a plain file in ${mode.toString(8)} is copied in ${mode.toString(8)} (the umask takes nothing)`, async () => {
        const root = sandbox();
        try {
          const source = join(root, "a-file");
          writeFileSync(source, "content");
          chmodSync(source, mode);
          const target = join(root, "the-copy");
          expect(await driver.run(plan(source, target))).toEqual({ ok: true });
          expect(lstatSync(target).mode & 0o7777).toBe(mode);
          expect(readFileSync(target, "utf8")).toBe("content");
        } finally {
          drop(root);
        }
      });
    }

    test(`${driver.name}: a file many blocks long is copied whole`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "big");
        const content = Buffer.alloc(2_500_000);
        for (let i = 0; i < content.length; i += 1) content[i] = i % 251;
        writeFileSync(source, content);
        const target = join(root, "the-copy");
        expect(await driver.run(plan(source, target))).toEqual({ ok: true });
        expect(readFileSync(target).equals(content)).toBe(true);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a source folder that cannot be read (000): the copy fails and leaves nothing`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "closed");
        mkdirSync(source);
        writeFileSync(join(source, "a.txt"), "a");
        const args = plan(source, join(root, "p1", "the-copy"));
        chmodSync(source, 0o000);
        try {
          expect(await driver.run(args)).toEqual({ ok: false, residue: [] });
          expect(readdirSync(root).includes("p1")).toBe(false);
        } finally {
          chmodSync(source, 0o700);
        }
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a file the copy cannot read: the copy fails and leaves nothing — not the half of the copy, not the folders made to hold it`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "with-secret");
        mkdirSync(join(source, "inner"), { recursive: true });
        writeFileSync(join(source, "inner", "a.txt"), "a");
        const secret = join(source, "secret.txt");
        writeFileSync(secret, "secret");
        chmodSync(secret, 0o000);
        const target = join(root, "p1", "p2", "the-copy");
        const args = plan(source, target);
        const before = snapshot(root);
        try {
          expect(await driver.run(args)).toEqual({ ok: false, residue: [] });
          expectUntouched(root, before);
        } finally {
          chmodSync(secret, 0o600);
        }
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a failure while the file of the copy is written: the file is removed and the failure is clean`, async () => {
      const root = sandbox();
      try {
        const target = join(root, "the-copy");
        const hooks = actBefore("copyInto", "", () => { throw failure("ENOSPC"); });
        expect(await driver.run({ ...plan(join(root, "file.txt"), target), hooks })).toEqual({ ok: false, residue: [] });
        expect(readdirSync(root).includes("the-copy")).toBe(false);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a failure after one folder got its final read-only mode: that folder is opened again and everything goes`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "tree");
        mkdirSync(join(source, "one", "two"), { recursive: true });
        writeFileSync(join(source, "one", "a.txt"), "a");
        writeFileSync(join(source, "one", "two", "b.txt"), "b");
        chmodSync(join(source, "one", "two"), 0o555);
        chmodSync(join(source, "one"), 0o555);
        chmodSync(source, 0o555);
        const target = join(root, "the-copy");
        const args = plan(source, target);
        const before = snapshot(root);
        // The deepest folder gets its mode; the next mode (of `one`) fails.
        const hooks = actBefore("chmod", join(target, "one"), () => { throw failure("EIO"); });
        try {
          expect(await driver.run({ ...args, hooks })).toEqual({ ok: false, residue: [] });
          expectUntouched(root, before);
        } finally {
          chmodSync(join(source, "one", "two"), 0o755);
          chmodSync(join(source, "one"), 0o755);
          chmodSync(source, 0o755);
        }
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a failure while the last folder gets its final read-only mode: the folders that have it are opened again and everything goes`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "tree");
        mkdirSync(join(source, "inner"), { recursive: true });
        writeFileSync(join(source, "inner", "deep.txt"), "deep");
        writeFileSync(join(source, "z-last.txt"), "z");
        chmodSync(join(source, "inner"), 0o555);
        chmodSync(source, 0o555);
        const target = join(root, "the-copy");
        const args = plan(source, target);
        const before = snapshot(root);
        // The inner folder has its read-only mode; the mode of the root fails.
        const hooks = actBefore("chmod", target, () => { throw failure("EIO"); });
        try {
          expect(await driver.run({ ...args, hooks })).toEqual({ ok: false, residue: [] });
          expectUntouched(root, before);
        } finally {
          chmodSync(join(source, "inner"), 0o755);
          chmodSync(source, 0o755);
        }
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: the identity of a made entry that cannot be read in the undo: the entry is not removed, and is reported with what holds it`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const a = join(target, "a.txt");
        // The copy fails on b.txt; the undo looks at a.txt and cannot.
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open" && call.path === join(target, "b.txt")) throw failure("EIO");
          if (call.op === "lstat" && call.path === a) throw failure("EIO");
        } };
        // a.txt stays, so the folder that holds it stays too: both are said.
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [a, target] });
        expect(readdirSync(target)).toEqual(["a.txt"]);
        expect(readFileSync(a, "utf8")).toBe("aaa");
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a removal that fails in the undo is reported, never passed for nothing`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const a = join(target, "a.txt");
        // The copy fails on b.txt; the undo cannot remove a.txt, so the folder cannot go either.
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open" && call.path === join(target, "b.txt")) throw failure("EIO");
          if (call.op === "unlink" && call.path === a) throw failure("EACCES");
        } };
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [a, target] });
        expect(readdirSync(target)).toEqual(["a.txt"]);
        expect(readFileSync(a, "utf8")).toBe("aaa");
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a file the copy made and could not identify: it is not removed, and is reported`, async () => {
      const root = sandbox();
      try {
        const target = join(root, "the-copy");
        const hooks = actBefore("fdentry", "", () => { throw failure("EIO"); });
        expect(await driver.run({ ...plan(join(root, "file.txt"), target), hooks })).toEqual({ ok: false, residue: [target] });
        // The file is there, empty: made by the copy, which could not tell it from another's.
        expect(readFileSync(target, "utf8")).toBe("");
      } finally {
        drop(root);
      }
    });
  }

  test("through the T-Lisp primitive: a copy that failed cleanly is a plain false, both ways", async () => {
    const root = sandbox();
    try {
      const target = join(root, "taken");
      mkdirSync(target);
      expect(await callPrimitive(join(root, "src"), target, "sync")).toEqual({ value: false });
      expect(await callPrimitive(join(root, "src"), target, "async")).toEqual({ value: false });
      expect(readdirSync(target)).toEqual([]);
    } finally {
      drop(root);
    }
  });

  test("through the T-Lisp command: an error of the primitive is shown after the command's own words — the way a copy that left something behind is named", async () => {
    const root = sandbox();
    try {
      // The one error the primitive answers without a hook: a destination inside the source.
      ed.getInterpreter().execute(`(require-module editor/commands/file-ops)`);
      ed.getInterpreter().execute(`(funcall "copy-file-do" "${join(root, "src")}" "${join(root, "src", "x")}")`);
      const status = String(ed.getState().statusMessage ?? "");
      expect(status).toContain("copy-file: failed to copy");
      expect(status).toContain("inside the source");
    } finally {
      drop(root);
    }
  });

  test("the message of a copy that left something behind names what stayed, and the primitive answers it as an error, not as a false", () => {
    expect(residueMessage(["/a/b", "/a"])).toBe("file-copy: the copy failed and could not be removed — left behind: /a/b, /a");
  });
});

// ── 4. links ───────────────────────────────────────────────────────────────

/** A relative spelling of `to` from the folder `from`. */
function relativeTo(from: string, to: string): string {
  const a = from.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/") || ".";
}

describe("#369 class 4 — a link is copied as its text; where it leads from the copy is said for each kind of text", () => {
  /** A link of the source, at `at` (inside the source), and whether it leads to the ORIGINAL or to the COPY once it is copied. */
  const LINKS: { name: string; at: string; text: (root: string, source: string) => string; leadsTo: "the original" | "the copy" }[] = [
    { name: "a relative link to a file of the source, from the source's root", at: "the-link", text: () => "note.txt", leadsTo: "the copy" },
    { name: "a relative link to a file of the source, from a folder inside it", at: "inner/the-link", text: (_root, source) => relativeTo(join(source, "inner"), join(source, "note.txt")), leadsTo: "the copy" },
    { name: "an absolute link to a file of the source", at: "the-link", text: (_root, source) => join(source, "note.txt"), leadsTo: "the original" },
    { name: "a relative link to a file outside the source (the copy lies beside the source)", at: "the-link", text: (root, source) => relativeTo(source, join(root, "outside.txt")), leadsTo: "the original" },
    { name: "a relative link that leaves the source and comes back into it by the source's name", at: "inner/the-link", text: (root, source) => `${relativeTo(join(source, "inner"), root)}/${basename(source)}/note.txt`, leadsTo: "the original" },
  ];
  for (const driver of DRIVERS) {
    for (const link of LINKS) {
      test(`${driver.name}: ${link.name}: the text is kept, and it leads to ${link.leadsTo}`, async () => {
        const root = sandbox();
        try {
          const source = join(root, "links");
          mkdirSync(join(source, "inner"), { recursive: true });
          writeFileSync(join(source, "note.txt"), "the note");
          writeFileSync(join(root, "outside.txt"), "outside");
          symlinkSync(link.text(root, source), join(source, link.at));
          const target = join(root, "the-copy");
          expect(await driver.run(plan(source, target))).toEqual({ ok: true });
          const copiedLink = join(target, link.at);
          expect(lstatSync(copiedLink).isSymbolicLink()).toBe(true);
          expect(readlinkSync(copiedLink)).toBe(readlinkSync(join(source, link.at)));
          expect(realpathSync(copiedLink)).toBe(link.leadsTo === "the original" ? realpathSync(join(source, link.at)) : join(target, "note.txt"));
        } finally {
          drop(root);
        }
      });
    }
  }
});

// ── the two instants this platform leaves open ─────────────────────────────

describe("#369 — the two instants Bun gives no call for (ADR-0331), pinned as what they are", () => {
  for (const driver of DRIVERS) {
    test(`${driver.name}: a folder of the copy removed and replaced between the call that makes it and the call that identifies it is filled as if it were the copy`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        let foreign: bigint | undefined;
        const hooks = actBefore("lstat", target, () => { rmSync(target, { recursive: true }); mkdirSync(target); foreign = lstatSync(target, { bigint: true }).ino; });
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: true });
        expect(lstatSync(target, { bigint: true }).ino).toBe(foreign as bigint);
        expect(readdirSync(target).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: an empty folder of the copy removed and replaced between the look before its removal and the removal is removed`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        // The copy fails on b.txt; a.txt is removed; then the look before the folder's removal, and the removal.
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open" && call.path === join(target, "b.txt")) throw failure("EIO");
          if (call.op === "rmdir" && call.path === target) { rmSync(target, { recursive: true }); mkdirSync(target); }
        } };
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [] });
        expect(readdirSync(root).includes("the-copy")).toBe(false);
      } finally {
        drop(root);
      }
    });
  }
});
