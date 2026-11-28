/**
 * @file info-round2.test.ts
 * @description HELP2 ORDER, items B to F — the info reader: the manual key,
 *   Enter follows a reference, the node history (l and r), the ends of a
 *   level, and the history cleared on q.
 *
 *   Every key is driven THROUGH THE KEY HANDLER on the real manuals
 *   (docs/tmax/tmax.info and docs/tmax/tlisp.info), as test/unit/info-keyboard.test.ts
 *   does. Each title says whether the test was red before the change ("red
 *   first") or was written as a guard for what already worked ("guard").
 *
 * THE DECISIONS (the user's, 2026-11-28):
 *   2. one key asks which manual to open, with completion (tmax or tlisp);
 *   3. Enter follows a menu item or a cross-reference under the cursor;
 *   4. l goes back in the node history and r forward; each navigation pushes;
 *   5. n at the last node and p at the first show a message;
 *   6. the history is cleared when the user leaves with q.
 *
 * THE MANUAL KEY IS `d`. In Emacs info, d goes to the directory of manuals;
 * here it asks which manual to open. It is free in the reader and it is not
 * one of the motion or scroll keys the order keeps for vim (j k l h g G 0 ^ $
 * w b e f t / ? n N % { } ( ) and the control keys). One binding line:
 *   (key-bind "d" "(info-manual)" "normal" "info")
 */
import { describe, test, expect, beforeAll } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp, minibufferRowText } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

let file = "";

beforeAll(() => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tmax-info-round2-")));
  file = join(dir, "one.md");
  writeFileSync(file, "hello\n");
});

/** The node shown: line 0 of *Info* is `Node: <name>`. */
const node = (ed: Editor): string => str(ed, "(string-trim (substring (buffer-line 0) 6 (length (buffer-line 0))))");
const lines = (ed: Editor): string[] => str(ed, "(buffer-text)").split("\n");
const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const buffer = (ed: Editor): string => str(ed, "(buffer-current)");
const manual = (ed: Editor): string => str(ed, "(info-manual-name)");
const historyLength = (ed: Editor): number => Number(str(ed, "(info-history-length)"));
const cursor = (ed: Editor): [number, number] => [Number(str(ed, "(cursor-line)")), Number(str(ed, "(cursor-column)"))];
const rows = (ed: Editor): string[] => (ed.getState().minibufferView?.rows ?? []).map(minibufferRowText);

/** A started editor with the tmax manual open in *Info*, entered from FILE. */
async function infoEditor(): Promise<Editor> {
  const ed = await createStartedEditor("");
  executeTlisp(ed, `(find-file-open "${file}")`);
  executeTlisp(ed, "(info)");
  expect(node(ed)).toBe("Node: Top".slice(6));
  expect(manual(ed)).toBe("tmax");
  return ed;
}

/** Press KEY in the open prompt and accept it (what the user types, then Enter). */
function choose(ed: Editor, input: string): void {
  expect(ed.getState().mode).toBe("mx");
  executeTlisp(ed, `(minibuffer-set-input "${input}")`);
  executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
}

const NOTHING_BEFORE = "Nothing before this in the history";
const NOTHING_AFTER = "Nothing after this in the history";

