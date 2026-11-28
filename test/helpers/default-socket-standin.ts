/**
 * @file default-socket-standin.ts
 * @description #380 — a stand-in for the default socket, for ONE test
 *   process alone.
 *
 *   `/tmp/tmax-<uid>/server` is the socket of the tmax the user is running.
 *   A test must never remove, bind or connect anything there. A test that
 *   needs "the default socket" works on a stand-in instead: the default
 *   socket path of a uid that has no account. `SUDO_UID` is the one hook
 *   `resolveUid()` offers: with it set, the default socket path of the
 *   process (and of a child that gets it in its environment) is
 *   `/tmp/tmax-<SUDO_UID>/server`.
 *
 *   The folder of the stand-in is RESERVED: it is made with an exclusive
 *   mkdir, so a folder that exists already — left by a crashed run, or
 *   made by another test process that runs at the same time — is never
 *   used, and never removed. Only the folder this process made is removed,
 *   by `release()`.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSocketFileState } from "../fixtures/default-socket-guard.ts";

/** The largest number `uid_t` holds on macOS and Linux, less one. No account has a uid near it. */
const UID_CEILING = 4294967294;

export class DefaultSocketStandIn {
  readonly uid: string;
  readonly dir: string;
  readonly socket: string;
  /** A private folder for what the spellings of the path need (links). */
  readonly folder: string;
  /** The links made by `linkInto()`: removed by `release()`. */
  private readonly links: string[] = [];

  private constructor(uid: string, dir: string) {
    this.uid = uid;
    this.dir = dir;
    this.socket = `${dir}/server`;
    this.folder = mkdtempSync(join(tmpdir(), "tmax-380-standin-"));
  }

  /**
   * Reserve `/tmp/tmax-<uid>` under `root` for this process. The uid is
   * derived from the process id, so no other live test process asks for the
   * same folder; when the folder exists anyway, the next uid is tried.
   */
  static reserve(root = "/tmp"): DefaultSocketStandIn {
    for (let attempt = 0; attempt < 100; attempt++) {
      const uid = String(UID_CEILING - process.pid - attempt);
      const dir = join(root, `tmax-${uid}`);
      try {
        mkdirSync(dir);
        return new DefaultSocketStandIn(uid, dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new Error(`no free folder tmax-<uid> was found under ${root} for the default socket stand-in`);
  }

  /** The environment that makes the stand-in the default socket of a process. */
  env(): { SUDO_UID: string } {
    return { SUDO_UID: this.uid };
  }

  /**
   * Empty the reserved folder. The folder itself stays: it is this
   * process's reservation (made with an exclusive mkdir), and removing it
   * would let another process reserve the same name.
   */
  clear(): void {
    for (const entry of readdirSync(this.dir)) {
      rmSync(join(this.dir, entry), { recursive: true, force: true });
    }
  }

  /** Remove the file at the default socket path (and the lock beside it); the folder and what else is in it stay. */
  removeSocketFile(): void {
    rmSync(this.socket, { force: true });
    rmSync(`${this.socket}.lock`, { force: true });
  }

  /** Put a stand-in FILE at the default socket path and return its identity. */
  plantFile(): string {
    writeFileSync(this.socket, "stand-in for the socket of the user's editor\n");
    return this.identity();
  }

  /** The identity (device, inode, creation time) of the file at the default socket path. */
  identity(): string {
    const state = readSocketFileState(this.socket);
    if (state.kind !== "present") throw new Error(`the stand-in ${this.socket} is not there`);
    return state.identity;
  }

  /** Make a link, in the private folder, to `target`, and return its path. */
  private linkTo(target: string): string {
    const link = join(this.folder, `link-${this.links.length}`);
    symlinkSync(target, link);
    this.links.push(link);
    return link;
  }

  /**
   * A link to a folder INSIDE the reserved folder. `<link>/..` is the
   * reserved folder only when the link is resolved before the `..`:
   * written characters only, it is the private folder.
   */
  linkInto(): string {
    mkdirSync(`${this.dir}/inner`, { recursive: true });
    return this.linkTo(`${this.dir}/inner`);
  }

  /** A link to the reserved folder itself: `<link>/server` is the stand-in file. */
  linkToFolder(): string {
    return this.linkTo(this.dir);
  }

  /** Remove the reserved folder and the private one. Nothing else is touched. */
  release(): void {
    rmSync(this.dir, { recursive: true, force: true });
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/**
 * Make the stand-in the default socket of THIS process for `body`: no
 * `TMAX_SOCKET`, and the uid of the stand-in. Both are put back afterwards.
 */
export const withDefaultSocket = async <T>(standIn: DefaultSocketStandIn, body: () => Promise<T>): Promise<T> => {
  const saved = { socket: process.env.TMAX_SOCKET, sudo: process.env.SUDO_UID };
  delete process.env.TMAX_SOCKET;
  process.env.SUDO_UID = standIn.uid;
  try {
    return await body();
  } finally {
    if (saved.socket === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = saved.socket;
    if (saved.sudo === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = saved.sudo;
  }
};
