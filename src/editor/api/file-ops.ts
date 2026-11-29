/**
 * @file file-ops.ts
 * @description File operations for T-Lisp editor API
 */

import * as fs from 'fs';
import { dirname, isAbsolute, join, parse, relative, sep } from 'path';
import type { EvalContext, TLispValue, TLispFunctionImpl } from "../../tlisp/types.ts";
import { createNil, createNumber, createString, createBoolean, createList, createSymbol, createHashmap, createPromise } from "../../tlisp/values.ts";
import { Either } from "../../utils/task-either.ts";
import { validateArgsCount, validateArgType } from "../../utils/validation.ts";
import { createValidationError } from "../../error/types.ts";
import { AppError } from "../../error/types.ts";
import { isAsyncMode } from "../../tlisp/async.ts";
import { runModel, setModelField, type EditorModelAccess } from "./state-context.ts";
import { withoutLoneHalves } from "../../core/character-units.ts";

/**
 * T-Lisp function implementation that returns Either for error handling
 */
export type TLispFunctionWithEither = (args: TLispValue[]) => Either<AppError, TLispValue>;

function fsRuntimeError(operation: string, path: string, error: unknown): AppError {
  const message = error instanceof Error ? error.message : String(error);
  return {
    type: "EvalError",
    variant: "RuntimeError",
    message: `${operation}: ${message}`,
    details: { operation, path, error: message },
  };
}

/**
 * Expand a leading `~` to $HOME for every path-taking builtin (#275).
 * read-file-content always did this inline; the write/mkdir/stat ops did not,
 * so the same path string resolved differently per op — a `~/journal` dir
 * read from $HOME but wrote into a literal `./~/`. Non-`~` paths are
 * byte-identical (regex no-op). Trailing `~` (backup suffix in file-copy)
 * is untouched — only the LEADING tilde is a home reference.
 */
/**
 * Where a destination of a copy leads (#369), read component by component
 * as the kernel reads it — the rule of #376 for what a path names.
 *
 * - Every component is read in order: a link is followed as soon as the
 *   path reaches it, and a `..` after it is the parent of what the path
 *   has reached by then.
 * - `.` and `..` need a folder before them. After a component that is
 *   not there they are no path at all (the kernel answers ENOENT); after
 *   a plain file, ENOTDIR.
 * - From the first component that is not there, the rest is kept as
 *   written: those are the folders a copy of a folder may make.
 * - An entry that is there but leads nowhere (a dead link, a loop), or a
 *   folder that cannot be read, is a dead end: not a missing component.
 * - The last name is never followed (a link of that name is a taken
 *   destination, not a folder to write into).
 *
 * `path.resolve` and `path.join` on the whole path are not used: both
 * fold `..` on the written characters and would name another folder.
 */
export type Destination =
  /** No entry has that name. `parents` are the folders of the written path that do not exist, the outermost first. */
  | { kind: "free"; target: string; parents: string[]; folderAsked: boolean }
  /** An entry has that name: a file, a folder, or a link (also one that leads nowhere). */
  | { kind: "taken"; target: string }
  /** The kernel would refuse the path itself. */
  | { kind: "noPath"; code: string };

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code ?? String(error);
}

export function readDestination(dest: string): Destination {
  const absolute = isAbsolute(dest) ? dest : `${process.cwd()}${sep}${dest}`;
  const root = parse(absolute).root;
  const names = absolute.slice(root.length).split(sep).filter((part) => part !== "");
  const last = names[names.length - 1];
  const isFolder = (path: string): boolean => {
    try { return fs.statSync(path).isDirectory(); } catch { return false; }
  };
  let current = root;
  let missing = false;
  const parents: string[] = [];
  for (const part of names.slice(0, -1)) {
    if (part === "." || part === "..") {
      if (missing) return { kind: "noPath", code: "ENOENT" };
      if (!isFolder(current)) return { kind: "noPath", code: "ENOTDIR" };
      if (part === "..") current = dirname(current);
      continue;
    }
    const next = join(current, part);
    if (missing) {
      parents.push(next);
      current = next;
      continue;
    }
    try {
      fs.lstatSync(next);
    } catch (error) {
      if (codeOf(error) !== "ENOENT") return { kind: "noPath", code: codeOf(error) };
      missing = true;
      parents.push(next);
      current = next;
      continue;
    }
    // The real name of the component: a link is followed, and on a disk that
    // tells `SRC` from `src` by nothing, the name it has there.
    try {
      current = fs.realpathSync.native(next);
    } catch (error) {
      return { kind: "noPath", code: codeOf(error) };
    }
  }
  if (last === undefined) return { kind: "taken", target: root };
  if (last === "." || last === "..") {
    if (missing) return { kind: "noPath", code: "ENOENT" };
    if (!isFolder(current)) return { kind: "noPath", code: "ENOTDIR" };
    return { kind: "taken", target: last === ".." ? dirname(current) : current };
  }
  // No `..` can follow a missing component here, so `join` folds nothing.
  const target = join(current, last);
  const folderAsked = /\/$/.test(dest);
  if (missing) return { kind: "free", target, parents, folderAsked };
  let entry: fs.Stats;
  try {
    entry = fs.lstatSync(target);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { kind: "free", target, parents, folderAsked };
    return { kind: "noPath", code: codeOf(error) };
  }
  // A trailing separator asks for a FOLDER. Measured on macOS: `stat` of a
  // plain file written with one answers ENOTDIR; of a link that leads
  // nowhere, ENOENT; of a link to a plain file, the file itself. The
  // reader answers as `stat` does; in every case an entry has the name.
  if (folderAsked) {
    if (entry.isSymbolicLink()) {
      try {
        fs.statSync(target);
      } catch (error) {
        return { kind: "noPath", code: codeOf(error) };
      }
    } else if (!entry.isDirectory()) {
      return { kind: "noPath", code: "ENOTDIR" };
    }
  }
  return { kind: "taken", target };
}

