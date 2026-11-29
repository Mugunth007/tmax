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

import { afterAll, describe, test, expect } from "bun:test";
import { chmodSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { copyHooks, readDestination, type CopyHooks, type CopyOp } from "../../src/editor/api/file-ops.ts";
import { abc, actBefore, callPrimitive, callTheCommand, changes, diskKeepsSetId, drop, DRIVERS, failIdentityAfter, failure, full, NOTHING, onTheMadeFile, patternFile, plan, SANDBOX_KEEPS_SET_ID, sandbox, snapshot } from "../helpers/copy-file-sandbox.ts";
import { tmpdir } from "node:os";
import { execSync, spawnSync } from "node:child_process";
import { createServer } from "node:net";

/**
 * The names a message says were left behind: the WHOLE list, each name on
 * its own, compared as a whole — so that a message that leaves one name
 * out, or brings one more, fails. (The paths of the sandboxes hold no
 * comma; a row must not use one.)
 */
function namesSaidAsLeftBehind(text: string): string[] {
  const marker = "left behind: ";
  expect(text.split(marker).length, "the message says what stayed exactly once").toBe(2);
  const names = text.slice(text.lastIndexOf(marker) + marker.length).split(", ");
  expect(names.every((name) => name.length > 0), "every name is a name").toBe(true);
  return names.sort();
}

/** Why a failed copy was refused; "" when it was not a refusal. */
function reasonOf(outcome: { ok: boolean; reason?: string }): string {
  return outcome.ok ? "" : outcome.reason ?? "";
}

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
        // The identities read through a descriptor, in order: the source root, the destination
        // folder, the source's inner folder, the file of the source's inner folder, the inner
        // folder of the copy, the file of the copy, the inner folder again (its final mode),
        // the destination folder again (its final mode). The eighth is the one before which
        // the name changes.
        let acted = 0;
        const hooks = actBefore("fdentry", "", () => { renameSync(target, moved); mkdirSync(target, 0o755); acted += 1; }, 8);
        const outcome = await driver.run({ ...plan(source, target), hooks });
        expect(acted, "the hook acted once, at the eighth identity read").toBe(1);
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
  /** One write as the copy made it: its number, the bytes written before it, what it asked, what it wrote. */
  type Write = { call: number; before: number; asked: number; wrote: number };

  /** Answer for every write with `how` bytes written for real, and log each write. */
  const writesAnswering = (how: (call: { asked: number; before: number }, callNumber: number) => number): { hooks: CopyHooks; log: () => Write[] } => {
    const log: Write[] = [];
    let written = 0;
    return {
      log: () => log,
      hooks: {
        answer(call, perform) {
          if (call.op !== "write") return perform();
          const wrote = writeSync(call.file.fd, call.block, call.offset, how({ asked: call.length, before: written }, log.length + 1));
          log.push({ call: log.length + 1, before: written, asked: call.length, wrote });
          written += wrote;
          return wrote;
        },
      },
    };
  };

  /** Run one write row: with the intervention (it happened, and the copy is the whole file) and without it (it did not happen). */
  async function writeRow(driver: (typeof DRIVERS)[number], length: number, how: (call: { asked: number; before: number }, callNumber: number) => number, happened: (log: Write[]) => boolean): Promise<void> {
    const root = sandbox();
    try {
      const content = patternFile(join(root, "big"), length);
      // Without the intervention the predicate is false: it can tell the row's case from a plain copy.
      const plain = writesAnswering((call) => call.asked);
      expect(await driver.run({ ...plan(join(root, "big"), join(root, "plain")), hooks: plain.hooks })).toEqual({ ok: true });
      expect(happened(plain.log()), "the predicate tells the intervention from a plain copy").toBe(false);
      // With it.
      const withIt = writesAnswering(how);
      expect(await driver.run({ ...plan(join(root, "big"), join(root, "the-copy")), hooks: withIt.hooks })).toEqual({ ok: true });
      expect(happened(withIt.log()), "the intervention happened as the row says").toBe(true);
      expect(readFileSync(join(root, "the-copy")).equals(content)).toBe(true);
    } finally {
      drop(root);
    }
  }

  const ROWS: { name: string; length: number; how: (call: { asked: number; before: number }, callNumber: number) => number; happened: (log: Write[]) => boolean }[] = [
    {
      name: "no write takes more than seven bytes",
      length: 40_000,
      how: (call) => Math.min(7, call.asked),
      // 40,000 bytes, seven at a time: 5,714 writes of seven bytes, then one of two.
      happened: (log) => log[0]?.asked === 40_000 && log[0]?.wrote === 7 && log.length === 5_715 && log.slice(0, -1).every((write) => write.wrote === 7) && log.at(-1)?.wrote === 2,
    },
    {
      name: "the first write of the file takes a thousand bytes of its block",
      length: 2_500_000,
      how: (call, callNumber) => (callNumber === 1 ? 1_000 : call.asked),
      happened: (log) => log[0]?.asked === BLOCK && log[0]?.wrote === 1_000 && log[1]?.asked === BLOCK - 1_000 && log[1]?.wrote === BLOCK - 1_000,
    },
    {
      name: "two later writes inside the first block take one byte each, again and again",
      length: 300_000,
      how: (call, callNumber) => (callNumber === 1 ? 1_000 : callNumber === 2 || callNumber === 3 ? 1 : call.asked),
      happened: (log) => log[0]?.wrote === 1_000 && log[1]?.asked === 299_000 && log[1]?.wrote === 1 && log[2]?.asked === 298_999 && log[2]?.wrote === 1 && log[3]?.asked === 298_998 && log[3]?.wrote === 298_998,
    },
    {
      name: "the first write of the second block takes half of it",
      length: 2_500_000,
      // The second block of a 2,500,000-byte file is a whole block: it asks for the block and takes half.
      how: (call) => (call.before === BLOCK ? call.asked / 2 : call.asked),
      happened: (log) => { const second = log.find((write) => write.before === BLOCK); return second?.asked === BLOCK && second?.wrote === BLOCK / 2 && log.some((write) => write.before === BLOCK + BLOCK / 2 && write.asked === BLOCK / 2 && write.wrote === BLOCK / 2); },
    },
  ];
  for (const driver of DRIVERS) {
    for (const row of ROWS) {
      test(`${driver.name}: ${row.name}: the intervention happened as said, and the copy is the whole file`, async () => {
        await writeRow(driver, row.length, row.how, row.happened);
      });
    }

    test(`${driver.name}: a write that answers zero: the copy fails at once, and leaves nothing`, async () => {
      const root = sandbox();
      try {
        patternFile(join(root, "big"), 3_000);
        const target = join(root, "the-copy");
        const outcome = await driver.run({ ...plan(join(root, "big"), target), hooks: writesAnswering(() => 0).hooks });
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

// ── 4b. the source ─────────────────────────────────────────────────────────

describe("#369 — a source entry is looked at, opened as what it was seen to be, and found to be that same entry before anything is made from it", () => {
  /** Replace the source entry at `path` right before the call that opens it; say whether the hook fired. */
  function replacedBeforeItsOpen(path: string, put: () => void): { hooks: CopyHooks; fired: () => number } {
    let fired = 0;
    return { fired: () => fired, hooks: actBefore("openSource", path, () => { put(); fired += 1; }) };
  }

  /** A sentinel file and what it holds. */
  const SENTINEL = "another file's bytes";

  /** What the source is replaced with: how it is put at `at`, what it holds, and what that is. */
  const PUT: { name: string; put: (root: string, at: string) => void; holds: (at: string) => unknown; asPut: unknown }[] = [
    { name: "another file", put: (_root, at) => { rmSync(at); writeFileSync(at, SENTINEL); }, holds: (at) => readFileSync(at, "utf8"), asPut: SENTINEL },
    { name: "a link to another file", put: (root, at) => { rmSync(at); writeFileSync(join(root, "the-other"), SENTINEL); symlinkSync("the-other", at); }, holds: (at) => readlinkSync(at), asPut: "the-other" },
    { name: "a folder", put: (_root, at) => { rmSync(at); mkdirSync(at); }, holds: (at) => readdirSync(at), asPut: [] },
  ];

  /** Run with the recording of every call, to tell what was made before the failure. */
  const withLog = (hooks: CopyHooks): { hooks: CopyHooks; ops: () => CopyOp[] } => {
    const ops: CopyOp[] = [];
    return { ops: () => ops, hooks: { before: (call) => { ops.push(call); hooks.before?.(call); } } };
  };

  for (const driver of DRIVERS) {
    for (const put of PUT) {
      test(`${driver.name}: the source file replaced by ${put.name} between the look and the open: the copy fails before anything is made, and the replacement is as it was put`, async () => {
        const root = sandbox();
        try {
          const source = join(root, "file.txt");
          const before = snapshot(root);
          const act = replacedBeforeItsOpen(source, () => put.put(root, source));
          const log = withLog(act.hooks);
          const target = join(root, "the-copy");
          expect(await driver.run({ ...plan(join(root, "file.txt"), target), hooks: log.hooks })).toEqual({ ok: false, residue: [] });
          expect(act.fired(), "the hook acted at the open of the source").toBe(1);
          expect(log.ops().filter((call) => call.op === "open" || call.op === "mkdir"), "nothing was made for the destination").toEqual([]);
          expect(existsSync(target)).toBe(false);
          expect(put.holds(source), "the replacement is as it was put").toEqual(put.asPut);
          const diff = changes(before, snapshot(root));
          expect(diff.changed, "only the source changed").toEqual(["file.txt"]);
          // (The file the link points to is the one other entry the hook made.)
          expect(diff.added.every((added) => added === "the-other")).toBe(true);
        } finally {
          drop(root);
        }
      });

      test(`${driver.name}: a file inside the source replaced by ${put.name} between its look and its open: the copy fails, nothing of it stays, and the replacement is as it was put`, async () => {
        const root = sandbox();
        try {
          const source = full(root);
          const note = join(source, "note.txt");
          const act = replacedBeforeItsOpen(note, () => put.put(root, note));
          const target = join(root, "the-copy");
          expect(await driver.run({ ...plan(source, target), hooks: act.hooks })).toEqual({ ok: false, residue: [] });
          expect(act.fired()).toBe(1);
          expect(existsSync(target), "the copy's own entries went").toBe(false);
          expect(put.holds(note), "the replacement is as it was put").toEqual(put.asPut);
        } finally {
          drop(root);
        }
      });
    }

    test(`${driver.name}: the source folder replaced by another folder between the look and the open: the copy fails before anything is made`, async () => {
      const root = sandbox();
      try {
        const source = full(root);
        const other = join(root, "another-folder");
        mkdirSync(other);
        writeFileSync(join(other, "other.txt"), "other");
        const act = replacedBeforeItsOpen(source, () => { renameSync(source, join(root, "moved-away")); renameSync(other, source); });
        const log = withLog(act.hooks);
        const target = join(root, "the-copy");
        expect(await driver.run({ ...plan(source, target), hooks: log.hooks })).toEqual({ ok: false, residue: [] });
        expect(act.fired()).toBe(1);
        expect(log.ops().filter((call) => call.op === "mkdir" && call.path === target)).toEqual([]);
        expect(existsSync(target)).toBe(false);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a folder inside the source replaced by another folder between its look and its open: the copy fails before that child is made, and nothing of the copy stays`, async () => {
      const root = sandbox();
      try {
        const source = full(root);
        const inner = join(source, "inner");
        const other = join(root, "another-folder");
        mkdirSync(other);
        writeFileSync(join(other, "other.txt"), "other");
        const act = replacedBeforeItsOpen(inner, () => { renameSync(inner, join(root, "moved-away")); renameSync(other, inner); });
        const log = withLog(act.hooks);
        const target = join(root, "the-copy");
        expect(await driver.run({ ...plan(source, target), hooks: log.hooks })).toEqual({ ok: false, residue: [] });
        expect(act.fired()).toBe(1);
        expect(log.ops().filter((call) => call.op === "mkdir" && call.path === join(target, "inner"))).toEqual([]);
        expect(existsSync(target)).toBe(false);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a link inside the source replaced by a link of another text between its look and its reading: the copy fails, and nothing of it stays`, async () => {
      const root = sandbox();
      try {
        const source = full(root);
        const link = join(source, "link.txt");
        let fired = 0;
        const hooks = actBefore("readlink", link, () => { rmSync(link); symlinkSync("elsewhere.txt", link); fired += 1; });
        const target = join(root, "the-copy");
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: false, residue: [] });
        expect(fired).toBe(1);
        expect(readlinkSync(link)).toBe("elsewhere.txt");
        expect(existsSync(target)).toBe(false);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: a source file whose identification fails: the copy fails before anything is made, and the source is closed`, async () => {
      const root = sandbox();
      try {
        // The hook keeps what the open of the SOURCE answered, fails the identification of that
        // very file, and the test then asks whether its descriptor is still open.
        let opened: { fd: number; handle?: { fd: number } } | undefined;
        let acted = 0;
        const seen = (call: CopyOp, answer: unknown): unknown => {
          if (call.op === "openSource") opened = answer as { fd: number };
          else if (call.op === "fdentry" && opened !== undefined && call.file.fd === opened.fd) { acted += 1; throw failure("EIO"); }
          return answer;
        };
        const hooks: CopyHooks = driver.name === "sync"
          ? { answer: (call, perform) => seen(call, perform()) }
          : { answer: async (call, perform) => seen(call, await perform()) };
        const before = snapshot(root);
        const target = join(root, "the-copy");
        expect(await driver.run({ ...plan(join(root, "file.txt"), target), hooks })).toEqual({ ok: false, residue: [] });
        expect(acted).toBe(1);
        expect(existsSync(target)).toBe(false);
        expect(changes(before, snapshot(root))).toEqual(NOTHING);
        if (driver.name === "sync") expect(() => fstatSync(opened!.fd)).toThrow();
        else expect(opened!.handle!.fd, "a closed handle has no descriptor any more").toBe(-1);
      } finally {
        drop(root);
      }
    });

    test(`${driver.name}: SAID, NOT CLOSED — a folder of the source replaced after it was identified and before its children are listed (they are listed by name): the copy holds the children of the folder that has the name then`, async () => {
      const root = sandbox();
      try {
        const source = full(root);
        const other = join(root, "another-folder");
        mkdirSync(other);
        writeFileSync(join(other, "other.txt"), "other");
        let fired = 0;
        const hooks = actBefore("readdir", source, () => { renameSync(source, join(root, "moved-away")); renameSync(other, source); fired += 1; });
        const target = join(root, "the-copy");
        expect(await driver.run({ ...plan(source, target), hooks })).toEqual({ ok: true });
        expect(fired).toBe(1);
        expect(readdirSync(target)).toEqual(["other.txt"]);
      } finally {
        drop(root);
      }
    });
  }

  test("the root of the source is resolved by name before the first look: an entry put there before that look is the source the copy sees (SAID, NOT CLOSED)", async () => {
    const root = sandbox();
    try {
      const source = join(root, "file.txt");
      const other = join(root, "the-other");
      writeFileSync(other, SENTINEL);
      let fired = 0;
      copyHooks.before = (call) => {
        if (call.op === "lstat" && call.path === realpathSync(source) && fired === 0) { renameSync(source, join(root, "moved-away")); renameSync(other, source); fired += 1; }
      };
      try {
        expect(await callPrimitive(source, join(root, "the-copy"), "sync")).toEqual({ value: true });
        expect(fired).toBe(1);
        expect(readFileSync(join(root, "the-copy"), "utf8")).toBe(SENTINEL);
      } finally {
        copyHooks.before = undefined;
      }
    } finally {
      drop(root);
    }
  });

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
        // The close that fails is the one of the file the copy MADE. The test closes it, so that
        // nothing stays open (under the asynchronous driver the close is only begun here).
        let acted = 0;
        const hooks = onTheMadeFile(driver.name, (call) => {
          if (call.op !== "close") return;
          acted += 1;
          call.file.handle?.close().catch(() => undefined);
          throw failure("EIO");
        });
        expect(await driver.run({ ...plan(source, join(root, "the-copy")), hooks })).toEqual({ ok: false, residue: [] });
        expect(acted).toBe(1);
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
      // Every recorded name at which something stayed, the whole list: the file, the folder that
      // holds it, and the folder the copy made to hold that one (`sync` did not exist).
      expect(namesSaidAsLeftBehind(sync.error ?? "")).toEqual([a, folder, join(root, "sync")].sort());
      // The asynchronous way: the interpreter answers the refused promise as the same error.
      const asynchronous = await callPrimitive(source, join(root, "async", "the-copy"), "async");
      expect(asynchronous.value).toBeUndefined();
      expect(namesSaidAsLeftBehind(asynchronous.error ?? "")).toEqual([join(root, "async", "the-copy", "a.txt"), join(root, "async", "the-copy"), join(root, "async")].sort());
      // The command shows the error after its own words.
      const status = await callTheCommand(source, join(root, "command", "the-copy"));
      expect(status).toContain("copy-file: failed to copy");
      expect(namesSaidAsLeftBehind(status)).toEqual([join(root, "command", "the-copy", "a.txt"), join(root, "command", "the-copy"), join(root, "command")].sort());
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

// ── 8. what the undo finds at the recorded name of a made entry ─────────────

describe("#369 — what the undo finds at the RECORDED NAME of a made entry (ADR-0331: the recorded names are all it can look at)", () => {
  /** A source with an empty folder and a file: the copy makes the folder `inner`, then the file; the file's making fails. */
  function folderAndFile(root: string): string {
    const source = join(root, "tree");
    mkdirSync(join(source, "inner"), { recursive: true });
    writeFileSync(join(source, "z-last.txt"), "z");
    return source;
  }

  /** What is put in place of a made entry: a file with other bytes, or an empty folder. */
  const anotherEntry = (at: string, kind: "a file" | "a folder"): void => {
    rmSync(at, { recursive: true, force: true });
    if (kind === "a file") writeFileSync(at, "user");
    else mkdirSync(at);
  };
  const asPut = (at: string, kind: "a file" | "a folder"): unknown => (kind === "a file" ? readFileSync(at, "utf8") : readdirSync(at));

  /**
   * The states of a made entry at its recorded name when the undo looks. A
   * file is looked at by name only in the undo, and an empty made folder
   * too (it is identified through its descriptor): the hook acts right
   * before that first look.
   */
  const STATES: { name: string; act: (at: string, moved: string, kind: "a file" | "a folder") => void; said: boolean; holdsAReplacement: boolean }[] = [
    { name: "the same entry", act: () => {}, said: false, holdsAReplacement: false },
    { name: "another entry, the original removed", act: (at, _moved, kind) => anotherEntry(at, kind), said: false, holdsAReplacement: true },
    { name: "nothing, the original removed", act: (at) => rmSync(at, { recursive: true, force: true }), said: false, holdsAReplacement: false },
    { name: "nothing: the original was MOVED to another name", act: (at, moved) => renameSync(at, moved), said: true, holdsAReplacement: false },
    { name: "another entry: the original was MOVED to another name", act: (at, moved, kind) => { renameSync(at, moved); anotherEntry(at, kind); }, said: true, holdsAReplacement: true },
  ];

  for (const driver of DRIVERS) {
    for (const state of STATES) {
      for (const kind of ["a file", "a folder"] as const) {
        test(`${driver.name}: ${kind} the copy made, and at its recorded name ${state.name}: ${state.holdsAReplacement ? "the other entry stays and the folder that holds it is said" : "nothing is said"}${state.said ? " — SAID, NOT CLOSED: the copy does not look for its entry under another name" : ""}`, async () => {
          const root = sandbox();
          try {
            const source = kind === "a file" ? abc(root) : folderAndFile(root);
            // (The copy fails on the making of its last file: that is the destination's name.)
            const last = kind === "a file" ? join(root, "the-copy", "c.txt") : join(root, "the-copy", "z-last.txt");
            const made = kind === "a file" ? join(root, "the-copy", "a.txt") : join(root, "the-copy", "inner");
            const moved = join(root, "moved-away");
            const target = join(root, "the-copy");
            let fired = 0;
            const hooks: CopyHooks = { before: (call) => {
              // The copy fails on its last file; the undo starts.
              if (call.op === "open" && call.path === last) throw failure("EIO");
              if (call.op === "lstat" && call.path === made) { fired += 1; if (fired === 1) state.act(made, moved, kind); }
            } };
            const outcome = await driver.run({ ...plan(source, target), hooks });
            expect(fired, "the hook acted at the undo's look").toBeGreaterThan(0);
            expect(outcome).toEqual(state.holdsAReplacement ? { ok: false, residue: [target] } : { ok: false, residue: [] });
            if (state.holdsAReplacement) {
              // The entry at the name is somebody's: as it was put, and not called the copy's.
              expect(asPut(made, kind)).toEqual(kind === "a file" ? "user" : []);
              expect(residueOf(outcome)).not.toContain(made);
            } else {
              expect(existsSync(made)).toBe(false);
            }
            // The entry the copy made, moved by somebody else: it is where it was put. The copy does not know.
            expect(existsSync(moved)).toBe(state.said);
          } finally {
            drop(root);
          }
        });
      }
    }

    test(`${driver.name}: SAID, NOT CLOSED — the file the copy is writing is moved by somebody else, and the write fails: the file is where it was put, and nothing is said`, async () => {
      const root = sandbox();
      try {
        const source = abc(root);
        const target = join(root, "the-copy");
        const made = join(target, "a.txt");
        const moved = join(root, "moved-away");
        let fired = 0;
        const hooks: CopyHooks = { before: (call) => {
          if (call.op === "write") { renameSync(made, moved); fired += 1; throw failure("EIO"); }
        } };
        const outcome = await driver.run({ ...plan(source, target), hooks });
        expect(fired).toBe(1);
        // An empty list says that nothing stays AT THE RECORDED NAMES — not that the copy's file is gone.
        expect(outcome).toEqual({ ok: false, residue: [] });
        expect(existsSync(made)).toBe(false);
        expect(existsSync(moved)).toBe(true);
      } finally {
        drop(root);
      }
    });
  }
});

// ── 9. an entry of the source the copy cannot make ──────────────────────────

describe("#369 — an entry of the source that is neither a file, a folder nor a link: the copy fails and names it", () => {
  const canMkfifo = (() => { try { execSync("command -v mkfifo", { stdio: "ignore" }); return true; } catch { return false; } })();
  /**
   * Can a socket be listened on under the temp folder of this run? (A
   * sandbox can forbid it.) Asked of a child process, which answers by
   * its exit status once it has seen the `listening` event or the
   * `error` event: a probe that returns before either is no answer.
   */
  const canListen = (() => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-369-listen-"));
    try {
      const answer = spawnSync(process.execPath, ["-e", `
        const net = require("node:net");
        const server = net.createServer(() => undefined);
        server.on("error", () => process.exit(1));
        server.listen(process.argv.at(-1), () => server.close(() => process.exit(0)));
        setTimeout(() => process.exit(3), 5000).unref();
      `, join(dir, "s")]);
      return answer.status === 0;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  /** A folder as the source, holding a file and the special entry. */
  const sourceWith = (root: string, make: (at: string) => void): { source: string; special: string } => {
    const source = join(root, "tree");
    mkdirSync(source);
    writeFileSync(join(source, "a.txt"), "a");
    const special = join(source, "the-special");
    make(special);
    return { source, special };
  };
  const SPECIAL: { name: string; need: boolean; make: (at: string) => void; after?: () => void }[] = [
    { name: "a pipe", need: canMkfifo, make: (at) => execSync(`mkfifo ${JSON.stringify(at)}`) },
    { name: "a socket", need: canListen, make: (at) => { const server = createServer(() => undefined); server.on("error", () => undefined); server.listen(at); closeListens.push(() => server.close()); } },
  ];
  const closeListens: (() => void)[] = [];
  afterAll(() => { for (const close of closeListens) close(); });

  /** What a failure for a special entry says: the source path, and what the entry is. */
  const saysItIsSpecial = (text: string, path: string): boolean => text.includes(path) && text.includes("neither a file, a folder nor a link");

  for (const driver of DRIVERS) {
    for (const special of SPECIAL) {
      test.skipIf(!special.need)(`${driver.name}: ${special.name} inside the source: the copy fails and names it, nothing of the copy stays, and it is not opened${special.need ? "" : special.name === "a socket" ? " — SKIPPED: a socket cannot be listened on here" : " — SKIPPED: this machine has no mkfifo"}`, async () => {
        const root = sandbox();
        try {
          const { source, special: at } = sourceWith(root, special.make);
          const target = join(root, "the-copy");
          const log: CopyOp[] = [];
          const outcome = await driver.run({ ...plan(source, target), hooks: { before: (call) => { log.push(call); } } });
          expect(outcome.ok).toBe(false);
          expect(residueOf(outcome)).toEqual([]);
          expect(saysItIsSpecial(reasonOf(outcome), at), reasonOf(outcome)).toBe(true);
          expect(existsSync(target)).toBe(false);
          expect(log.some((call) => call.op === "openSource" && call.path === at), "the special entry is not opened").toBe(false);
        } finally {
          drop(root);
        }
      });
    }

    test(`${driver.name}: an entry the platform knows and this copy does not (its look says: not a file, not a folder, not a link): the copy fails and names it — the classification is given to the look by the test`, async () => {
      const root = sandbox();
      try {
        const { source, special: at } = sourceWith(root, (path) => writeFileSync(path, "a file, as far as the disk is concerned"));
        const target = join(root, "the-copy");
        const hooks: CopyHooks = {
          answer(call, perform) {
            const answer = perform();
            if (call.op === "lstat" && call.path === at) return { ...(answer as object), folder: false, link: false, file: false };
            return answer;
          },
        };
        const outcome = await driver.run({ ...plan(source, target), hooks });
        expect(outcome.ok).toBe(false);
        expect(saysItIsSpecial(reasonOf(outcome), at), reasonOf(outcome)).toBe(true);
        expect(existsSync(target)).toBe(false);
      } finally {
        drop(root);
      }
    });

    test.skipIf(!canMkfifo)(`${driver.name}: a pipe AS THE SOURCE: the copy fails and names it, and it is not opened${canMkfifo ? "" : " — SKIPPED: this machine has no mkfifo"}`, async () => {
      const root = sandbox();
      try {
        const at = join(root, "the-pipe");
        execSync(`mkfifo ${JSON.stringify(at)}`);
        const target = join(root, "the-copy");
        const log: CopyOp[] = [];
        // (`plan` reads the source's real name; what the copy is told is only that name.)
        const outcome = await driver.run({ ...plan(join(root, "file.txt"), target), source: realpathSync(at), hooks: { before: (call) => { log.push(call); } } });
        expect(outcome.ok).toBe(false);
        expect(saysItIsSpecial(reasonOf(outcome), realpathSync(at)), reasonOf(outcome)).toBe(true);
        expect(log.some((call) => call.op === "openSource"), "the pipe is not opened").toBe(false);
        expect(existsSync(target)).toBe(false);
        expect(lstatSync(at).isFIFO()).toBe(true);
      } finally {
        drop(root);
      }
    });
  }

  test("through the primitive, both ways, and the command: a device as the source, and a pipe inside the source", async () => {
    const root = sandbox();
    try {
      // A device as the source: there is one on every macOS and Linux, and it is only looked at.
      const before = snapshot(root);
      for (const way of ["sync", "async"] as const) {
        const answer = await callPrimitive("/dev/null", join(root, `the-copy-${way}`), way);
        expect(answer.value).toBeUndefined();
        expect(saysItIsSpecial(answer.error ?? "", "/dev/null"), answer.error).toBe(true);
      }
      expect(changes(before, snapshot(root))).toEqual(NOTHING);
      const command = await callTheCommand("/dev/null", join(root, "the-copy-command"));
      expect(command).toContain("copy-file: failed to copy");
      expect(command).toContain("/dev/null");
      // A pipe inside the source.
      if (canMkfifo) {
        const { source, special } = sourceWith(root, (at) => execSync(`mkfifo ${JSON.stringify(at)}`));
        for (const way of ["sync", "async"] as const) {
          const answer = await callPrimitive(source, join(root, `tree-copy-${way}`), way);
          expect(saysItIsSpecial(answer.error ?? "", special), answer.error).toBe(true);
          expect(existsSync(join(root, `tree-copy-${way}`))).toBe(false);
        }
        const inside = await callTheCommand(source, join(root, "tree-copy-command"));
        expect(inside).toContain("copy-file: failed to copy");
        expect(inside).toContain("the-special");
        expect(existsSync(join(root, "tree-copy-command"))).toBe(false);
      }
    } finally {
      drop(root);
    }
  });
});

// ── 10. what the primitive and the command say for every way a copy can end ──

describe("#369 — what the primitive and the command say for EVERY way a copy can end (a refusal and a residue are both said)", () => {
  const canMkfifo = (() => { try { execSync("command -v mkfifo", { stdio: "ignore" }); return true; } catch { return false; } })();
  /** The three ways a copy is asked for: the primitive's two, and the command. */
  const WAYS = ["sync", "async", "command"] as const;

  /**
   * Run the same copy three times under the same intervention: the
   * primitive's synchronous way, its asynchronous way, and the command —
   * each to a destination of its own, `asked-<way>`. What each answered.
   */
  async function askAll(source: string, hooks: CopyHooks): Promise<Record<typeof WAYS[number], string>> {
    copyHooks.before = hooks.before;
    copyHooks.answer = hooks.answer;
    try {
      const answers = {} as Record<typeof WAYS[number], string>;
      for (const way of WAYS) {
        if (way === "command") answers[way] = await callTheCommand(source, join(dirname(source), "asked-command"));
        else {
          const answer = await callPrimitive(source, join(dirname(source), `asked-${way}`), way);
          answers[way] = answer.error ?? `value ${String(answer.value)}`;
        }
      }
      return answers;
    } finally {
      copyHooks.before = undefined;
      copyHooks.answer = undefined;
    }
  }

  /** A source folder holding `a.txt` and `z-last.txt` and, with `withPipe`, a pipe whose name sorts after both. */
  function sourceWithPipe(root: string, withPipe: boolean): { source: string; pipe: string } {
    const source = join(root, "tree");
    mkdirSync(source);
    writeFileSync(join(source, "a.txt"), "aaa");
    writeFileSync(join(source, "z-last.txt"), "zzz");
    const pipe = join(source, "z-pipe");
    if (withPipe) execSync(`mkfifo ${JSON.stringify(pipe)}`);
    return { source, pipe };
  }
  const WHY = "neither a file, a folder nor a link";
  const place = (source: string, way: string, inside = ""): string => join(dirname(source), `asked-${way}`, inside);

  test("nothing stayed and no refusal: the primitive answers false both ways, and the command says only its own words", async () => {
    const root = sandbox();
    try {
      const { source } = sourceWithPipe(root, false);
      let fired = 0;
      const answers = await askAll(source, { before: (call) => { if (call.op === "write") { fired += 1; throw failure("EIO"); } } });
      expect(fired, "the hook acted in each of the three runs").toBe(3);
      expect(answers.sync).toBe("value false");
      expect(answers.async).toBe("value false");
      expect(answers.command).toContain("copy-file: failed to copy");
      expect(answers.command).not.toContain("left behind");
    } finally {
      drop(root);
    }
  });

  test("something stayed and no refusal: the error names every recorded name that stayed, both ways, and the command shows them", async () => {
    const root = sandbox();
    try {
      const { source } = sourceWithPipe(root, false);
      let fired = 0;
      // The copy makes `a`, fails on the making of `z-last`, and cannot remove `a` in the undo.
      const answers = await askAll(source, { before: (call) => {
        if (call.op === "open" && call.path.endsWith("z-last.txt")) throw failure("EIO");
        if (call.op === "unlink" && call.path.endsWith("a.txt")) { fired += 1; throw failure("EACCES"); }
      } });
      expect(fired, "the hook acted in each of the three runs").toBe(3);
      for (const way of WAYS) {
        // The whole list of what stayed, each name on its own: the file, and the folder that holds it.
        expect(namesSaidAsLeftBehind(answers[way]), `${way}: every recorded name that stayed, and no other`).toEqual([place(source, way, "a.txt"), place(source, way)].sort());
        expect(answers[way], `${way}: no refusal happened`).not.toContain(WHY);
        expect(readFileSync(place(source, way, "a.txt"), "utf8")).toBe("aaa");
      }
    } finally {
      drop(root);
    }
  });

  test.skipIf(!canMkfifo)(`a refusal and nothing stayed: the error names the entry and says why, both ways, and the command shows it${canMkfifo ? "" : " — SKIPPED: this machine has no mkfifo"}`, async () => {
    const root = sandbox();
    try {
      const { source, pipe } = sourceWithPipe(root, true);
      const answers = await askAll(source, {});
      for (const way of WAYS) {
        expect(answers[way], `${way}: the entry`).toContain(pipe);
        expect(answers[way], `${way}: why`).toContain(WHY);
        expect(answers[way], `${way}: nothing stayed`).not.toContain("left behind");
        expect(existsSync(place(source, way))).toBe(false);
      }
    } finally {
      drop(root);
    }
  });

  test("a copy that ends WELL: the primitive answers true both ways, the command says it copied, and nothing is said about residue or refusal", async () => {
    const root = sandbox();
    try {
      const { source } = sourceWithPipe(root, false);
      const answers = await askAll(source, {});
      expect(answers.sync).toBe("value true");
      expect(answers.async).toBe("value true");
      expect(answers.command).toContain("Copied");
      for (const way of WAYS) {
        expect(answers[way], `${way}: nothing of residue`).not.toContain("left behind");
        expect(answers[way], `${way}: nothing of a refusal`).not.toContain(WHY);
        expect(readFileSync(place(source, way, "a.txt"), "utf8")).toBe("aaa");
        expect(readFileSync(place(source, way, "z-last.txt"), "utf8")).toBe("zzz");
      }
    } finally {
      drop(root);
    }
  });

  test.skipIf(!canMkfifo)(`a refusal AND something stayed: the error names the entry, says why, and names every recorded name that stayed — both ways, and the command shows all of it${canMkfifo ? "" : " — SKIPPED: this machine has no mkfifo"}`, async () => {
    const root = sandbox();
    try {
      const { source, pipe } = sourceWithPipe(root, true);
      let fired = 0;
      // The copy makes `a` and `z-last`, is refused on the pipe, and cannot remove `a` in the undo.
      const answers = await askAll(source, { before: (call) => {
        if (call.op === "unlink" && call.path.endsWith("a.txt")) { fired += 1; throw failure("EACCES"); }
      } });
      expect(fired, "the hook acted in each of the three runs").toBe(3);
      for (const way of WAYS) {
        const text = answers[way];
        expect(text, `${way}: the entry`).toContain(pipe);
        expect(text, `${way}: why`).toContain(WHY);
        // Every recorded name that stayed: the file, and the folder that holds it.
        // The whole list of what stayed, each name on its own: the file, and the folder that holds it.
        expect(namesSaidAsLeftBehind(text), `${way}: every recorded name that stayed, and no other`).toEqual([place(source, way, "a.txt"), place(source, way)].sort());
        expect(readFileSync(place(source, way, "a.txt"), "utf8")).toBe("aaa");
      }
      expect(answers.command).toContain("copy-file: failed to copy");
    } finally {
      drop(root);
    }
  });
});

