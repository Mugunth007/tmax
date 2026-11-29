/**
 * @file copy-file-calls.test.ts
 * @description #369 — the rows the tables lacked (the coach of round 6,
 *   GRADE/369/COACH-6.md), for each class of the copy.
 *
 *   Each row goes to the exact call its name says — the hook acts before
 *   that call or answers for it — and runs through both ways of the copy,
 *   the synchronous and the asynchronous. The harness (the sandbox, the
 *   snapshot by identity, the two drivers, the hooks) is
 *   `test/helpers/copy-file-sandbox.ts`.
 *
 *   1. THE TRAILING SEPARATOR, and the codes of the kernel: the reader of a
 *      destination answers what the kernel answers.
 *   2. RECORDING: an entry is written down before the call that identifies
 *      it — for every kind of made entry — and when its identity cannot be
 *      read it stays and is said so.
 *   3. OWNERSHIP: the mode of a made folder goes through a descriptor of
 *      that folder; what is reached through a name is said to be.
 *   4. THE BYTES: every byte read is written, whatever a write answers.
 *   5. MODES AND FAILURES of each call.
 *   6. LINKS inside a source that lead nowhere.
 *   7. THE PRIMITIVE AND THE COMMAND asked what they say about a copy that
 *      left something behind.
 */

import { describe, test, expect } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { copyHooks, readDestination, type CopyHooks, type CopyOp } from "../../src/editor/api/file-ops.ts";
import { abc, actBefore, callPrimitive, callTheCommand, changes, diskKeepsSetId, drop, DRIVERS, failIdentityAfter, failure, full, NOTHING, patternFile, pathOf, plan, SANDBOX_KEEPS_SET_ID, sandbox, snapshot } from "../helpers/copy-file-sandbox.ts";
import { tmpdir } from "node:os";

/** What the kernel says of a spelling: "a folder", "not there", or its error code. */
function kernelAnswer(spelling: string): string {
  try {
    return statSync(spelling).isDirectory() ? "a folder" : "a file";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? String(e);
  }
}

/** What a failed copy names; the test fails when the copy did not fail. */
function residueOf(outcome: { ok: boolean; residue?: string[] }): string[] {
  if (outcome.ok) throw new Error("the copy was to fail");
  return outcome.residue ?? [];
}

/** What the reader says of a spelling, in the kernel's words. */
function readerAnswer(spelling: string): string {
  const where = readDestination(spelling);
  if (where.kind === "taken") return statSync(spelling).isDirectory() ? "a folder" : "a file";
  if (where.kind === "noPath") return where.code;
  return "ENOENT"; // nothing has the name: what the kernel answers for that spelling
}

// ── 1. the trailing separator ──────────────────────────────────────────────