/**
 * #369: is `dest` the source itself or inside it — judged on where both
 * really lead, so a link on the way is seen. `..` and `../x` leave the
 * source; a folder merely NAMED `..hidden` is inside it.
 */
function destinationInsideSource(source: string, dest: string): boolean {
  const rel = relative(source, dest);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// ── #369: how a copy is made ───────────────────────────────────────────────
//
// One procedure decides every call (`copySteps`): what is made, in what
// order the bytes are read and written, and what the undo does. Two
// drivers perform the calls, one with the synchronous functions of `fs`
// and one with the promise functions; neither decides anything. A test
// can act before any call, or answer for it (`CopyHooks`).
//
// Three rules:
//
// 1. NO ENTRY IS WRITTEN OVER. Every entry of the copy is made by a call
//    that refuses a taken name in the kernel: `mkdir` for a folder,
//    `open` with `wx` for a file, `symlink` for a link. The copy has no
//    call that moves anything onto a name and none that copies onto a
//    name: there is no look before a write that another process could
//    slip an entry into.
// 2. EVERY ENTRY MADE IS WRITTEN DOWN FIRST (`note`), before the call
//    that identifies it — WITH ITS NAME: the undo looks at that name
//    only. An entry whose identity was not read is not removed, and its
//    name is reported. An entry is removed only while the entry at its
//    name is still the one the copy made (same device, inode and time of
//    birth); an entry somebody else put at the name is left alone, and
//    so is whatever somebody put into a folder of the copy. An entry of
//    the copy that somebody else moved to another name is not found and
//    not named (`CopyOutcome`).
// 3. THE MODE OF A MADE FOLDER IS PUT ON THROUGH A DESCRIPTOR of that
//    folder (`modeOf`): the folder is opened, identified through the
//    descriptor, and changed through the same descriptor — so the folder
//    changed is the folder identified, whatever sits at the name later.
//    A file is identified and given its mode through the descriptor its
//    own `open` gave.
// 4. A SOURCE ENTRY IS FOUND TO BE THE ENTRY IT WAS SEEN TO BE before
//    anything is made from it (`fill`): it is looked at, opened as what
//    it was seen to be (a link not followed), and identified through the
//    descriptor. Is it another entry, the copy fails. A file is read
//    through that same descriptor.
//
// What is left to the name of a path, and said in ADR-0331 — of the copy:
// (a) a folder or a link is identified in the call after the call that
// makes it — one removed and replaced in that instant is taken for the
// copy's; (b) a child is reached through the name of its parent — a
// parent replaced in the meantime is filled; (c) "is it still my entry"
// and "remove it" are two calls (`unlink` and `rmdir` work by name only)
// — an entry replaced between them is removed. A folder that is not
// empty is never removed (`rmdir` refuses it). Of the source: (d) its
// root is resolved by name before the first look; (e) the children of a
// folder of it are listed through its name (`readdir` works by name
// only), and each child is looked at through that name; (f) a link of it
// is read by name — looked at, read, looked at again; (g) a file of it
// changed in place while it is read is copied as it changes.

/** One entry of a tree: what tells it from another entry at the same name. */
export interface Entry {
  dev: number;
  ino: number;
  born: number;
  folder: boolean;
  link: boolean;
  file: boolean;
  mode: number;
}

/** An open file or folder of the copy: its descriptor, and its handle under the asynchronous driver. */
export interface Opened {
  fd: number;
  handle?: fs.promises.FileHandle;
}

/** One call the copy makes. A driver performs it; a hook can act before it or answer for it. */
export type CopyOp =
  | { op: "mkdir"; path: string; mode: number }
  | { op: "opendir"; path: string }
  | { op: "open"; path: string; mode: number }
  | { op: "fdentry"; file: Opened }
  | { op: "fchmod"; file: Opened; mode: number }
  | { op: "close"; file: Opened }
  | { op: "link"; text: string; to: string }
  | { op: "openSource"; path: string; folder: boolean }
  | { op: "read"; source: Opened; block: Buffer }
  | { op: "write"; file: Opened; block: Buffer; offset: number; length: number }
  | { op: "readdir"; path: string }
  | { op: "lstat"; path: string }
  | { op: "readlink"; path: string }
  | { op: "unlink"; path: string }
  | { op: "rmdir"; path: string };

/**
 * What a copy ended in. `residue` names the RECORDED NAMES of the copy at
 * which an entry stayed or could not be told from another's — the undo
 * looks at those names only: an entry of the copy moved by somebody else
 * to another name is not found, and an empty `residue` does not say that
 * no entry of the copy remains elsewhere. `reason` says why the copy was
 * refused (an entry of the source the copy cannot make).
 */
export type CopyOutcome = { ok: true } | { ok: false; residue: string[]; reason?: string };

export interface CopyHooks {
  /** Called before each call of the copy. What it throws is that call's failure. */
  before?(op: CopyOp): void | Promise<void>;
  /**
   * Answers FOR a call: returns what the call is to answer. `perform` is
   * the real call — a value under the synchronous driver, a promise under
   * the asynchronous one (a hook that needs its value awaits it there).
   */
  answer?(op: CopyOp, perform: () => unknown): unknown;
}

/**
 * Hooks every copy made by the primitive runs with. For the tests: they
 * are the only way to make the primitive answer a copy that left
 * something behind, so that the primitive and the command can be asked
 * what they say about it. Nothing sets them outside a test.
 */
export const copyHooks: CopyHooks = {};

/** An entry this copy made. `id` is null when its identity was not read. */
interface Made {
  path: string;
  id: Entry | null;
  folder: boolean;
  /** For a folder that copies one: the mode of that folder, put on when its content is in. */
  finalMode?: number;
}

function sameEntry(a: Entry, b: Entry): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.born === b.born;
}

type Steps = Generator<CopyOp, CopyOutcome, unknown>;

