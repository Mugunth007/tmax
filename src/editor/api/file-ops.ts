/**
 * @file file-ops.ts
 * @description File operations for T-Lisp editor API
 */

import * as fs from 'fs';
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
    if (isAsyncMode(context)) {
      return Either.right(createPromise(fs.promises.copyFile(src, dest)
        .then(() => createBoolean(true))
        .catch(() => createBoolean(false))));
    }

    try {
      fs.copyFileSync(src, dest);
      // #361: honest boolean (the sync path swallowed failures — nil both
      // ways — same defect class as file-remove).
      return Either.right(createBoolean(true));
    } catch {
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