describe("#369 — a destination read as the kernel reads it, separator and codes included", () => {
  const LAST: { kind: string; copied: boolean }[] = [
    { kind: "folder", copied: false },
    { kind: "link-to-folder", copied: false },
    { kind: "ordinary", copied: false },
    { kind: "link-to-ordinary", copied: false },
    { kind: "dangling", copied: false },
    { kind: "missing", copied: true },
  ];
  for (const driver of DRIVERS) {
    for (const last of LAST) {
      test(`${driver.name}: ${last.kind}/ — a trailing slash after it: the reader answers as the kernel does, and the copy follows`, async () => {
        const root = sandbox();
        try {
          const dest = `${root}/${last.kind}/`;
          const kernel = kernelAnswer(dest);
          expect(readerAnswer(dest), "the reader and the kernel").toBe(kernel);
          const before = snapshot(root);
          const answer = await callPrimitive(join(root, "src"), dest, driver.name);
          expect(answer).toEqual({ value: last.copied });
          const diff = changes(before, snapshot(root));
          if (last.copied) {
            // A folder is made under the name: nothing else.
            expect(kernel).toBe("ENOENT");
            expect(lstatSync(join(root, last.kind)).isDirectory()).toBe(true);
            for (const added of diff.added) expect(added === last.kind || added.startsWith(`${last.kind}/`), added).toBe(true);
          } else {
            expect(diff).toEqual(NOTHING);
          }
        } finally {
          drop(root);
        }
      });
    }
  }

  const CODES: { name: string; spelling: (root: string) => string }[] = [
    { name: "a dot after a plain file", spelling: (root) => `${root}/ordinary/.` },
    { name: "a dot-dot after a plain file", spelling: (root) => `${root}/ordinary/..` },
    { name: "a dot after a link to a plain file", spelling: (root) => `${root}/link-to-ordinary/.` },
    { name: "a dot-dot after a link to a plain file", spelling: (root) => `${root}/link-to-ordinary/..` },
    { name: "a dot-dot after a component that is not there", spelling: (root) => `${root}/missing/..` },
    { name: "a dot, a dot-dot and a name after a component that is not there", spelling: (root) => `${root}/missing/./../x` },
    { name: "a name after a link that leads nowhere", spelling: (root) => `${root}/dangling/x` },
    { name: "a dot-dot after a link that leads nowhere", spelling: (root) => `${root}/dangling/..` },
    { name: "a name after a link loop", spelling: (root) => `${root}/loop/x` },
    { name: "a dot-dot after a link loop", spelling: (root) => `${root}/loop/../x` },
    { name: "a name inside a folder that cannot be read", spelling: (root) => `${root}/locked/x` },
    { name: "a dot-dot after a folder that cannot be read", spelling: (root) => `${root}/locked/../x` },
  ];
  for (const row of CODES) {
    test(`${row.name}: the reader answers the kernel's own code`, () => {
      const root = sandbox();
      try {
        const dest = row.spelling(root);
        expect(kernelAnswer(dest)).not.toBe("a folder"); // the spelling is one the kernel refuses
        expect(readerAnswer(dest)).toBe(kernelAnswer(dest));
      } finally {
        drop(root);
      }
    });
  }

  for (const driver of DRIVERS) {
    for (const row of CODES) {
      test(`${driver.name}: ${row.name}: not copied, and nothing made`, async () => {
        const root = sandbox();
        try {
          const before = snapshot(root);
          expect(await callPrimitive(join(root, "src"), row.spelling(root), driver.name)).toEqual({ value: false });
          expect(changes(before, snapshot(root))).toEqual(NOTHING);
        } finally {
          drop(root);
        }
      });
    }
  }
});

// ── 2. recording ───────────────────────────────────────────────────────────

describe("#369 — every entry made is written down before the call that identifies it", () => {
  /** A made entry of a copy of `full`: the number of its creation, and its place. */
  const OF_FULL = [
    { name: "the root folder of the copy", creation: 1, at: "the-copy" },
    { name: "a folder inside the copy", creation: 2, at: "the-copy/inner" },
    { name: "a file of the copy", creation: 3, at: "the-copy/inner/deep.txt" },
    { name: "a link of the copy", creation: 4, at: "the-copy/link.txt" },
  ];
  const OF_PARENTS = [
    { name: "the first folder made to hold the destination", creation: 1, at: "p1" },
    { name: "a later folder made to hold the destination", creation: 2, at: "p1/p2" },
  ];
  for (const driver of DRIVERS) {
    for (const entry of [...OF_FULL, ...OF_PARENTS]) {
      const withParents = entry.creation <= 2 && entry.at.startsWith("p1");
      test(`${driver.name}: ${entry.name}: its identity cannot be read — the copy fails, it stays, and its name is given`, async () => {
        const root = sandbox();
        try {
          const source = withParents ? abc(root) : full(root);
          const dest = withParents ? join(root, "p1", "p2", "the-copy") : join(root, "the-copy");
          const outcome = await driver.run({ ...plan(source, dest), hooks: failIdentityAfter(entry.creation) });
          expect(residueOf(outcome)).toContain(join(root, entry.at));
          // (By `lstat`: a link of the copy can lead nowhere while the copy is not finished.)
          expect(lstatSync(join(root, entry.at), { throwIfNoEntry: false })).not.toBe(undefined);
        } finally {
          drop(root);
        }
      });

      test(`${driver.name}: ${entry.name}: removed by somebody else before the undo looks — nothing of it stays, and it is not given`, async () => {
        const root = sandbox();
        try {
          const source = withParents ? abc(root) : full(root);
          const dest = withParents ? join(root, "p1", "p2", "the-copy") : join(root, "the-copy");
          const outcome = await driver.run({ ...plan(source, dest), hooks: failIdentityAfter(entry.creation, true) });
          // It is not given; every other entry of the copy is gone too: nothing is said.
          expect(residueOf(outcome)).toEqual([]);
        } finally {
          drop(root);
        }
      });
    }
  }
});