/**
 * Copy `source` (a real path) to `target` (a name no entry has), making
 * the folders of `parents` first. The source is a folder when
 * `sourceIsFolder`. Yields every call in order; a failed call is thrown
 * back in (`Generator.throw`), and the undo follows — at the recorded
 * names of the copy (`CopyOutcome`).
 */
export function* copySteps(source: string, target: string, sourceIsFolder: boolean, parents: string[] = []): Steps {
  const made: Made[] = [];
  try {
    for (const parent of parents) {
      try {
        yield { op: "mkdir", path: parent, mode: 0o755 };
      } catch (error) {
        // Made by somebody else in the meantime: there, and not ours to remove.
        if (codeOf(error) === "EEXIST") continue;
        throw error;
      }
      yield* note(made, { path: parent, id: null, folder: true });
    }
    yield* fill(source, target, sourceIsFolder, made, true);
    // The folders get the mode of the folders they copy, the deepest first, once they are full.
    for (const entry of [...made].reverse()) {
      if (entry.finalMode === undefined || entry.id === null || entry.id.mode === entry.finalMode) continue;
      yield* modeOf(entry, entry.finalMode);
    }
    return { ok: true };
  } catch (error) {
    const residue: string[] = [];
    const backwards = [...made].reverse();
    // 1. Every folder of the copy is made open again (the deepest first):
    //    its content can only be removed through a folder the owner can
    //    write and search. Only while it is still that folder.
    for (const entry of backwards) {
      if (!entry.folder || entry.id === null) continue;
      try {
        const now = (yield { op: "lstat", path: entry.path }) as Entry;
        if (sameEntry(now, entry.id) && (now.mode & 0o700) !== 0o700) yield* modeOf(entry, now.mode | 0o700);
      } catch {
        // Not opened: said in the next round, where the entry is removed or reported.
      }
    }
    // 2. The last made goes first.
    for (const entry of backwards) {
      let now: Entry;
      try {
        now = (yield { op: "lstat", path: entry.path }) as Entry;
      } catch (error) {
        // Gone: nothing of the copy stays under that name. Anything else:
        // cannot tell what sits there — the entry is not removed, and is reported.
        if (codeOf(error) !== "ENOENT") residue.push(entry.path);
        continue;
      }
      // There, and the copy cannot tell whether it is its own: not removed, and reported.
      if (entry.id === null) {
        residue.push(entry.path);
        continue;
      }
      // Not the entry this copy made any more: somebody's. Not touched, not reported.
      if (!sameEntry(now, entry.id)) continue;
      try {
        // `rmdir` removes an EMPTY folder only: one somebody put something
        // into stays, and is reported.
        yield entry.folder ? { op: "rmdir", path: entry.path } : { op: "unlink", path: entry.path };
      } catch {
        residue.push(entry.path);
      }
    }
    return refused(error) ? { ok: false, residue, reason: String((error as Error).message) } : { ok: false, residue };
  }
}

/** Mark an error the copy answers with its reason (an entry of the source that cannot be copied). */
const refuse = (error: unknown): unknown => Object.assign(error as Error, { refusal: true });
const refused = (error: unknown): boolean => (error as { refusal?: boolean } | null)?.refusal === true;

/**
 * Write an entry the copy just made down — FIRST, before anything else is
 * done with it — then read its identity. When the identity cannot be read
 * the copy fails: the undo does not remove what it cannot tell from
 * another's, and reports it.
 */
function* note(made: Made[], entry: Made): Generator<CopyOp, void, unknown> {
  made.push(entry);
  if (entry.folder) {
    // Opened as a folder, a link not followed: what is identified is the folder at the name.
    const dir = (yield { op: "opendir", path: entry.path }) as Opened;
    try {
      entry.id = (yield { op: "fdentry", file: dir }) as Entry;
    } finally {
      yield { op: "close", file: dir };
    }
  } else {
    entry.id = (yield { op: "lstat", path: entry.path }) as Entry;
  }
}

/**
 * Put `mode` on the folder `entry` — through a descriptor of that folder:
 * it is opened, identified through the descriptor, and changed through the
 * same descriptor. Is the folder at the name not the one the copy made,
 * nothing is changed and the copy fails.
 */
function* modeOf(entry: Made, mode: number): Generator<CopyOp, void, unknown> {
  const dir = (yield { op: "opendir", path: entry.path }) as Opened;
  try {
    const opened = (yield { op: "fdentry", file: dir }) as Entry;
    if (entry.id === null || !sameEntry(opened, entry.id)) throw new Error("file-copy: the folder is not the one the copy made");
    yield { op: "fchmod", file: dir, mode };
  } finally {
    yield { op: "close", file: dir };
  }
}

/**
 * Make `to` the copy of `from`, entry by entry. A source entry is looked
 * at, opened as what it was seen to be (a link not followed), and
 * identified through the descriptor: when it is not the entry that was
 * looked at, the copy fails before anything is made from it. A file is
 * read through that same descriptor. `root` says that `from` is the
 * source itself.
 */
