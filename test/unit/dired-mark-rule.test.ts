/**
 * @file dired-mark-rule.test.ts
 * @description HELP2 ORDER, item H — the dired mark rule (#370).
 *
 *   THE USER'S DECISION (2026-11-28): a mark is dropped when its entry is
 *   replaced under the same name (the rule the code already had). A mark
 *   belongs to the ENTRY it was put on — identified by its kind, device
 *   and inode (`file-entry-id`) — never to its name or its line. So:
 *     - another entry under the same name (another file, another folder,
 *       a file where a folder was) never inherits the mark: after g its D
 *       is gone, and x refuses it if the listing was not refreshed;
 *     - the SAME entry with new content keeps its mark (it was not
 *       replaced: same inode);
 *     - the user marks the replacement again if the deletion is wanted.
 *   The issue asked for the tests of the rule, the rule in the mode's
 *   documentation and in the manual.
 *
 *   Every key is driven THROUGH THE KEY HANDLER (d marks, g refreshes, x
 *   executes, y asks, q leaves), as test/unit/dired-p1.test.ts does. The
 *   tests of the rule are guards of what the code does today; the two
 *   documentation tests were red before the documentation was written. The
 *   guard that existed (dired-p1.test.ts, "a replaced entry loses its mark")
 *   is untouched.
 */
import { describe, test, expect, beforeAll, beforeEach, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};
const ROOT = join(import.meta.dir, "..", "..");