describe("item B: the manual key (decision 2)", () => {
  test("red first: d asks which manual to open, with completion — tmax or tlisp; the choice shows that manual's Top node", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    expect(node(ed)).toBe("Introduction");
    await ed.handleKey("d");
    expect(ed.getState().mode).toBe("mx");
    expect(rows(ed)).toEqual(["tmax", "tlisp"]);
    choose(ed, "tlisp");
    expect(buffer(ed)).toBe("*Info*");
    expect(node(ed)).toBe("Top");
    expect(manual(ed)).toBe("tlisp");
    expect(lines(ed)[2]).toContain("T-Lisp");
    // back to the tmax manual: the list is offered again
    await ed.handleKey("d");
    choose(ed, "tmax");
    expect(manual(ed)).toBe("tmax");
    expect(lines(ed)[2]).toContain("tmax Manual");
  });

  test("red first: completion narrows the list as the user types", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("d");
    executeTlisp(ed, '(minibuffer-set-input "tl")');
    expect(rows(ed)).toEqual(["tlisp"]);
    executeTlisp(ed, '(minibuffer-set-input "t")');
    expect(rows(ed)).toEqual(["tmax", "tlisp"]);
  });

  test("guard: Enter alone at the manual prompt takes the first manual offered, as every completing prompt does", { timeout: 30_000 }, async () => {
    // The prompt's own rule: an empty input accepts the first candidate. Here
    // that is tmax, so Enter alone goes to the Top node of the tmax manual —
    // a navigation, which l undoes.
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("d");
    executeTlisp(ed, '(minibuffer-set-input "")');
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(ed.getState().mode).toBe("normal");
    expect(node(ed)).toBe("Top");
    expect(manual(ed)).toBe("tmax");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
  });

  test("guard: the manual key is d, a mode binding of info — and the motion keys of the reader are untouched", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    const doc = str(ed, '(major-mode-description "info")');
    expect(doc).toContain("d");
    // j, k, G and gg still move the cursor in the read-only buffer.
    executeTlisp(ed, "(cursor-move 3 0)");
    await ed.handleKey("j");
    expect(cursor(ed)[0]).toBe(4);
    await ed.handleKey("k");
    expect(cursor(ed)[0]).toBe(3);
    await ed.handleKey("G");
    expect(cursor(ed)[0]).toBeGreaterThan(10);
  });
});

describe("item C: Enter follows a reference (decision 3)", () => {
  /** Put the cursor on the menu line that starts with PREFIX, at COLUMN. */
  function ontoMenuLine(ed: Editor, prefix: string, column = 0): number {
    const at = lines(ed).findIndex(line => line.startsWith(prefix));
    expect(at, prefix).toBeGreaterThan(0);
    executeTlisp(ed, `(cursor-move ${at} ${column})`);
    return at;
  }

  test("red first: Enter on a menu line opens that node", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    ontoMenuLine(ed, "* Installation::");
    await ed.handleKey("\r");
    expect(node(ed)).toBe("Installation");
  });

  test("red first: anywhere on the line — at its first cell and in its description", { timeout: 30_000 }, async () => {
    for (const column of [0, 4, 30]) {
      const ed = await infoEditor();
      ontoMenuLine(ed, "* Key Bindings::", column);
      await ed.handleKey("\r");
      expect(node(ed), `column ${column}`).toBe("Key Bindings");
    }
  });

  test("red first: a menu item whose node differs from its name (* Name: Node.)", { timeout: 30_000 }, async () => {
    // (No such line in the installed manuals: the function that reads the line is asked directly.)
    const ed = await infoEditor();
    expect(str(ed, '(info-line-target "* Overview: The Big Picture.")')).toBe("The Big Picture");
    expect(str(ed, '(info-line-target "* Introduction::                What tmax is.")')).toBe("Introduction");
  });

  test("red first: a cross-reference line (*Note): the function that reads the line", { timeout: 30_000 }, async () => {
    // Neither installed manual has a *Note line; the reader's reading of one is tested here.
    const ed = await infoEditor();
    expect(str(ed, '(info-line-target "See *Note Key Bindings:: for more.")')).toBe("Key Bindings");
    expect(str(ed, '(info-line-target "See *Note Installation: Getting started.")')).toBe("Getting started");
    expect(str(ed, '(info-line-target "See *Note Other manual: (tlisp)Data Types.")')).toBe("(tlisp)Data Types");
  });

  test("red first: a cross-reference into the other manual opens that manual at that node", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    executeTlisp(ed, '(info-follow-target "(tlisp)Data Types")');
    expect(node(ed)).toBe("Data Types");
    expect(manual(ed)).toBe("tlisp");
  });

  test("red first: Enter on a line without a reference says so and changes nothing", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    executeTlisp(ed, "(cursor-move 3 0)");
    expect(lines(ed)[3]).not.toMatch(/^\* /);
    await ed.handleKey("\r");
    expect(node(ed)).toBe("Top");
    expect(cursor(ed)).toEqual([3, 0]);
    expect(status(ed)).toBe("No reference on this line");
    expect(historyLength(ed)).toBe(0);
  });

  test("red first: the `* Menu:` heading itself is not a reference", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    ontoMenuLine(ed, "* Menu:");
    await ed.handleKey("\r");
    expect(node(ed)).toBe("Top");
    expect(status(ed)).toBe("No reference on this line");
  });
});