function* fill(from: string, to: string, folder: boolean, made: Made[], root = false): Generator<CopyOp, void, unknown> {
  const look = (yield { op: "lstat", path: from }) as Entry;
  if (root && look.folder !== folder) throw new Error("file-copy: the source changed while it was copied");
  if (look.link) {
    // A link inside the source: its text as it is, not followed. It is read by
    // name, so it is looked at again after the reading: another link there is
    // not copied.
    const text = (yield { op: "readlink", path: from }) as string;
    const again = (yield { op: "lstat", path: from }) as Entry;
    if (!again.link || !sameEntry(again, look)) throw new Error("file-copy: the source changed while it was copied");
    yield { op: "link", text, to };
    yield* note(made, { path: to, id: null, folder: false });
    return;
  }
  // An entry that is neither a file, a folder nor a link — a pipe, a socket,
  // a device, anything else the platform knows — cannot be made by a copy:
  // Bun has no call for it. The copy fails and names the entry, and never
  // opens it (opening a pipe waits; a device can have effects).
  if (!look.folder && !look.file) {
    throw refuse(new Error(`file-copy: the source holds an entry that is neither a file, a folder nor a link — a copy cannot make it: ${from}`));
  }
  const source = (yield { op: "openSource", path: from, folder: look.folder }) as Opened;
  let sourceOpen = true;
  try {
    // Through the descriptor: the identity of the entry that was OPENED.
    const seen = (yield { op: "fdentry", file: source }) as Entry;
    if (seen.folder !== look.folder || !sameEntry(seen, look)) throw new Error("file-copy: the source changed while it was copied");
    if (look.folder) {
      // A folder of the source is not read through its descriptor (its children
      // are listed by name): it is closed as soon as it is identified.
      yield { op: "close", file: source };
      sourceOpen = false;
      // Made with the owner's permissions on, so that it can be filled; the mode of its source comes at the end.
      yield { op: "mkdir", path: to, mode: seen.mode | 0o700 };
      yield* note(made, { path: to, id: null, folder: true, finalMode: seen.mode });
      // The children are listed through the name of the folder (said in ADR-0331).
      const names = ((yield { op: "readdir", path: from }) as string[]).sort();
      for (const name of names) {
        yield* fill(`${from}${sep}${name}`, `${to}${sep}${name}`, true, made);
      }
      return;
    }
    // `wx`: made only when no entry has the name (the kernel refuses EEXIST).
    const file = (yield { op: "open", path: to, mode: seen.mode }) as Opened;
    try {
      // Written down first (identity not read yet), then identified through
      // the descriptor: the identity of THIS file, whoever puts what at the name.
      const mine: Made = { path: to, id: null, folder: false };
      made.push(mine);
      mine.id = (yield { op: "fdentry", file }) as Entry;
      // Read from the source's own descriptor, the one that was identified.
      yield* transfer(source, file);
      // `open` lets the umask take bits away: the mode of the source is put on.
      yield { op: "fchmod", file, mode: seen.mode };
    } finally {
      yield { op: "close", file };
    }
  } finally {
    // The source is closed on every way out, the failed ones too.
    if (sourceOpen) yield { op: "close", file: source };
  }
}

/** One block of a file at a time; every byte read is written before the next is. */
const BLOCK = 1 << 20;

/**
 * Write the content of the open source file `source` (looked at, opened
 * and identified as the same entry) into the open file `file`. The loop
 * lives here, once, for both drivers: each answers only how many bytes
 * it read or wrote. A write that makes no progress, or claims more than
 * was asked, fails the copy: the file would be wrong, or the loop would
 * not end.
 */
function* transfer(source: Opened, file: Opened): Generator<CopyOp, void, unknown> {
  const block = Buffer.allocUnsafe(BLOCK);
  for (;;) {
    const read = (yield { op: "read", source, block }) as number;
    if (read <= 0) break;
    for (let offset = 0; offset < read;) {
      const written = (yield { op: "write", file, block, offset, length: read - offset }) as number;
      if (!(written > 0) || written > read - offset) {
        throw Object.assign(new Error("file-copy: a write of the copy made no progress"), { code: "EIO" });
      }
      offset += written;
    }
  }
}

function entryOf(stat: fs.Stats | fs.BigIntStats): Entry {
  const big = typeof stat.ino === "bigint";
  return {
    dev: Number(stat.dev),
    ino: Number(stat.ino),
    born: big ? Number((stat as fs.BigIntStats).birthtimeNs) : (stat as fs.Stats).birthtimeMs * 1e6,
    folder: stat.isDirectory(),
    link: stat.isSymbolicLink(),
    file: stat.isFile(),
    mode: Number(stat.mode) & 0o7777,
  };
}

/** Open a folder as what it is — a folder, a link not followed. */
const FOLDER_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);
/** A file of the source, opened as a file and a link not followed; without waiting (a pipe put in its place must not hold the copy). */
const SOURCE_FILE_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

/** The synchronous driver: every call with the synchronous functions of fs. It decides nothing. */
export function copySync(source: string, target: string, sourceIsFolder: boolean, parents: string[] = [], hooks: CopyHooks = {}): CopyOutcome {
  const steps = copySteps(source, target, sourceIsFolder, parents);
  const perform = (op: CopyOp): unknown => {
    switch (op.op) {
      case "mkdir": fs.mkdirSync(op.path, op.mode); return undefined;
      case "opendir": return { fd: fs.openSync(op.path, FOLDER_FLAGS) };
      case "open": return { fd: fs.openSync(op.path, "wx", op.mode) };
      case "fdentry": return entryOf(fs.fstatSync(op.file.fd, { bigint: true }));
      case "fchmod": fs.fchmodSync(op.file.fd, op.mode); return undefined;
      case "close": fs.closeSync(op.file.fd); return undefined;
      case "link": fs.symlinkSync(op.text, op.to); return undefined;
      case "openSource": return { fd: fs.openSync(op.path, op.folder ? FOLDER_FLAGS : SOURCE_FILE_FLAGS) };
      case "read": return fs.readSync(op.source.fd, op.block, 0, op.block.length, null);
      case "write": return fs.writeSync(op.file.fd, op.block, op.offset, op.length);
      case "readdir": return fs.readdirSync(op.path);
      case "lstat": return entryOf(fs.lstatSync(op.path, { bigint: true }));
      case "readlink": return fs.readlinkSync(op.path);
      case "unlink": fs.unlinkSync(op.path); return undefined;
      case "rmdir": fs.rmdirSync(op.path); return undefined;
    }
  };
  let step = steps.next();
  while (!step.done) {
    const op = step.value;
    try {
      const answer = hooks.answer ? hooks.answer(op, () => { hooks.before?.(op); return perform(op); }) : (hooks.before?.(op), perform(op));
      step = steps.next(answer);
    } catch (error) {
      step = steps.throw(error);
    }
  }
  return step.value;
}