// ── 3. ownership ───────────────────────────────────────────────────────────

/** A source in 0555 with a folder in 0555 inside: the copy puts two final modes on. */
function readOnlyTree(root: string): string {
  const source = join(root, "read-only");
  mkdirSync(join(source, "inner"), { recursive: true });
  writeFileSync(join(source, "inner", "deep.txt"), "deep");
  chmodSync(join(source, "inner"), 0o555);
  chmodSync(source, 0o555);
  return source;
}

describe("#369 — the mode of a made folder goes through a descriptor of that folder; what is reached through a name is said to be", () => {
  for (const driver of DRIVERS) {
    test(`${driver.name}: the folder replaced after it was opened for its final mode and before it was identified: the replacement keeps its mode; the copy's folder, moved away, gets its own`, async () => {
      const root = sandbox();
      try {
        const source = readOnlyTree(root);
        const target = join(root, "the-copy");
        const moved = join(root, "moved-away");
        // The identities read through a descriptor, in order: the destination folder, the inner
        // folder, the file in it, the inner folder again (its final mode), the destination
        // folder again (its final mode). The fifth is the one before which the name changes.
        let acted = 0;
        const hooks = actBefore("fdentry", "", () => { renameSync(target, moved); mkdirSync(target, 0o755); acted += 1; }, 5);
        const outcome = await driver.run({ ...plan(source, target), hooks });
        expect(acted, "the hook acted once, at the fifth identity read").toBe(1);
        expect(outcome).toEqual({ ok: true });
        expect(lstatSync(target).mode & 0o777).toBe(0o755);
        expect(readdirSync(target)).toEqual([]);
        expect(lstatSync(moved).mode & 0o777).toBe(0o555);
      } finally {
        chmodSync(join(root, "moved-away", "inner"), 0o755);
        drop(root);
      }
    });

    test(`${driver.name}: in the undo, a folder with its final read-only mode replaced before it is opened again: the replacement keeps its mode and is not gone into; the folder that holds it is given`, async () => {
      const root = sandbox();
      try {
        const source = readOnlyTree(root);
        const target = join(root, "the-copy");
        const inner = join(target, "inner");
        const movedInner = join(root, "moved-inner");
        // The copy fails on the last mode (the root's): the inner folder is 0555 by then. The undo
        // opens it again: that is the second time the inner folder is opened.
        let acted = 0;
        let modes = 0;
        let opens = 0;
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "fchmod" && ++modes === 3) throw failure("EIO");
          if (call.op === "opendir" && call.path === inner && ++opens === 2) { renameSync(inner, movedInner); mkdirSync(inner, 0o755); acted += 1; }
        } };
        const outcome = await driver.run({ ...plan(source, target), hooks });
        expect(acted, "the hook acted at the undo's own open of the inner folder").toBe(1);
        // The file of the copy went with the folder that moved; the destination folder now holds
        // somebody's folder, and stays: it is said.
        expect(outcome).toEqual({ ok: false, residue: [target] });
        expect(lstatSync(inner).mode & 0o777).toBe(0o755);
        expect(readdirSync(inner)).toEqual([]);
        chmodSync(movedInner, 0o755);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a FILE of the copy replaced right before the undo looks at it: the replacement stays, with what it holds, and the folder that holds it is given`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const a = join(target, "a.txt");
        // The copy fails on c.txt; the first look at a.txt by name is the undo's.
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "open" && call.path === join(target, "c.txt")) throw failure("EIO");
          if (call.op === "lstat" && call.path === a) { renameSync(a, join(root, "moved-a.txt")); writeFileSync(a, "user"); }
        } };
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [target] });
        expect(readdirSync(target)).toEqual(["a.txt"]);
        expect(readFileSync(a, "utf8")).toBe("user");
        expect(readFileSync(join(root, "moved-a.txt"), "utf8")).toBe("aaa");
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: something put at the name of a file of the copy right before that file is made — an empty folder, or a link that leads nowhere: it stays, and the folder that holds it is given`, async () => {
      const root = sandbox();
      try {
        for (const put of [() => mkdirSync(join(root, "the-copy", "b.txt")), () => symlinkSync("nope", join(root, "the-copy", "b.txt"))]) {
          const source = abc(root);
          const target = join(root, "the-copy");
          const hooks = actBefore("open", join(target, "b.txt"), put);
          expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [target] });
          expect(existsSync(join(target, "a.txt"))).toBe(false);
          expect(lstatSync(join(target, "b.txt")).isSymbolicLink() || lstatSync(join(target, "b.txt")).isDirectory()).toBe(true);
          rmSync(target, { recursive: true, force: true });
          rmSync(source, { recursive: true, force: true });
        }
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: SAID, NOT CLOSED — a folder of the copy replaced while it is filled: what is made after goes into the replacement, by the name of its parent`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const moved = join(root, "moved-away");
        const hooks = actBefore("open", join(target, "b.txt"), () => { renameSync(target, moved); mkdirSync(target); });
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: true });
        // The first file went into the copy's folder, before its name was taken away.
        expect(readdirSync(moved)).toEqual(["a.txt"]);
        // The other two went into the folder that has the name now.
        expect(readdirSync(target).sort()).toEqual(["b.txt", "c.txt"]);
      } finally {
        drop(root);
      }
    });
  }
});

// ── 4. the bytes ───────────────────────────────────────────────────────────

describe("#369 — every byte read is written, whatever a write answers", () => {
  const BLOCK = 1 << 20;
  type Answer = (call: Extract<CopyOp, { op: "write" }>, writes: number, written: number) => number;

  /** Answer for every write: the test writes what it says it wrote. */
  const writesAnswering = (how: Answer): CopyHooks => {
    let calls = 0;
    let written = 0;
    return {
      answer(call, perform) {
        if (call.op !== "write") return perform();
        calls += 1;
        const n = how(call, calls, written);
        return writeSync(call.file.fd, call.block, call.offset, n);
      },
    };
  };

  const ROWS: { name: string; length: number; how: Answer }[] = [
    { name: "no write takes more than seven bytes", length: 40_000, how: (call) => Math.min(7, call.length) },
    { name: "the first write of the file takes a thousand bytes of its block", length: 2_500_000, how: (call, calls) => (calls === 1 ? 1_000 : call.length) },
    { name: "a later write inside a block takes one byte, again and again", length: 300_000, how: (call, calls) => (calls === 2 || calls === 3 ? 1 : call.length) },
    { name: "the first write of the second block takes half of it", length: 2_500_000, how: (call, _calls, written) => (written === BLOCK ? call.length / 2 : call.length) },
  ];
  for (const driver of DRIVERS) {
    for (const row of ROWS) {
      test(`${driver.name}: ${row.name}: the copy is the whole file`, async () => {
        const root = sandbox();
        try {
          const content = patternFile(join(root, "big"), row.length);
          const target = join(root, "the-copy");
          expect(await driver.run({ ...plan(join(root, "big"), target), hooks: writesAnswering(row.how) })).toEqual({ ok: true });
          expect(readFileSync(target).equals(content)).toBe(true);
        } finally {
          drop(root);
        }
      });
    }

    test(`${driver.name}: a write that answers zero: the copy fails at once, and leaves nothing`, async () => {
      const root = sandbox();
      try {
        patternFile(join(root, "big"), 3_000);
        const target = join(root, "the-copy");
        const outcome = await driver.run({ ...plan(join(root, "big"), target), hooks: writesAnswering(() => 0) });
        expect(outcome).toEqual({ ok: false, residue: [] });
        expect(readdirSync(root).includes("the-copy")).toBe(false);
      } finally {
        drop(root);
      }
    }, 10_000);

    test(`${driver.name}: a write that answers MORE than was asked: the copy fails at once, and leaves nothing`, async () => {
      const root = sandbox();
      try {
        patternFile(join(root, "big"), 3_000);
        const target = join(root, "the-copy");
        // The whole block is written, and the count claims one byte more.
        const hooks: CopyHooks = {
          answer(call, perform) {
            if (call.op !== "write") return perform();
            writeSync(call.file.fd, call.block, call.offset, call.length);
            return call.length + 1;
          },
        };
        expect(await driver.run({ ...plan(join(root, "big"), target), hooks })).toEqual({ ok: false, residue: [] });
        expect(readdirSync(root).includes("the-copy")).toBe(false);
      } finally {
        drop(root);
      }
    }, 10_000);

    test(`${driver.name}: a write that fails after a part of its block was written: the copy fails, and leaves nothing`, async () => {
      const root = sandbox();
      try {
        patternFile(join(root, "big"), 300_000);
        const target = join(root, "the-copy");
        const hooks: CopyHooks = {
          answer(call, perform) {
            if (call.op !== "write") return perform();
            writeSync(call.file.fd, call.block, call.offset, 500);
            throw failure("ENOSPC");
          },
        };
        expect(await driver.run({ ...plan(join(root, "big"), target), hooks })).toEqual({ ok: false, residue: [] });
        expect(readdirSync(root).includes("the-copy")).toBe(false);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: reads that bring less than a block each time: the copy is the whole file`, async () => {
      const root = sandbox();
      try {
        const content = patternFile(join(root, "big"), 300_000);
        const target = join(root, "the-copy");
        const hooks: CopyHooks = {
          answer(call, perform) {
            if (call.op !== "read") return perform();
            return readSync(call.source.fd, call.block, 0, 10_000, null);
          },
        };
        expect(await driver.run({ ...plan(join(root, "big"), target), hooks })).toEqual({ ok: true });
        expect(readFileSync(target).equals(content)).toBe(true);
      } finally {
        drop(root);
      }
    });
  }
});