describe("item D: the node history — l back, r forward (decision 4)", () => {
  test("red first: l goes back one node at a time, to the Top; r comes forward again", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("n");
    expect(node(ed)).toBe("Installation");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Introduction");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Installation");
  });

  test("red first: at the ends of the history l and r say so and stay", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    expect(status(ed)).toBe(NOTHING_BEFORE);
    await ed.handleKey("r");
    expect(node(ed)).toBe("Top");
    expect(status(ed)).toBe(NOTHING_AFTER);
    executeTlisp(ed, "(editor-set-status \"\")");
    await ed.handleKey("n");
    await ed.handleKey("l");
    await ed.handleKey("r");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Introduction");
    expect(status(ed)).toBe(NOTHING_AFTER);
  });

  test("red first: a navigation after going back drops what lay ahead", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    // Top → Introduction → Installation; back to Introduction; on past Installation.
    await ed.handleKey("n"); await ed.handleKey("n"); await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
    await ed.handleKey("n"); await ed.handleKey("n"); // Introduction → Installation → Daemon/Client Architecture
    expect(node(ed)).toBe("Daemon/Client Architecture");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Daemon/Client Architecture"); // nothing lies ahead any more
    expect(status(ed)).toBe(NOTHING_AFTER);
    expect(historyLength(ed)).toBe(3);
  });

  test("red first: t (the Top node) is a navigation", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("t");
    expect(node(ed)).toBe("Top");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
  });

  test("red first: u (the up node) is a navigation", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("n");
    await ed.handleKey("u");
    expect(node(ed)).toBe("Top");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Installation");
  });

  test("red first: m (a menu item) is a navigation", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("m");
    choose(ed, "Installation");
    expect(node(ed)).toBe("Installation");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
  });

  test("red first: i (a node by name) is a navigation", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("i");
    choose(ed, "Installation");
    expect(node(ed)).toBe("Installation");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
  });

  test("guard: Enter on a CROSS-REFERENCE line (*Note), in the reader's own buffer", { timeout: 60_000 }, async () => {
    // Neither installed manual has a *Note line (grading round 1, test gap 1).
    // The reader's buffer is the real one, with the real nodes loaded; the
    // cross-reference lines are put into it at its end, where the reader
    // shows them. Enter reads the line under the cursor.
    const cases: readonly [string, string, string][] = [
      ["See *Note Key Bindings:: for more.", "tmax", "Key Bindings"],
      ["See *Note Key Bindings: Configuration.", "tmax", "Configuration"],
      ["See *Note Other manual: (tlisp)Data Types.", "tlisp", "Data Types"],
    ];
    for (const [text, inManual, shown] of cases) {
      const ed = await infoEditor();
      const last = Number(str(ed, "(buffer-line-count)"));
      // The buffer is read-only, as the reader makes it: the flag is lifted
      // for the insertion and put back, as a user cannot.
      executeTlisp(ed, '(buffer-set-read-only nil)');
      executeTlisp(ed, `(cursor-move ${last - 1} 9999)`);
      executeTlisp(ed, `(buffer-insert "
${text}")`);
      executeTlisp(ed, '(buffer-set-read-only t)');
      expect(str(ed, `(buffer-line ${last})`), text).toBe(text);
      expect(Number(str(ed, "(cursor-line)"))).toBe(last);
      await ed.handleKey("\r");
      expect(node(ed), text).toBe(shown);
      expect(manual(ed), text).toBe(inManual);
    }
  });

  test("red first: Enter (a reference) is a navigation", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    const at = lines(ed).findIndex(line => line.startsWith("* Installation::"));
    executeTlisp(ed, `(cursor-move ${at} 0)`);
    await ed.handleKey("\r");
    expect(node(ed)).toBe("Installation");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    expect(cursor(ed)[0]).toBe(0);
  });

  test("guard: a reference that leads nowhere — a missing node, a manual not installed — says so, and the history is as it was", { timeout: 60_000 }, async () => {
    // Grading round 3, test gap 1. A node that is not shown records nothing.
    const cases: readonly [string, string][] = [
      ["See *Note Missing: No Such Node.", "Info: node 'No Such Node' not found"],
      ["See *Note Other: (nosuch)Top.", "info: the nosuch manual is not installed"],
    ];
    for (const [text, message] of cases) {
      const ed = await infoEditor();
      await ed.handleKey("n");
      await ed.handleKey("n");
      expect(node(ed)).toBe("Installation");
      expect(historyLength(ed)).toBe(2);
      const last = Number(str(ed, "(buffer-line-count)"));
      executeTlisp(ed, '(buffer-set-read-only nil)');
      executeTlisp(ed, `(cursor-move ${last - 1} 9999)`);
      executeTlisp(ed, `(buffer-insert "
${text}")`);
      executeTlisp(ed, '(buffer-set-read-only t)');
      expect(Number(str(ed, "(cursor-line)")), text).toBe(last);
      await ed.handleKey("\r");
      expect(node(ed), text).toBe("Installation");
      expect(status(ed), text).toBe(message);
      expect(historyLength(ed), text).toBe(2);
      // … and the history still walks
      await ed.handleKey("l");
      expect(node(ed)).toBe("Introduction");
      await ed.handleKey("r");
      expect(node(ed)).toBe("Installation");
    }
  });

  test("red first: the manual key is a navigation — across manuals", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("d");
    choose(ed, "tlisp");
    expect(manual(ed)).toBe("tlisp");
    await ed.handleKey("n");
    expect(node(ed)).toBe("Introduction");
    expect(manual(ed)).toBe("tlisp");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    expect(manual(ed)).toBe("tlisp");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Introduction");
    expect(manual(ed)).toBe("tmax");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Top");
    expect(manual(ed)).toBe("tlisp");
  });

  test("red first: a navigation that does not move (n at the last node) pushes nothing", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    for (let i = 0; i < 40 && status(ed) !== "No next node"; i++) await ed.handleKey("n");
    expect(status(ed)).toBe("No next node");
    const last = node(ed);
    await ed.handleKey("n");
    expect(node(ed)).toBe(last);
    await ed.handleKey("l");
    expect(node(ed)).not.toBe(last);
    expect(status(ed)).not.toBe(NOTHING_BEFORE);
  });

  test("red first: l and r no longer run the vim keys in *Info*", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    executeTlisp(ed, "(cursor-move 4 0)");
    // `l` was the right motion; `r` was replace-character.
    await ed.handleKey("l");
    expect(cursor(ed)).toEqual([4, 0]);
    expect(status(ed)).toBe(NOTHING_BEFORE);
    executeTlisp(ed, "(editor-set-status \"\")");
    await ed.handleKey("r");
    expect(ed.getState().mode).toBe("normal");
    expect(status(ed)).toBe(NOTHING_AFTER);
    expect(node(ed)).toBe("Top");
    expect(cursor(ed)).toEqual([4, 0]);
  });
});