/** The asynchronous driver: the same calls, in the same order, with the promise functions of fs. It decides nothing. */
export async function copy(source: string, target: string, sourceIsFolder: boolean, parents: string[] = [], hooks: CopyHooks = {}): Promise<CopyOutcome> {
  const steps = copySteps(source, target, sourceIsFolder, parents);
  const perform = async (op: CopyOp): Promise<unknown> => {
    switch (op.op) {
      case "mkdir": await fs.promises.mkdir(op.path, op.mode); return undefined;
      case "opendir": {
        const handle = await fs.promises.open(op.path, FOLDER_FLAGS);
        return { fd: handle.fd, handle };
      }
      case "open": {
        const handle = await fs.promises.open(op.path, "wx", op.mode);
        return { fd: handle.fd, handle };
      }
      case "fdentry": return entryOf(await op.file.handle!.stat({ bigint: true }));
      case "fchmod": await op.file.handle!.chmod(op.mode); return undefined;
      case "close": await op.file.handle!.close(); return undefined;
      case "link": await fs.promises.symlink(op.text, op.to); return undefined;
      case "openSource": {
        const handle = await fs.promises.open(op.path, op.folder ? FOLDER_FLAGS : SOURCE_FILE_FLAGS);
        return { fd: handle.fd, handle };
      }
      case "read": return (await op.source.handle!.read(op.block, 0, op.block.length, null)).bytesRead;
      case "write": return (await op.file.handle!.write(op.block, op.offset, op.length)).bytesWritten;
      case "readdir": return fs.promises.readdir(op.path);
      case "lstat": return entryOf(await fs.promises.lstat(op.path, { bigint: true }));
      case "readlink": return fs.promises.readlink(op.path);
      case "unlink": await fs.promises.unlink(op.path); return undefined;
      case "rmdir": await fs.promises.rmdir(op.path); return undefined;
    }
  };
  let step = steps.next();
  while (!step.done) {
    const op = step.value;
    try {
      const run = async (): Promise<unknown> => {
        await hooks.before?.(op);
        return perform(op);
      };
      step = steps.next(await (hooks.answer ? hooks.answer(op, run) : run()));
    } catch (error) {
      step = steps.throw(error);
    }
  }
  return step.value;
}

/** The message of a copy that failed and left something of its own behind. */
export function residueMessage(residue: string[]): string {
  return `file-copy: the copy failed and could not be removed — left behind: ${residue.join(", ")}`;
}

function expandHomePath(path: string): string {
  return path.replace(/^~/, process.env.HOME ?? '~');
}
export { expandHomePath };

/**
 * Create file operations API functions
 * @param operations - Editor operations reference
 * @param setStatusMessage - Function to set status message
 * @param logMessage - Optional message logger (e.g. to *Messages* buffer)
 * @returns Map of file function names to implementations
 */