// ── 5. modes and failures ──────────────────────────────────────────────────

describe("#369 — the modes with their special bits, a folder that cannot be read inside a source, and a failure of each call on a made entry", () => {
  for (const driver of DRIVERS) {
    for (const mode of [0o2755, 0o1755, 0o555]) {
      // Where the disk drops the set-id bit it is not the copy's to keep: the row is skipped, and says so.
      const needsSetId = (mode & 0o6000) !== 0;
      test.skipIf(needsSetId && !SANDBOX_KEEPS_SET_ID)(`${driver.name}: the copy of a folder in ${mode.toString(8)} with a folder in ${mode.toString(8)} inside has those modes${needsSetId && !SANDBOX_KEEPS_SET_ID ? " — SKIPPED: the temp folder of this machine drops a folder's set-id bit" : ""}`, async () => {
        const root = sandbox();
        try {
          const source = join(root, "modes");
          mkdirSync(join(source, "inner"), { recursive: true });
          writeFileSync(join(source, "inner", "deep.txt"), "deep");
          chmodSync(join(source, "inner"), mode);
          chmodSync(source, mode);
          const target = join(root, "the-copy");
          const args = plan(source, target);
          expect(await driver.run(args)).toEqual({ ok: true });
          expect(lstatSync(target).mode & 0o7777).toBe(mode);
          expect(lstatSync(join(target, "inner")).mode & 0o7777).toBe(mode);
        } finally {
          drop(root);
        }
      });
    }

    // The source lies where the bit is kept (the home folder of the test); the destination lies under /tmp, where it is dropped.
    const HOME_KEEPS_SET_ID = diskKeepsSetId(process.env.HOME!);
    const TMP_KEEPS_SET_ID = diskKeepsSetId("/tmp");
    test.skipIf(!HOME_KEEPS_SET_ID || TMP_KEEPS_SET_ID)(`${driver.name}: SAID, A RULE FOR THE USER — a mode bit the disk of the destination does not keep is dropped, and the copy succeeds${!HOME_KEEPS_SET_ID ? " — SKIPPED: the home folder of this test lies where the bit is dropped too" : TMP_KEEPS_SET_ID ? " — SKIPPED: /tmp keeps the bit on this machine" : ""}`, async () => {
      const root = sandbox();
      const home = mkdtempSync(join(process.env.HOME!, "tmax-369-home-"));
      const elsewhere = mkdtempSync("/tmp/tmax-369-elsewhere-");
      try {
        const source = join(home, "set-id");
        mkdirSync(source);
        writeFileSync(join(source, "a.txt"), "a");
        chmodSync(source, 0o2755);
        expect(lstatSync(source).mode & 0o7777).toBe(0o2755);
        const target = join(elsewhere, "the-copy");
        expect(await driver.run(plan(source, target))).toEqual({ ok: true });
        expect(lstatSync(target).mode & 0o7777).toBe(0o755);
        expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("a");
      } finally {
        chmodSync(join(home, "set-id"), 0o755);
        drop(root);
        rmSync(home, { recursive: true, force: true });
        rmSync(elsewhere, { recursive: true, force: true });
      }
    });

    test(`${driver.name}: a folder inside the source that cannot be read (000): the copy fails and leaves nothing`, async () => {
      const root = sandbox();
      try {
        const source = join(root, "tree");
        mkdirSync(join(source, "closed"), { recursive: true });
        writeFileSync(join(source, "closed", "a.txt"), "a");
        writeFileSync(join(source, "note.txt"), "n");
        const args = plan(source, join(root, "the-copy"));
        chmodSync(join(source, "closed"), 0o000);
        try {
          expect(await driver.run(args)).toEqual({ ok: false, residue: [] });
          expect(readdirSync(root).includes("the-copy")).toBe(false);
        } finally {
          chmodSync(join(source, "closed"), 0o700);
        }
      } finally {
        drop(root);
      }
    });

    /** Fail the n-th call of a kind whose calls have no path of their own. */
    const failAt = (op: CopyOp["op"], nth: number): CopyHooks => actBefore(op, "", () => { throw failure("EIO"); }, nth);

    test(`${driver.name}: the mode of a file of the copy cannot be put on: the copy fails and leaves nothing`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const before = snapshot(root);
        // The first mode put on a file is a.txt's.
        expect(await driver.run({ ...plan(source, join(root, "the-copy")), hooks: failAt("fchmod", 1) })).toEqual({ ok: false, residue: [] });
        expect(changes(before, snapshot(root))).toEqual(NOTHING);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a file of the copy cannot be closed: the copy fails and leaves nothing`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const before = snapshot(root);
        // The closes of the copy of a.txt, in order: the destination folder's (after it was
        // identified), the SOURCE file's (after its content was read), the copy's own.
        // The test closes what it makes fail, so that nothing stays open.
        let closes = 0;
        let acted = 0;
        const hooks: CopyHooks = {
          answer(call, perform) {
            if (call.op !== "close") return perform();
            closes += 1;
            if (closes !== 3) return perform();
            acted += 1;
            // (Under the asynchronous driver the close is begun here; the hook itself stays synchronous.)
            call.file.handle?.close().catch(() => undefined);
            throw failure("EIO");
          },
        };
        expect(await driver.run({ ...plan(source, join(root, "the-copy")), hooks })).toEqual({ ok: false, residue: [] });
        expect(acted).toBe(1);
        expect(closes).toBe(3);
        expect(changes(before, snapshot(root))).toEqual(NOTHING);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: the destination folder cannot be opened to be identified: the copy fails, the folder stays, and it is the one name given`, async () => {
      const root = sandbox();
      try {
        const target = join(root, "the-copy");
        // Written down before it is opened: the undo cannot tell it from another's, so it stays and is said.
        const source = abc(root);
        const before = snapshot(root);
        expect(await driver.run({ ...plan(source, target), hooks: actBefore("opendir", target, () => { throw failure("EIO"); }) })).toEqual({ ok: false, residue: [target] });
        expect(readdirSync(target)).toEqual([]);
        expect(changes(before, snapshot(root)).added).toEqual(["the-copy"]);
      } finally {
        drop(root);
      }
    });
  }
});

