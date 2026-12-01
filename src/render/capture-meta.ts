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
import { existsSync } from "node:fs";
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

/** The two fields of an EditorState the buffer and its file are read from. */
export interface CaptureStateFields {
  currentBufferName?: string | null;
  currentFilename?: string | null;
}

/** A short commit as git prints it (`git rev-parse --short HEAD`): 7 to 40 hex digits. */
const isCommit = (value: string | null | undefined): value is string =>
  typeof value === "string" && /^[0-9a-f]{7,40}$/.test(value.trim());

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
  const name = state.currentBufferName ?? undefined;
  const filename = state.currentFilename ?? undefined;
  // A file buffer is keyed by its path, and the status line of the frame names
  // it by the file's base name (`captureFrame`): the buffer shown is that name.
  const shown = filename ?? name;
  // The file is the state's filename, or the path a file buffer is keyed by.
  const file = filename ?? (name !== undefined && name.includes("/") ? name : undefined);
  const meta: CaptureMeta = {
    buffer: shown ? basename(shown) : UNKNOWN,
    version: TMAX_VERSION,
    commit: tmaxCommit(),
    width,
    height,
    time: formatCaptureTime(now),
  };
  // A buffer with no file names the buffer only: there is no file entry at all.
  if (file !== undefined && file !== "") meta.file = file;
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

/**
 * Ask git, once, for the short commit of the tree at `root`. Null when git
 * cannot answer: no git, no tree, or an answer that is not a commit.
 */
export const readCommitFromGit = (root: string): string | null => {
  try {
    const git = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
    if (git.exitCode !== 0) return null;
    const answer = new TextDecoder().decode(git.stdout).trim();
    return isCommit(answer) ? answer : null;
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

// The answer is kept for the life of the process: git is asked once.
let commitKept: string | null = null;

/** The commit of the tmax that runs: read once, then kept. */
export const tmaxCommit = (): string => {
  if (commitKept === null) {
    const root = resolveSourceTreeRoot(import.meta.dir);
    // `typeof` first: in a source tree nothing defines TMAX_COMMIT, and a bare
    // read of it would throw. In the binary the bundler folds this test away.
    const builtIn = typeof TMAX_COMMIT === "string" ? TMAX_COMMIT : undefined;
    commitKept = resolveCommit(builtIn, () => (root === null ? null : readCommitFromGit(root)));
  }
  return commitKept;
};