let root = "";
let vault = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tmax-dired-mark-rule-")));
});
beforeEach(() => {
  vault = join(root, "vault");
  rmSync(vault, { recursive: true, force: true });
  mkdirSync(vault);
  for (const name of ["alpha.txt", "beta.txt"]) writeFileSync(join(vault, name), `${name}\n`);
  mkdirSync(join(vault, "a-folder"));
  writeFileSync(join(vault, "a-folder", "inside.txt"), "inside\n");
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** The lines of the listing, as the buffer holds them. */
const lines = (ed: Editor): string[] => str(ed, "(buffer-text)").split("\n");

/** Whether NAME is listed, and with what mark: "D", " " (no mark), or undefined (not listed). */
function markOf(ed: Editor, name: string): "D" | " " | undefined {
  const row = lines(ed).find(line => line.replace(/^([D ]) /, "  ").trimEnd() === `  ${name}` || line.replace(/^([D ]) /, "  ").trimEnd() === `  ${name}/`);
  return row === undefined ? undefined : (row.startsWith("D ") ? "D" : " ");
}

/** The entry's identity, as the mark records hold it (kind:device:inode). */
const idOf = (ed: Editor, path: string): string => str(ed, `(file-entry-id "${path}")`);

/** Remove PATH and make it again: another entry under the same name. */
function replaceWith(ed: Editor, path: string, make: () => void, what: string): void {
  const before = idOf(ed, path);
  expect(before, what).not.toBe("nil");
  rmSync(path, { recursive: true, force: true });
  make();
  // The precondition of every test of the rule: this IS another entry.
  expect(idOf(ed, path), what).not.toBe(before);
}

/** Open the listing of the vault. */
async function openListing(ed: Editor): Promise<void> {
  executeTlisp(ed, `(dired "${vault}")`);
  expect(str(ed, "(buffer-current)")).toBe("*Dired*");
  expect(markOf(ed, "alpha.txt")).toBe(" ");
}

/** Put the cursor on NAME's line and press KEY there. */
async function pressOn(ed: Editor, name: string, key: string): Promise<void> {
  const at = lines(ed).findIndex(line => line.replace(/^([D ]) /, "  ").trimEnd() === `  ${name}` || line.replace(/^([D ]) /, "  ").trimEnd() === `  ${name}/`);
  expect(at, name).toBeGreaterThan(0);
  executeTlisp(ed, `(cursor-move ${at} 0)`);
  await ed.handleKey(key);
}

describe("#370: the mark rule — a replaced entry loses its mark (the user's decision)", () => {
  test("guard: a replaced FILE: after g its D is gone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    expect(markOf(ed, "alpha.txt")).toBe("D");
    replaceWith(ed, join(vault, "alpha.txt"), () => writeFileSync(join(vault, "alpha.txt"), "another file under the same name\n"), "alpha.txt");
    await ed.handleKey("g");
    expect(existsSync(join(vault, "alpha.txt"))).toBe(true);
    expect(readFileSync(join(vault, "alpha.txt"), "utf8")).toBe("another file under the same name\n");
    expect(markOf(ed, "alpha.txt")).toBe(" ");
  });

  test("guard: a replaced FOLDER: after g its D is gone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "a-folder", "d");
    expect(markOf(ed, "a-folder")).toBe("D");
    replaceWith(ed, join(vault, "a-folder"), () => {
      mkdirSync(join(vault, "a-folder")); // another folder under the same name
      writeFileSync(join(vault, "a-folder", "new.txt"), "new\n");
    }, "a-folder");
    await ed.handleKey("g");
    expect(existsSync(join(vault, "a-folder", "new.txt"))).toBe(true);
    expect(markOf(ed, "a-folder")).toBe(" ");
  });

  test("guard: a folder replaced by a FILE under the same name: after g its D is gone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "a-folder", "d");
    expect(markOf(ed, "a-folder")).toBe("D");
    replaceWith(ed, join(vault, "a-folder"), () => writeFileSync(join(vault, "a-folder"), "now a file\n"), "a-folder");
    await ed.handleKey("g");
    expect(existsSync(join(vault, "a-folder"))).toBe(true);
    expect(markOf(ed, "a-folder")).toBe(" ");
  });

  test("guard: a file replaced by a FOLDER under the same name: after g its D is gone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "beta.txt", "d");
    expect(markOf(ed, "beta.txt")).toBe("D");
    replaceWith(ed, join(vault, "beta.txt"), () => mkdirSync(join(vault, "beta.txt")), "beta.txt");
    await ed.handleKey("g");
    expect(markOf(ed, "beta.txt")).toBe(" ");
  });

  test("guard: the mark display is what g changes — before g the listing still shows the old line with its D", { timeout: 30_000 }, async () => {
    // The listing is a snapshot: the D stays on screen until the user refreshes.
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    replaceWith(ed, join(vault, "alpha.txt"), () => writeFileSync(join(vault, "alpha.txt"), "replaced\n"), "alpha.txt");
    expect(markOf(ed, "alpha.txt")).toBe("D");
    await ed.handleKey("g");
    expect(markOf(ed, "alpha.txt")).toBe(" ");
  });

  test("guard: an entry that was NOT replaced keeps its mark across g", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    await pressOn(ed, "a-folder", "d");
    replaceWith(ed, join(vault, "beta.txt"), () => writeFileSync(join(vault, "beta.txt"), "replaced\n"), "beta.txt"); // an entry without a mark
    await ed.handleKey("g");
    await ed.handleKey("g");
    expect(markOf(ed, "beta.txt")).toBe(" ");
    expect(markOf(ed, "alpha.txt")).toBe("D");
    expect(markOf(ed, "a-folder")).toBe("D");
  });

  test("guard: u takes the mark off, and a marked entry is deleted only after yes", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    await pressOn(ed, "alpha.txt", "u");
    expect(markOf(ed, "alpha.txt")).toBe(" ");
    await pressOn(ed, "alpha.txt", "d");
    await pressOn(ed, "a-folder", "d");
    await ed.handleKey("x");
    expect(str(ed, "(buffer-current)")).toBe("*Dired-Delete-Plan*");
    await ed.handleKey("y");
    expect(ed.getState().mode).toBe("mx");
    expect(ed.getState().minibufferView?.input).toBe("");
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(existsSync(join(vault, "alpha.txt"))).toBe(false);
    expect(existsSync(join(vault, "a-folder"))).toBe(false);
    expect(existsSync(join(vault, "beta.txt"))).toBe(true);
  });
});

