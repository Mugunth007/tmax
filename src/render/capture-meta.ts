/**
 * @file capture-meta.ts
 * @description SPEC-411, piece 2 — what a capture says it is.
 *
 * The page of `tmax --capture-html` carries five things: the name of the
 * buffer shown and its file when it has one, the version of tmax, the commit
 * of tmax, the width and the height of the capture, and the time of the
 * capture. `captureMeta` gathers them from the state the capture renders;
 * `ansiLinesToHtmlDocument` writes them into the page (a comment before the
 * page and one visible line above the frame).
 *
 * How the commit is known: in the binary it is put in at the build
 * (`--define TMAX_COMMIT` on `bun build --compile`, see `build:tmax`); in a
 * source tree the daemon asks git once, from the root of the tree, and keeps
 * the answer; when neither works the page says `unknown`. A commit nobody
 * read is never said.
 */

import pkg from "../../package.json" with { type: "json" };
import { existsSync, statSync } from "node:fs";
import { basename, normalize } from "node:path";

/** The version of tmax: the one package.json declares. The binary reads the same value. */
export const TMAX_VERSION: string = pkg.version;

/** What the page says for a thing that could not be read (`commit: unknown`). */
export const UNKNOWN = "unknown";

/**
 * The commit put in at the build: `--define TMAX_COMMIT` on `bun build --compile`
 * replaces this identifier with a string. In a source tree nothing defines it,
 * so `typeof` says "undefined" and git is asked instead.
 */
declare const TMAX_COMMIT: string | undefined;

/** The five things the page carries. */
export interface CaptureMeta {
  /** The name of the buffer shown. */
  buffer: string;
  /** Its file, when it has one. */
  file?: string;
  /** The version of tmax. */
  version: string;
  /** The commit of tmax, or `unknown`. */
  commit: string;
  /** The width of the capture, in cells. */
  width: number;
  /** The height of the capture, in rows. */
  height: number;
  /** The clock of the daemon at the capture: UTC, to the second (`2026-12-02T14:03:07Z`). */
  time: string;
}

/** The two fields of an EditorState the buffer and its file are read from (unknown at run time: a value of another kind is read as absent). */
export interface CaptureStateFields {
  currentBufferName?: unknown;
  currentFilename?: unknown;
}

/** A short commit as git prints it (`git rev-parse --short HEAD`): 7 to 40 hex digits, lower case. */
export const isCommit = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{7,40}$/.test(value.trim());

/** A field of the state as text: undefined for undefined, null, "" or a value of another kind. */
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Whether a path is a file on disk (the state with no frame keys a file buffer by its path).
 *  The look can fail, not only find nothing: a buffer's name is any text, and one that is taken
 *  for a path may go through a file, be too long for the disk, or hold a NUL. A failed look is
 *  no file: it never stops the capture. */
const isFileOnDisk = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
};

/** The time of a clock, in UTC, to the second. */
export const formatCaptureTime = (now: Date): string =>
  now.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * The five things of one capture.
 *
 * @param state   the state the capture renders (`currentBufferName`, `currentFilename`)
 * @param width   the width of the capture
 * @param height  the height of the capture
 * @param now    the clock of the daemon at the capture
 */
export const captureMeta = (
  state: CaptureStateFields,
  width: number,
  height: number,
  now: Date = new Date(),
): CaptureMeta => {
  const filename = text(state.currentFilename);
  const name = text(state.currentBufferName);
  // P2-7: the file is the state's filename; else, when the buffer is keyed by
  // a path that is a file on disk, that path; else there is no file.
  const keyedPath = filename === undefined && name !== undefined && isFileOnDisk(name) ? name : undefined;
  const file = filename ?? keyedPath;
  // The buffer is its name when that name is not the file's path; else the
  // base name of the file; a buffer with neither is `unknown`.
  const buffer = name !== undefined && name !== file ? name : file !== undefined ? basename(file) : UNKNOWN;
  const meta: CaptureMeta = {
    buffer,
    version: TMAX_VERSION,
    commit: tmaxCommit(),
    width,
    height,
    time: formatCaptureTime(now),
  };
  // A buffer with no file names the buffer only: there is no file entry at all.
  if (file !== undefined) meta.file = file;
  return meta;
};

/**
 * The root of the source tree, from a folder two levels below it (`src/<one>/`).
 * Null where there is none: in a compiled binary (every folder is under /$bunfs,
 * ADR-0271, and nothing of a git tree is there) or where no package.json sits.
 */
export const resolveSourceTreeRoot = (fromDir: string): string | null => {
  if (fromDir.startsWith("/$bunfs")) return null;
  const root = normalize(`${fromDir}/../..`);
  return existsSync(`${root}/package.json`) ? root : null;
};

/** What git answered: its exit code and the text on its output. */
export interface GitAnswer {
  exitCode: number | null;
  stdout: string;
}

/** Run `git rev-parse --short HEAD` in a folder. */
const runGit = (root: string): GitAnswer => {
  const git = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
  return { exitCode: git.exitCode, stdout: new TextDecoder().decode(git.stdout) };
};

/**
 * Ask git, once, for the short commit of the tree at `root`. Null when git
 * cannot answer: no git, no tree, or an answer that is not a commit (7 to 40
 * lower-case hex digits, around which spaces are ignored).
 *
 * @param root  the folder git is run in
 * @param ask   the call to git (the real one unless a test hands in its own)
 */
export const readCommitFromGit = (root: string, ask: (root: string) => GitAnswer = runGit): string | null => {
  try {
    const answer = ask(root);
    if (answer.exitCode !== 0) return null;
    const text = answer.stdout.trim();
    return isCommit(text) ? text : null;
  } catch {
    // git is not there, or the root cannot be entered: nothing was read.
    return null;
  }
};

/**
 * The commit the page says: the one put in at the build when there is one,
 * else the one `read` reads (trimmed, and only if it is a commit), else
 * `unknown`. A built-in that is empty or `unknown` is one nobody read.
 */
export const resolveCommit = (builtIn: string | undefined, read: () => string | null): string => {
  if (isCommit(builtIn)) return builtIn.trim();
  const answer = read();
  return isCommit(answer) ? answer.trim() : UNKNOWN;
};

/**
 * A reader of the commit that asks `read` once and keeps the answer, whatever
 * `read` would answer later.
 */
export const askedOnce = (read: () => string | null): (() => string) => {
  let kept: string | null = null;
  return () => {
    if (kept === null) kept = resolveCommit(undefined, read);
    return kept;
  };
};

/** Ask for the commit: the one put in at the build, else git from the root of the source tree. */
const askCommit = (): string | null => {
  // `typeof` first: in a source tree nothing defines TMAX_COMMIT, and a bare
  // read of it would throw. In the binary the bundler folds this test away.
  const builtIn = typeof TMAX_COMMIT === "string" ? TMAX_COMMIT : undefined;
  if (isCommit(builtIn)) return builtIn.trim();
  const root = resolveSourceTreeRoot(import.meta.dir);
  return root === null ? null : readCommitFromGit(root);
};

/** The commit of the tmax that runs: asked once, then kept (the spec: "asks git once ... and keeps the answer"). */
export const tmaxCommit = askedOnce(askCommit);