// ── 6. links that lead nowhere ─────────────────────────────────────────────

describe("#369 — a link inside a source that leads nowhere is copied as its text, and is not followed", () => {
  const LINKS = [
    { name: "a link that leads nowhere", text: "no-such-target" },
    { name: "a link loop", text: "the-loop" },
  ];
  for (const driver of DRIVERS) {
    for (const link of LINKS) {
      test(`${driver.name}: ${link.name}: the text is kept, and the copy leads nowhere too`, async () => {
        const root = sandbox();
        try {
          const source = join(root, "links");
          mkdirSync(source);
          writeFileSync(join(source, "note.txt"), "n");
          symlinkSync(link.text, join(source, link.text === "the-loop" ? "the-loop" : "dead"));
          const target = join(root, "the-copy");
          expect(await driver.run(plan(source, target))).toEqual({ ok: true });
          const copied = join(target, link.text === "the-loop" ? "the-loop" : "dead");
          expect(lstatSync(copied).isSymbolicLink()).toBe(true);
          expect(readlinkSync(copied)).toBe(link.text);
          expect(() => realpathSync(copied)).toThrow();
        } finally {
          drop(root);
        }
      });
    }
  }
});

// ── 7. the primitive and the command ───────────────────────────────────────

describe("#369 — the primitive and the command, asked what they say about a copy that left something behind", () => {
  test("the primitive answers an error that names what stayed (both ways), and the command shows it", async () => {
    const root = sandbox();
    // A copy that fails on c.txt and cannot remove a.txt: a.txt stays, and the folder that holds it.
    copyHooks.before = (call) => {
      if (call.op === "open" && call.path.endsWith("c.txt")) throw failure("EIO");
      if (call.op === "unlink" && call.path.endsWith("a.txt")) throw failure("EACCES");
    };
    try {
      const source = abc(root);
      const a = join(root, "sync", "the-copy", "a.txt");
      const folder = join(root, "sync", "the-copy");
      const sync = await callPrimitive(source, join(root, "sync", "the-copy"), "sync");
      expect(sync.value).toBeUndefined();
      expect(sync.error).toContain("left behind");
      expect(sync.error).toContain(a);
      expect(sync.error).toContain(folder);
      // The asynchronous way: the interpreter answers the refused promise as the same error.
      const asynchronous = await callPrimitive(source, join(root, "async", "the-copy"), "async");
      expect(asynchronous.value).toBeUndefined();
      expect(asynchronous.error).toContain("left behind");
      expect(asynchronous.error).toContain(join(root, "async", "the-copy", "a.txt"));
      // The command shows the error after its own words.
      const status = await callTheCommand(source, join(root, "command", "the-copy"));
      expect(status).toContain("copy-file: failed to copy");
      expect(status).toContain("left behind");
      expect(status).toContain("a.txt");
      expect(readFileSync(join(root, "command", "the-copy", "a.txt"), "utf8")).toBe("aaa");
    } finally {
      copyHooks.before = undefined;
      copyHooks.answer = undefined;
      drop(root);
    }
  });

  test("without the hooks the primitive copies as before: the hooks leave nothing behind in it", async () => {
    const root = sandbox();
    try {
      const source = abc(root);
      expect(await callPrimitive(source, join(root, "the-copy"), "sync")).toEqual({ value: true });
      expect(await callPrimitive(source, join(root, "the-copy-2"), "async")).toEqual({ value: true });
    } finally {
      drop(root);
    }
  });
});
