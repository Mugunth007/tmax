/**
 * @file file-ops.ts
 * @description File operations for T-Lisp editor API
 */

import * as fs from 'fs';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'path';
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
 * Where `path` really leads (#369), read component by component as the
 * kernel reads it: a link is resolved as soon as the path reaches it, and
 * a later `..` is the parent of what the path has reached by then. That
 * is the rule of #376 for what a path names (`a/link/..` is the parent
 * of the folder the link leads to).
 *
 * From the first component that does not exist, the rest is kept as
 * written. A `..` after such a component, or after a link that leads
 * nowhere, is a path the kernel answers with ENOENT: the result is null.
 *
 * `path.resolve` and `path.join` are not used on the whole path: both
 * fold `..` on the written characters and would name another folder.
 */
function resolveThroughLinks(path: string): string | null {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
  const root = parse(absolute).root;
  let current = root;
  let missing = false;
  for (const part of absolute.slice(root.length).split(sep)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (missing) return null;
      // The kernel refuses `..` after anything but a folder (ENOTDIR).
      if (!isFolder(current)) return null;
      current = dirname(current);
      continue;
    }
    // No `..` can follow a missing component here, so `join` folds nothing.
    const next: string = join(current, part);
    if (missing) {
      current = next;
      continue;
    }
    try {
      current = fs.realpathSync.native(next);
    } catch {
      // Not resolvable: an entry that is there but leads nowhere is a dead end;
      // an entry that is not there starts the written part.
      try {
        fs.lstatSync(next);
        return null;
      } catch {
        missing = true;
      }
      current = next;
    }
  }
  return current;
}