export function createFileOps(
  operations: { saveFile?: () => Promise<void>; openFile?: (filename: string) => Promise<void> } | undefined,
  setStatusMessage: (message: string) => void,
  logMessage?: (msg: string) => void,
  /** CHORE-39 Phase 4: when provided, status writes use the State monad against EditorModel. */
  access?: EditorModelAccess,
): Map<string, TLispFunctionImpl> {
  const api = new Map<string, TLispFunctionImpl>();
  const log = logMessage ?? ((_msg: string) => {});
  // CHORE-39 Phase 4: prefer State-monad status-message write when access is
  // supplied (real editor); fall back to the supplied callback otherwise.
  const setStatus = (message: string): void => {
    if (access) runModel(access, setModelField("statusMessage", message));
    else setStatusMessage(message);
  };

  // --- Async fire-and-forget ---

  api.set("write-file-content", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 2, "write-file-content");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const pathTypeValidation = validateArgType(pathArg, "string", 0, "write-file-content");
    if (Either.isLeft(pathTypeValidation)) {
      return Either.left(pathTypeValidation.left);
    }

    const contentArg = args[1]!
    const contentTypeValidation = validateArgType(contentArg, "string", 1, "write-file-content");
    if (Either.isLeft(contentTypeValidation)) {
      return Either.left(contentTypeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    // #381: a file never receives half a character (a lone surrogate half
    // becomes U+FFFD, the visible replacement character) — the same rule as
    // the editor's save.
    const content = withoutLoneHalves(contentArg.value as string);

    if (isAsyncMode(context)) {
      // Async write goes through the REAL fs (fs.promises), consistent with
      // read-file-content's async path (fs.promises.readFile) and the sync
      // write path below — so a write-then-read round-trips on the same fs.
      // Using the injected `filesystem` here while reads hit real fs created a
      // mock/real mismatch under test fixtures (write→mock, read→real→nil).
      // In production ctx.filesystem is the real FileSystemImpl, so this is
      // behavior-preserving there. BUG-33 / #45 / #121.
      return Either.right(createPromise(fs.promises.writeFile(path, content, "utf-8").then(() => createNil()).catch((error) => {
        throw fsRuntimeError("write-file-content", path, error);
      })));
    }

    // Sync mode: write SYNCHRONOUSLY so the file exists before this returns.
    // The daemon's eval RPC returns this result to the client; a fire-and-forget
    // async write made an immediate `cat <path>` racy (the file did not exist
    // yet) — silent data loss for the T-Lisp save path. BUG-33 / #45.
    try {
      fs.writeFileSync(path, content, "utf-8");
    } catch (error) {
      return Either.left(fsRuntimeError("write-file-content", path, error));
    }
    return Either.right(createNil());
  });

  // #209 (RFC-018 Tier 1 / RFC-027 §D2): append counterpart to
  // write-file-content — creates the file if absent, appends otherwise.
  // O_APPEND semantics per call; the FAEP event log is append-only JSONL.
  api.set("append-file", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 2, "append-file");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const pathTypeValidation = validateArgType(pathArg, "string", 0, "append-file");
    if (Either.isLeft(pathTypeValidation)) {
      return Either.left(pathTypeValidation.left);
    }

    const contentArg = args[1]!
    const contentTypeValidation = validateArgType(contentArg, "string", 1, "append-file");
    if (Either.isLeft(contentTypeValidation)) {
      return Either.left(contentTypeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    // #381: a file never receives half a character (as write-file-content).
    const content = withoutLoneHalves(contentArg.value as string);

    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.appendFile(path, content, "utf-8").then(() => createNil()).catch((error) => {
        throw fsRuntimeError("append-file", path, error);
      })));
    }

    // Sync: the append is on disk before this returns (same rationale as
    // write-file-content's sync path — BUG-33 / #45).
    try {
      fs.appendFileSync(path, content, "utf-8");
    } catch (error) {
      return Either.left(fsRuntimeError("append-file", path, error));
    }
    return Either.right(createNil());
  });

  // --- Synchronous reads (fs.readFileSync) ---

  api.set("read-file-content", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "read-file-content");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "read-file-content");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    // Detect binary/invalid-UTF-8 files: read as Buffer first, validate UTF-8.
    // Invalid bytes would become U+FFFD on decode, corrupting the file on save.
    // #66 / BUG-56.
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.readFile(path)
        .then((buf: Buffer) => {
          const content = buf.toString('utf-8');
          // Round-trip check: if re-encoding doesn't match, the file has
          // invalid UTF-8 (or is binary) — refuse with a warning.
          if (Buffer.from(content, 'utf-8').equals(buf)) {
            return createString(content);
          }
          return createNil(); // signal "not valid UTF-8"
        })
        .catch(() => createNil())));
    }

    try {
      const buf = fs.readFileSync(path);
      const content = buf.toString('utf-8');
      if (Buffer.from(content, 'utf-8').equals(buf)) {
        return Either.right(createString(content));
      }
      // Invalid UTF-8 / binary — return nil so callers know the file isn't
      // editable as text (rather than silently corrupting it on save).
      return Either.right(createNil());
    } catch {
      return Either.right(createNil());
    }
  });

  // --- Synchronous stat-based ---

  api.set("file-exists-p", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-exists-p");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-exists-p");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.access(path)
        .then(() => createBoolean(true))
        .catch(() => createBoolean(false))));
    }

    return Either.right(createBoolean(fs.existsSync(path)));
  });

  api.set("file-modtime", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-modtime");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-modtime");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.stat(path)
        .then((stat) => createString(stat.mtime.toISOString()))
        .catch(() => createNil())));
    }

    try {
      const stat = fs.statSync(path);
      return Either.right(createString(stat.mtime.toISOString()));
    } catch {
      return Either.right(createNil());
    }
  });

  api.set("file-stat", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-stat");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-stat");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    const statToValue = (stat: fs.Stats) => createList([
      createSymbol("size"),
      createNumber(stat.size),
      createSymbol("modified"),
      createString(stat.mtime.toISOString()),
      createSymbol("isFile"),
      createBoolean(stat.isFile()),
      createSymbol("isDirectory"),
      createBoolean(stat.isDirectory()),
    ]);

    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.stat(path)
        .then((stat) => statToValue(stat))
        .catch(() => createNil())));
    }

    try {
      const stat = fs.statSync(path);
      return Either.right(statToValue(stat));
    } catch {
      return Either.right(createNil());
    }
  });

  api.set("file-copy", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 2, "file-copy");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const srcArg = args[0]!
    const srcTypeValidation = validateArgType(srcArg, "string", 0, "file-copy");
    if (Either.isLeft(srcTypeValidation)) {
      return Either.left(srcTypeValidation.left);
    }

    const destArg = args[1]!
    const destTypeValidation = validateArgType(destArg, "string", 1, "file-copy");
    if (Either.isLeft(destTypeValidation)) {
      return Either.left(destTypeValidation.left);
    }

    const src = expandHomePath(srcArg.value as string);
    const dest = expandHomePath(destArg.value as string);
    // #369: a folder is copied as a tree.
    // The source is read through its links (a link to a folder copies the
    // folder).
    let realSource: string;
    try {
      realSource = fs.realpathSync.native(src);
    } catch {
      return Either.right(createBoolean(false));
    }
    const sourceIsFolder = fs.statSync(realSource).isDirectory();
    // Where the destination leads, read component by component as the
    // kernel reads it (`readDestination`): every `.` and `..`, a link
    // followed before what comes after it, and a missing, dead or
    // unreadable component told apart.
    const where = readDestination(dest);
    if (where.kind === "noPath") return Either.right(createBoolean(false));
    const target = where.target;
    // A destination that is the source or inside it would be copied into
    // itself: refused, and said so. Judged on where both really lead (a
    // comparison of the written characters refused `src/link/../copy`,
    // which is another folder: round 4 of #369).
    if (destinationInsideSource(realSource, target)) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        `file-copy: the destination is inside the source — not copying ${srcArg.value} to ${destArg.value}`,
        'dest',
        destArg.value,
        'a path outside the source',
      ));
    }
    // Taken means taken: a file, a folder, or a link (also one that leads nowhere).
    if (where.kind === "taken") return Either.right(createBoolean(false));
    // A destination written with a trailing slash asks for a FOLDER.
    if (where.folderAsked && !sourceIsFolder) return Either.right(createBoolean(false));
    // The missing parent folders of a FOLDER destination are made; a plain
    // file needs its folder, as before.
    if (where.parents.length > 0 && !sourceIsFolder) return Either.right(createBoolean(false));

    // A copy that failed and left something of its own behind is an error
    // that names what stayed; a copy that was refused is an error that
    // says why; a copy that both was refused and left something behind is
    // an error that says both; a copy that failed cleanly is a plain
    // false (#361: the honest boolean).
    const residueError = (residue: string[]): AppError =>
      createValidationError('ConstraintViolation', residueMessage(residue), 'dest', destArg.value, 'a destination where a failed copy leaves nothing');

    // What a failed copy knows is said whole, in one message: why it was
    // refused (an entry of the source the copy cannot make), and every
    // recorded name at which something of the copy stayed. Both when both
    // happened; nothing, and so a plain false, when neither did.
    const failureOf = (outcome: CopyOutcome): AppError | undefined => {
      if (outcome.ok) return undefined;
      const said = [outcome.reason, outcome.residue.length > 0 ? residueMessage(outcome.residue) : undefined].filter((part) => part !== undefined);
      return said.length === 0 ? undefined : createValidationError('ConstraintViolation', said.join(' '), 'dest', destArg.value, 'a copy that is made whole, or refused');
    };

    if (isAsyncMode(context)) {
      return Either.right(createPromise(copy(realSource, target, sourceIsFolder, where.parents, copyHooks).then((outcome) => {
        const failure = failureOf(outcome);
        if (failure) throw failure;
        return createBoolean(outcome.ok);
      })));
    }

    const outcome = copySync(realSource, target, sourceIsFolder, where.parents, copyHooks);
    if (!outcome.ok) {
      const failure = failureOf(outcome);
      return failure ? Either.left(failure) : Either.right(createBoolean(false));
    }
    return Either.right(createBoolean(true));
  });

  api.set("make-backup-file", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "make-backup-file");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "make-backup-file");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.copyFile(path, path + '~')
        .then(() => createNil())
        .catch((error) => {
          throw fsRuntimeError("make-backup-file", path, error);
        })));
    }

    try {
      fs.copyFileSync(path, path + '~');
      return Either.right(createNil());
    } catch {
      return Either.right(createNil());
    }
  });

  api.set("file-remove", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    // #361: 1 or 2 args — the optional second is a recursive flag (delete-
    // directory's tree removal). validateArgsCount is exact-count, so check
    // the range here.
    if (args.length < 1 || args.length > 2) {
      return Either.left(createValidationError(
        'ConstraintViolation',
        `file-remove requires 1 or 2 arguments (path, [recursive])`,
        'args',
        args.length,
        '1 or 2',
      ));
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-remove");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const recursive = args.length > 1 && args[1]!.type === "boolean" && args[1]!.value === true;

    const path = expandHomePath(pathArg.value as string);
    // #361: honest boolean return. This swallowed failures on BOTH paths
    // (`.catch(() => createNil())` / a bare catch), so a failed delete was
    // indistinguishable from success — unacceptable behind an interactive
    // delete-file. Existing caller (dired-execute-deletions) discards the
    // result.
    if (isAsyncMode(context)) {
      const rm = recursive
        ? fs.promises.rm(path, { recursive: true })
        : fs.promises.unlink(path);
      return Either.right(createPromise(rm
        .then(() => createBoolean(true))
        .catch(() => createBoolean(false))));
    }

    try {
      if (recursive) {
        fs.rmSync(path, { recursive: true });
      } else {
        fs.unlinkSync(path);
      }
      return Either.right(createBoolean(true));
    } catch {
      return Either.right(createBoolean(false));
    }
  });

  // #361: the process working directory as a FACT primitive — the
  // delete-directory guard refuses it, and T-Lisp cannot compute it without
  // shelling out (architecture rule: TS exposes facts, T-Lisp decides).
  api.set("process-cwd", (): Either<AppError, TLispValue> => {
    return Either.right(createString(process.cwd()));
  });

  // #361 codex r2 findings 1+3: lstat-style symlink test — the directory
  // ENTRY, without following the link (file-stat/file-exists-p follow).
  // delete-file uses it to delete dangling links; delete-directory uses it
  // to remove a symlink as a LINK whatever its shape (trailing slash
  // included). Boolean like the family.
  api.set("file-symlink-p", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-symlink-p");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-symlink-p");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    const isLink = (p: string): boolean => {
      try {
        return fs.lstatSync(p).isSymbolicLink();
      } catch {
        return false;
      }
    };
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.lstat(path)
        .then((st) => createBoolean(st.isSymbolicLink()))
        .catch(() => createBoolean(false))));
    }
    return Either.right(createBoolean(isLink(path)));
  });

  // #360 coach r10: non-following entry identity for the dired mark
  // records — "type:dev:ino" from lstat (dangling links included; the
  // following file-stat exposes no dev/ino). Two entries at the same name
  // are the same entry only when this string matches. nil when missing.
  api.set("file-entry-id", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-entry-id");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }
    const pathArg = args[0]!;
    const typeValidation = validateArgType(pathArg, "string", 0, "file-entry-id");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }
    const path = expandHomePath(pathArg.value as string);
    const idOf = (p: string): string | null => {
      try {
        const st = fs.lstatSync(p);
        const kind = st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : "file";
        return `${kind}:${st.dev}:${st.ino}`;
      } catch {
        return null;
      }
    };
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.lstat(path)
        .then((st) => {
          const kind = st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : "file";
          return createString(`${kind}:${st.dev}:${st.ino}`);
        })
        .catch(() => createNil())));
    }
    const id = idOf(path);
    return Either.right(id === null ? createNil() : createString(id));
  });

  // #361 codex r1 finding 2: non-recursive directory removal for
  // delete-directory's fast path. rmdir fails with ENOTEMPTY the moment
  // anything exists in the directory, so the emptiness CHECK and the
  // removal are one operation — no window where content that appeared
  // between a separate check and a recursive rm is destroyed without the
  // tree confirmation. Boolean returns like the rest of the family.
  api.set("file-rmdir", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-rmdir");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-rmdir");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.rmdir(path)
        .then(() => createBoolean(true))
        .catch(() => createBoolean(false))));
    }

    try {
      fs.rmdirSync(path);
      return Either.right(createBoolean(true));
    } catch {
      return Either.right(createBoolean(false));
    }
  });

  // #285 codex r9: canonical file identity as a PRIMITIVE — T-Lisp was
  // shelling out to `realpath`, and quoting paths through the shell kept
  // breaking (spaces, then apostrophes), each time as silent entry loss
  // when a stale buffer's save overwrote the captured note.
  api.set("file-realpath", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-realpath");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }
    const pathArg = args[0]!;
    const typeValidation = validateArgType(pathArg, "string", 0, "file-realpath");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }
    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.realpath(path)
        .then((resolved) => createString(resolved))
        .catch(() => createString(""))));
    }
    try {
      return Either.right(createString(fs.realpathSync(path)));
    } catch {
      // Missing/unresolvable: empty string — callers fall back to the raw
      // path rather than crashing the capture commit.
      return Either.right(createString(""));
    }
  });

  // #374: the path the SYSTEM says a path names. realpath(3) follows a link
  // before it takes `..`: a/link/.., with a/link pointing to b/nested, is b.
  // fs.realpathSync (file-realpath) is written in JavaScript here and folds
  // `..` by hand first, so it answers a for that path — which names another
  // folder. Used where a folder is derived from a path (dired). "" when
  // nothing is there, as file-realpath.
  api.set("file-canonical-path", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-canonical-path");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }
    const pathArg = args[0]!;
    const typeValidation = validateArgType(pathArg, "string", 0, "file-canonical-path");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }
    const path = expandHomePath(pathArg.value as string);
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.realpath(path)
        .then((resolved) => createString(resolved))
        .catch(() => createString(""))));
    }
    try {
      return Either.right(createString(fs.realpathSync.native(path)));
    } catch {
      return Either.right(createString(""));
    }
  });

  api.set("file-mkdir", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "file-mkdir");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "file-mkdir");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    // #359: honest boolean return. This swallowed failures on BOTH paths
    // (nil on success AND on error), so an interactive mkdir could not tell
    // EACCES/ENAMETOOLONG from success. Existing callers (markdown/knowledge,
    // fikra/thread) discard the result. The file-exists-p boolean shape is
    // the in-file precedent (lines above).
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.mkdir(path, { recursive: true })
        .then(() => createBoolean(true))
        .catch(() => createBoolean(false))));
    }

    try {
      fs.mkdirSync(path, { recursive: true });
      return Either.right(createBoolean(true));
    } catch {
      return Either.right(createBoolean(false));
    }
  });

  // --- Directory listing ---

  api.set("read-dir", (args: TLispValue[], context?: EvalContext): Either<AppError, TLispValue> => {
    const argsValidation = validateArgsCount(args, 1, "read-dir");
    if (Either.isLeft(argsValidation)) {
      return Either.left(argsValidation.left);
    }

    const pathArg = args[0]!
    const typeValidation = validateArgType(pathArg, "string", 0, "read-dir");
    if (Either.isLeft(typeValidation)) {
      return Either.left(typeValidation.left);
    }

    const path = expandHomePath(pathArg.value as string);
    const entryToValue = (entry: fs.Dirent, size: number, modified: string) => createHashmap([
      ["name", createString(entry.name)],
      ["isFile", createBoolean(entry.isFile())],
      ["isDirectory", createBoolean(entry.isDirectory())],
      ["size", createNumber(size)],
      ["modified", createString(modified)],
    ]);

    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.readdir(path, { withFileTypes: true })
        .then(async (entries) => {
          const result = await Promise.all(entries.map(async (entry) => {
            const entryPath = path + '/' + entry.name;
            try {
              const stat = await fs.promises.stat(entryPath);
              return entryToValue(entry, stat.size, stat.mtime.toISOString());
            } catch {
              return entryToValue(entry, 0, '');
            }
          }));
          return createList(result);
        })
        .catch(() => createNil())));
    }

    try {
      const entries = fs.readdirSync(path, { withFileTypes: true });
      const result: TLispValue[] = entries.map((entry) => {
        const entryPath = path + '/' + entry.name;
        let size = 0;
        let modified = '';
        try {
          const stat = fs.statSync(entryPath);
          size = stat.size;
          modified = stat.mtime.toISOString();
        } catch {
          // use defaults for entries we can't stat
        }
        return entryToValue(entry, size, modified);
      });
      return Either.right(createList(result));
    } catch {
      return Either.right(createNil());
    }
  });

  /**
   * markdown-vault-notes - list note candidates for wiki-link completion (SPEC-116)
   * Usage: (markdown-vault-notes)
   *
   * Recursively scans the current buffer's directory tree for `.md` files and
   * returns a list of {name, path} hashmaps (name = basename minus `.md`),
   * sorted by name. Returns an empty list when the buffer has no associated
   * file (unsaved buffer). Single source of note candidates for the
   * follow-or-create prompt, backlinks tooling, and a future capf layer
   * (RFC-026). On-demand per prompt — no index cache (RFC scope).
   */
  api.set("markdown-vault-notes", (): Either<AppError, TLispValue> => {
    const model = access?.getModel();
    const filename = model?.currentFilename;
    if (!filename) {
      return Either.right(createList([]));
    }
    // #275 class: expand a leading ~ (the journal home is ~/... — the
    // vault walker hit readdirSync("~/...") = ENOENT → 0 candidates).
    const rootDir = expandHomePath(filename.slice(0, Math.max(0, filename.lastIndexOf("/"))) || ".");
    const notes: { name: string; path: string }[] = [];
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // unreadable subdir: skip, not fail
      }
      for (const entry of entries) {
        const entryPath = dir === "." ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          // Real-world footgun (verify-gate #185): a README.md at a repo root
          // would otherwise walk .git/ and node_modules/ — thousands of
          // unrelated candidates per prompt, synchronously.
          if (entry.name === ".git" || entry.name === "node_modules") continue;
          walk(entryPath);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          notes.push({ name: entry.name.slice(0, -3), path: entryPath });
        }
      }
    };
    walk(rootDir);
    notes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return Either.right(createList(
      notes.map((note) => createHashmap([
        ["name", createString(note.name)],
        ["path", createString(note.path)],
      ])),
    ));
  });

  return api;
}
