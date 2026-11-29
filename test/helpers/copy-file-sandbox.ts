/**
 * @file copy-file-sandbox.ts
 * @description The harness of the tests of a copy (#369), in one place.
 *
 *   A private folder with one entry of every kind a path can go through; a
 *   snapshot of a tree by identity; the two ways of the copy (its
 *   synchronous and its asynchronous driver); and the hooks a test uses to
 *   play another process — before one call of the copy, or answering for it.
 */

import { expect } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copy, copySync, readDestination, type CopyHooks, type CopyOp, type CopyOutcome, type Opened } from "../../src/editor/api/file-ops.ts";
import { createStartedEditor } from "./editor-fixture.ts";

// ── the sandbox ────────────────────────────────────────────────────────────

/** A private folder with one of every kind of component a destination can go through. */
export function sandbox(): string {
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
export function drop(root: string): void {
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
export function snapshot(root: string): Map<string, string> {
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

export type Diff = { added: string[]; changed: string[]; removed: string[] };

/** What changed under a folder between two snapshots. */
export function changes(before: Map<string, string>, after: Map<string, string>): Diff {
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  const changed = [...before.keys()].filter((key) => after.has(key) && after.get(key) !== before.get(key)).sort();
  return { added, changed, removed };
}

export const NOTHING: Diff = { added: [], changed: [], removed: [] };

/** Nothing of the sandbox changed, and nothing was added. */
export function expectUntouched(root: string, before: Map<string, string>): void {
  expect(changes(before, snapshot(root))).toEqual(NOTHING);
}

// ── the two ways of the copy ───────────────────────────────────────────────

export type Args = { source: string; target: string; folder: boolean; parents: string[]; hooks?: CopyHooks };

export const DRIVERS: { name: "sync" | "async"; run: (args: Args) => CopyOutcome | Promise<CopyOutcome> }[] = [
  { name: "sync", run: (args) => copySync(args.source, args.target, args.folder, args.parents, args.hooks) },
  { name: "async", run: (args) => copy(args.source, args.target, args.folder, args.parents, args.hooks) },
];

/** What `file-copy` decides before it calls a driver: where the destination leads. */
export function plan(src: string, dest: string): Args {
  const source = realpathSync(src);
  const where = readDestination(dest);
  if (where.kind === "noPath") throw new Error(`the test's destination is no path: ${where.code}`);
  return { source, target: where.target, folder: lstatSync(source).isDirectory(), parents: where.kind === "free" ? where.parents : [] };
}

export const failure = (code: string): Error & { code: string } => Object.assign(new Error(code), { code });

/** The path a call is about. */
export function pathOf(call: CopyOp): string {
  return "path" in call ? call.path : "to" in call ? call.to : "";
}

/** Act before the n-th call of kind `op` on `path`. */
export function actBefore(op: CopyOp["op"], path: string, act: () => void, nth = 1): CopyHooks {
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
export function recorder(): { hooks: CopyHooks; ops: () => CopyOp[] } {
  const ops: CopyOp[] = [];
  return { hooks: { before: (call) => { ops.push(call); } }, ops: () => ops };
}

/** Every call a copy can make. A call that moves or writes onto a name is not among them, and none stages. */
export const THE_CALLS_OF_A_COPY = new Set<string>([
  "mkdir", "opendir", "openSource", "open", "fdentry", "fchmod", "close", "link", "read", "write", "readdir", "lstat", "readlink", "unlink", "rmdir",
]);

/** A source folder with `a.txt`, `b.txt` and `c.txt` (the copy makes them in that order). */
export function abc(root: string): string {
  mkdirSync(join(root, "abc"));
  writeFileSync(join(root, "abc", "a.txt"), "aaa");
  writeFileSync(join(root, "abc", "b.txt"), "bbb");
  writeFileSync(join(root, "abc", "c.txt"), "ccc");
  return join(root, "abc");
}

/** A relative spelling of `to` from the folder `from`. */
export function relativeTo(from: string, to: string): string {
  const a = from.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/") || ".";
}

// ── the primitive and the command ──────────────────────────────────────────

let editor: Awaited<ReturnType<typeof createStartedEditor>> | undefined;

/** One started editor for every file: the primitive keeps no state in it. */
export async function startedEditor(): Promise<Awaited<ReturnType<typeof createStartedEditor>>> {
  editor ??= await createStartedEditor("");
  return editor;
}

/** The primitive `file-copy`, through its synchronous or its asynchronous way: what it answered. */
export async function callPrimitive(src: string, dest: string, way: "sync" | "async"): Promise<{ value?: unknown; error?: string }> {
  const ed = await startedEditor();
  const form = `(file-copy ${JSON.stringify(src)} ${JSON.stringify(dest)})`;
  const answer = way === "sync" ? ed.getInterpreter().execute(form) : await ed.getInterpreter().executeAsync!(form);
  if ((answer as { _tag?: string })._tag === "Left") return { error: String((answer as { left?: { message?: string } }).left?.message) };
  return { value: (answer as { right?: { value: unknown } }).right?.value };
}

/** The T-Lisp command both dired and `M-x copy-file` use: the message it left on the status line. */
export async function callTheCommand(src: string, dest: string): Promise<string> {
  const ed = await startedEditor();
  ed.getInterpreter().execute(`(require-module editor/commands/file-ops)`);
  ed.getInterpreter().execute(`(funcall "copy-file-do" ${JSON.stringify(src)} ${JSON.stringify(dest)})`);
  return String(ed.getState().statusMessage ?? "");
}

// ── more ways to play another process ──────────────────────────────────────

/** Count creations: `mkdir`, `open` with `wx`, `link`. */
const IS_A_CREATION = new Set<string>(["mkdir", "open", "link"]);

/**
 * Make the first call that IDENTIFIES an entry fail — the one right after
 * the n-th entry of the copy was made (creations counted: folders, files
 * and links, in the order the copy makes them). With `removeFirst`, the
 * entry is removed by "somebody else" after the copy closed it and before
 * the undo's first look (a folder that is still open cannot be removed
 * on macOS).
 */
export function failIdentityAfter(creation: number, removeFirst = false): CopyHooks {
  let creations = 0;
  let made = "";
  let phase: "waiting" | "removing" | "done" = "waiting";
  return {
    before(call) {
      if (IS_A_CREATION.has(call.op)) {
        creations += 1;
        made = pathOf(call);
        return;
      }
      if (phase === "waiting" && creations === creation && (call.op === "fdentry" || call.op === "lstat")) {
        phase = removeFirst ? "removing" : "done";
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      }
      // The next look by name is the undo's first.
      if (phase === "removing" && call.op === "lstat") {
        phase = "done";
        rmSync(made, { recursive: true, force: true });
      }
    },
  };
}

/** A source folder with an inner folder, a file in it, a link and a file — in the order the copy makes them. */
export function full(root: string): string {
  const source = join(root, "full");
  mkdirSync(join(source, "inner"), { recursive: true });
  writeFileSync(join(source, "note.txt"), "the note");
  writeFileSync(join(source, "inner", "deep.txt"), "deep");
  symlinkSync("note.txt", join(source, "link.txt"));
  return source;
}

/** A file of `length` bytes with a pattern that tells every place from another. */
export function patternFile(path: string, length: number): Buffer {
  const content = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 1) content[i] = (i * 7 + (i >> 13)) % 251;
  writeFileSync(path, content);
  return content;
}

// ── what a disk keeps ──────────────────────────────────────────────────────

/** Can a NEW folder under `folder` keep its set-id bit? (Measured on macOS: dropped under `/tmp`; kept under the user's own temp folder and home folder.) */
export function diskKeepsSetId(folder: string): boolean {
  const probe = mkdtempSync(join(folder, "tmax-369-setid-"));
  try {
    chmodSync(probe, 0o2755);
    return (lstatSync(probe).mode & 0o6000) !== 0;
  } finally {
    chmodSync(probe, 0o700);
    rmSync(probe, { recursive: true, force: true });
  }
}

/** Whether the disk of the sandboxes keeps the set-id bit of a folder. Measured once. */
export const SANDBOX_KEEPS_SET_ID = diskKeepsSetId(tmpdir());

// ── a hook that knows the file the copy MADE ───────────────────────────────

/** A call that has an open file: the call and that file. */
export type OnFile = (call: CopyOp & { file: Opened }, made: Opened) => void;

/**
 * Act on the calls made on the file the copy MADE — the one its own
 * `open` answered, not a source's. The hook answers for every call so that
 * it sees what `open` answered; under the asynchronous driver it awaits
 * the call (a synchronous hook cannot know a promise's value).
 */
export function onTheMadeFile(driver: "sync" | "async", act: OnFile): CopyHooks {
  let made: Opened | undefined;
  const seen = (call: CopyOp, answer: unknown): unknown => {
    if (call.op === "open") made = answer as Opened;
    else if (made !== undefined && "file" in call && call.file === made) act(call as CopyOp & { file: Opened }, made);
    return answer;
  };
  return driver === "sync"
    ? { answer: (call, perform) => seen(call, perform()) }
    : { answer: async (call, perform) => seen(call, await perform()) };
}