describe("#370: the mark rule — what a replacement is", () => {
  test("guard: the SAME file with new content (rewritten in place: one inode) keeps its mark across g", { timeout: 30_000 }, async () => {
    // Not a replacement: the entry the user marked is still there.
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    const path = join(vault, "alpha.txt");
    const before = idOf(ed, path);
    writeFileSync(path, "new content in the same file\n");
    expect(idOf(ed, path)).toBe(before);
    await ed.handleKey("g");
    expect(markOf(ed, "alpha.txt")).toBe("D");
  });

  test("guard: a marked entry that was REMOVED is gone from the listing after g, and its mark with it", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    await pressOn(ed, "beta.txt", "d");
    rmSync(join(vault, "alpha.txt"));
    await ed.handleKey("g");
    expect(markOf(ed, "alpha.txt")).toBeUndefined();
    expect(markOf(ed, "beta.txt")).toBe("D");
  });

  test("guard: a symlink put where a marked file was is another entry: after g its D is gone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "beta.txt", "d");
    rmSync(join(vault, "beta.txt"));
    symlinkSync("alpha.txt", join(vault, "beta.txt"));
    expect(idOf(ed, join(vault, "beta.txt"))).toMatch(/^symlink:/);
    await ed.handleKey("g");
    expect(markOf(ed, "beta.txt")).toBe(" ");
  });
});

describe("#370: the mark rule — the user marks the replacement again", () => {
  test("guard: after g the replacement has no mark; d marks it; x y yes deletes it", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    replaceWith(ed, join(vault, "alpha.txt"), () => writeFileSync(join(vault, "alpha.txt"), "the replacement\n"), "alpha.txt");
    await ed.handleKey("g");
    expect(markOf(ed, "alpha.txt")).toBe(" ");
    await pressOn(ed, "alpha.txt", "d");
    expect(markOf(ed, "alpha.txt")).toBe("D");
    await ed.handleKey("x");
    await ed.handleKey("y");
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(existsSync(join(vault, "alpha.txt"))).toBe(false);
  });

  test("guard: without g, x refuses the replaced entry — the replacement survives", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    await openListing(ed);
    await pressOn(ed, "alpha.txt", "d");
    replaceWith(ed, join(vault, "alpha.txt"), () => writeFileSync(join(vault, "alpha.txt"), "the replacement\n"), "alpha.txt");
    await ed.handleKey("x");
    expect(str(ed, "(buffer-current)")).toBe("*Dired-Delete-Plan*");
    await ed.handleKey("y");
    executeTlisp(ed, '(minibuffer-set-input "yes")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(existsSync(join(vault, "alpha.txt"))).toBe(true);
    expect(readFileSync(join(vault, "alpha.txt"), "utf8")).toBe("the replacement\n");
  });
});

describe("#370: the rule is written down (the mode's documentation and the manual)", () => {
  test("red first: the mode's documentation states the rule", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const doc = str(ed, '(major-mode-description "dired")');
    expect(doc).toMatch(/replaced/i);
    expect(doc).toMatch(/mark/i);
    expect(doc).toMatch(/dropped|disappears/i);
  });

  test("red first: the manual has a Dired section that states the rule, in the source and in the compiled info", { timeout: 30_000 }, async () => {
    const texinfo = readFileSync(join(ROOT, "docs/tmax/tmax.texinfo"), "utf8");
    const info = readFileSync(join(ROOT, "docs/tmax/tmax.info"), "utf8");
    for (const [name, text] of [["texinfo", texinfo], ["info", info]] as const) {
      expect(text, name).toMatch(name === "texinfo" ? /^@node Dired$/m : /^File: .*Node: Dired/m);
      // The rule in one sentence; makeinfo re-wraps a paragraph's lines,
      // so the words are compared with the line breaks folded.
      const words = text.replace(/\s+/g, " ");
      expect(words, name).toMatch(/when the entry is replaced under the same name, the mark is dropped/);
    }
  });

  test("red first: the info reader opens the Dired section (i, then its name)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(find-file-open "/dev/null")');
    executeTlisp(ed, "(info)");
    await ed.handleKey("i");
    expect(ed.getState().mode).toBe("mx");
    // The prompt lists the manual's nodes (its first rows); with the name
    // typed, the node is among the candidates.
    executeTlisp(ed, '(minibuffer-set-input "Dired")');
    const rows = (ed.getState().minibufferView?.rows ?? []).map(row => row.segments.map(s => s.text).join(""));
    expect(rows.some(row => row.trim() === "Dired")).toBe(true);
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(str(ed, "(buffer-line 0)")).toContain("Node: Dired");
    expect(str(ed, "(buffer-text)").replace(/\s+/g, " ")).toContain("when the entry is replaced under the same name, the mark is dropped");
  });
});