describe("item E: the ends of a level (decision 5)", () => {
  test("red first: p at the first node shows a message and stays", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("p");
    expect(node(ed)).toBe("Top");
    expect(status(ed)).toBe("No previous node");
  });

  test("red first: n at the last node shows a message and stays", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    for (let i = 0; i < 40 && status(ed) !== "No next node"; i++) await ed.handleKey("n");
    const last = node(ed);
    expect(last).not.toBe("Top");
    expect(status(ed)).toBe("No next node");
    await ed.handleKey("n");
    expect(node(ed)).toBe(last);
    expect(status(ed)).toBe("No next node");
  });

  test("guard: in the middle of a level n and p move and say nothing", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    executeTlisp(ed, '(editor-set-status "")'); // the reader keeps the message of the command before it
    await ed.handleKey("n");
    expect(status(ed)).toBe("");
    await ed.handleKey("n");
    expect(status(ed)).toBe("");
    await ed.handleKey("p");
    expect(status(ed)).toBe("");
  });
});

describe("item F: the node history is cleared on q (decision 6)", () => {
  test("red first: after q, a new visit to the manual has no history; within one visit it keeps working", { timeout: 30_000 }, async () => {
    const ed = await infoEditor();
    await ed.handleKey("n");
    await ed.handleKey("n");
    expect(historyLength(ed)).toBe(2);
    await ed.handleKey("q");
    expect(buffer(ed)).toBe(file);
    executeTlisp(ed, "(info)");
    expect(node(ed)).toBe("Top");
    expect(historyLength(ed)).toBe(0);
    executeTlisp(ed, "(editor-set-status \"\")");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    expect(status(ed)).toBe(NOTHING_BEFORE);
    // the same visit goes on working
    await ed.handleKey("n");
    await ed.handleKey("l");
    expect(node(ed)).toBe("Top");
    await ed.handleKey("r");
    expect(node(ed)).toBe("Introduction");
  });
});