/** Is there a FOLDER at `path`? (Follows links; false for a file, a dead link, nothing.) */
function isFolder(path: string): boolean {
  try {
    return fs.statSync(path).isDirectory();
  } catch {
    return false;
  }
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

/** The deepest folder of `dir`'s path that exists (to undo the folders a failed copy made). */
function deepestExistingFolder(dir: string): string {
  let current = dir;
  for (;;) {
    if (fs.existsSync(current)) return current;
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

/**
 * How a folder is copied (#369) INTO THE EMPTY STAGING FOLDER (so `force`
 * is off and nothing can be written over anything): with everything
 * inside it, and a link INSIDE it is copied as a link — it is not followed (no loop, and
 * nothing outside the folder is pulled in). The target text of the link
 * is copied as it is, as `cp -R` does. A link written with a relative
 * target to something inside the folder leads to the copy of it; a link
 * written with an absolute target keeps naming the file it named.
 */
const COPY_A_TREE = { recursive: true, force: false, verbatimSymlinks: true } as const;

/** The name of the staging folder starts with this: hidden, and never a name a copy would have. */
const STAGING_PREFIX = ".";

/** Undo the parent folders a failed copy of a folder made: each one it created, while it is still empty. */
function undoFoldersFrom(folder: string, until: string): void {
  let current = folder;
  while (current !== until) {
    try { fs.rmdirSync(current); } catch { return; /* not empty: somebody else's */ }
    current = dirname(current);
  }
}

/**
 * Remove a tree THIS MODULE made (the staging folder of a copy) — even
 * when the copy gave its folders no write permission (a read-only source
 * folder): the owner's write bit is put back on every folder of the tree
 * first. Nothing outside the tree is touched. When even that fails the
 * error is thrown: a staging folder left behind must not pass for none.
 */
function removeOwnTree(root: string): void {
  const open = (path: string): void => {
    let entry: fs.Stats;
    try { entry = fs.lstatSync(path); } catch { return; /* gone */ }
    if (!entry.isDirectory()) return;
    try {
      if ((entry.mode & 0o200) === 0) fs.chmodSync(path, entry.mode | 0o200);
    } catch { /* try the children all the same */ }
    for (const name of fs.readdirSync(path)) open(join(path, name));
  };
  open(root);
  fs.rmSync(root, { recursive: true, force: true });
}

/** #369: is there an entry at `path` — a file, a folder, or a link that leads nowhere? (lstat.) */
function destinationIsTaken(path: string): boolean {
  try {
    fs.lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Give the finished copy (`staged`) the destination's name WITHOUT ever
 * replacing what is there (round 4 of #369). Two steps would leave a
 * window (look, then move); these do not:
 *
 * - a FILE is published with `link`: one step, and it fails when the
 *   name is taken. The staged file is then removed (it is ours).
 * - a FOLDER is published by claiming the name with `mkdir` (it fails
 *   the name is taken) and moving the copy over that claim: `rename`
 *   replaces an empty folder, and the empty folder it replaces is the
 *   claim this function made — its identity is checked right before the
 *   move. Should anything be put into the claimed folder in the
 *   meantime, the move fails and the claim (the same file, still empty)
 *   is removed.
 *
 * One window stays, and no call Node gives closes it: an empty folder
 * put at the name by somebody else in the instant between the check and
 * the move (one system call) would be replaced by the move.
 */
function publishSync(staged: string, target: string, sourceIsFolder: boolean): void {
  if (sourceIsFolder) {
    fs.mkdirSync(target);
    const claim = fs.lstatSync(target).ino;
    try {
      // The claim must still be the empty folder this function made.
      const now = fs.lstatSync(target);
      if (!now.isDirectory() || now.ino !== claim || fs.readdirSync(target).length > 0) throw new Error("the destination exists");
      fs.renameSync(staged, target);
    } catch (error) {
      removeClaim(target, claim);
      throw error;
    }
    return;
  }
  fs.linkSync(staged, target);
  fs.unlinkSync(staged);
}

/** Remove the folder claimed at `target`, only while it is still THAT claim (the same file) and empty. */
function removeClaim(target: string, claim: number): void {
  try {
    const now = fs.lstatSync(target);
    if (now.isDirectory() && now.ino === claim && fs.readdirSync(target).length === 0) fs.rmdirSync(target);
  } catch { /* gone, or not ours to judge: leave it */ }
}

/** The asynchronous twin of `publishSync`. */
async function publish(staged: string, target: string, sourceIsFolder: boolean): Promise<void> {
  if (sourceIsFolder) {
    await fs.promises.mkdir(target);
    const claim = (await fs.promises.lstat(target)).ino;
    try {
      const now = await fs.promises.lstat(target);
      if (!now.isDirectory() || now.ino !== claim || (await fs.promises.readdir(target)).length > 0) throw new Error("the destination exists");
      await fs.promises.rename(staged, target);
    } catch (error) {
      // rmdir removes only an EMPTY folder: a folder somebody filled is left alone.
      await fs.promises.rmdir(target).catch(() => undefined);
      throw error;
    }
    return;
  }
  await fs.promises.link(staged, target);
  await fs.promises.unlink(staged);
}

/**
 * Make the copy of `realSource` at `target` (#369). The copy is made
 * under a name this function makes next to the destination (a folder
 * `mkdtemp` gives: this function's and nobody else's), and published
 * under the destination's name at the end (`publishSync`). So a copy
 * that fails half-way removes only what it made itself, and nothing is
 * ever written over an existing destination.
 */
function makeTheCopySync(realSource: string, target: string, sourceIsFolder: boolean): void {
  const staging = fs.mkdtempSync(join(dirname(target), STAGING_PREFIX + basename(target) + ".tmax-copy-"));
  try {
    const staged = join(staging, "the copy");
    if (sourceIsFolder) fs.cpSync(realSource, staged, COPY_A_TREE);
    else fs.copyFileSync(realSource, staged);
    // The copy's own mode is the source's. A folder is moved first with the
    // owner's write bit on (a move that changes its parent needs it, and a
    // read-only source folder would fail), and gets the source's mode after.
    const finalMode = fs.statSync(realSource).mode & 0o7777;
    fs.chmodSync(staged, sourceIsFolder ? finalMode | 0o300 : finalMode);
    publishSync(staged, target, sourceIsFolder);
    if (sourceIsFolder) fs.chmodSync(target, finalMode);
  } finally {
    // Ours alone: the folder mkdtemp made, with the copy it holds.
    removeOwnTree(staging);
  }
}

/** The asynchronous twin of `makeTheCopySync`: the same steps, with the promise functions. */
async function makeTheCopy(realSource: string, target: string, sourceIsFolder: boolean): Promise<void> {
  const staging = await fs.promises.mkdtemp(join(dirname(target), STAGING_PREFIX + basename(target) + ".tmax-copy-"));
  try {
    const staged = join(staging, "the copy");
    if (sourceIsFolder) await fs.promises.cp(realSource, staged, COPY_A_TREE);
    else await fs.promises.copyFile(realSource, staged);
    const finalMode = fs.statSync(realSource).mode & 0o7777;
    fs.chmodSync(staged, sourceIsFolder ? finalMode | 0o300 : finalMode);
    await publish(staged, target, sourceIsFolder);
    if (sourceIsFolder) fs.chmodSync(target, finalMode);
  } finally {
    removeOwnTree(staging);
  }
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
    // A destination written with a trailing slash asks for a FOLDER (as the kernel reads it).
    const asksForAFolder = dest.length > 1 && /[/\\]$/.test(dest);
    if (asksForAFolder && !sourceIsFolder) return Either.right(createBoolean(false));
    // Where the destination really leads, read component by component as
    // the kernel reads it (a `..` after a missing or dead component is no
    // path at all). Its own last name is kept as written, so a link of
    // that name is never followed. The copy is written THERE: Bun's folder
    // copy reads `link/..` on the written characters and would write into
    // another folder (round 2 of #369).
    const realFolder = resolveThroughLinks(dirname(dest));
    if (realFolder === null) return Either.right(createBoolean(false));
    const target = join(realFolder, basename(dest));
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
    // The missing parent folders of a FOLDER destination are made; a plain
    // file needs its folder, as before.
    const folderWasThere = fs.existsSync(realFolder);
    // Asked BEFORE anything is made: the line a failed copy undoes down to.
    const foldersExistedBelow = folderWasThere ? realFolder : deepestExistingFolder(realFolder);
    if (sourceIsFolder && !folderWasThere) {
      try { fs.mkdirSync(realFolder, { recursive: true }); } catch { return Either.right(createBoolean(false)); }
    } else if (!sourceIsFolder && !folderWasThere) {
      return Either.right(createBoolean(false));
    }
    const undoFolders = (): void => {
      if (sourceIsFolder && !folderWasThere) undoFoldersFrom(realFolder, foldersExistedBelow);
    };

    if (isAsyncMode(context)) {
      return Either.right(createPromise(makeTheCopy(realSource, target, sourceIsFolder)
        .then(() => true, () => false)
        .then((made) => {
          if (!made) undoFolders();
          return made;
        })
        .then(createBoolean)));
    }

    try {
      makeTheCopySync(realSource, target, sourceIsFolder);
      // #361: honest boolean (the sync path swallowed failures — nil both
      // ways — same defect class as file-remove).
      return Either.right(createBoolean(true));
    } catch {
      // A copy that failed half-way leaves nothing behind that it made: the
      // staging folder is gone (above); the parent folders it created go too.
      undoFolders();
      return Either.right(createBoolean(false));
    }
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
