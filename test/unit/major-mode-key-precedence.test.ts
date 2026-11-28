/**
 * @file major-mode-key-precedence.test.ts
 * @description #368 — a binding of the current major mode runs BEFORE the
 *   global (vim) keymap.
 *
 *   Before the fix the normal handler read the global T-Lisp keymap first
 *   and returned on a hit, so `info`, `help`, `helpgrep` and `man` lost every
 *   key that vim also uses (`i` entered insert mode in *Info*, `n` did
 *   nothing, `q` started a macro recording, ...).
 *
 *   Rules pinned here:
 *     a. every key of the four modes runs the command of the mode, and the
 *        vim command for the same key does not run;
 *     b. a buffer in `fundamental` (or with no major mode) keeps the vim keys;
 *     c. a multi-key binding of a mode (`] h`, `[ h` in markdown) still works;
 *     d. a key that a mode binds AND that starts a global multi-key sequence
 *        (`g`) runs the binding of the mode;
 *     e. the mode-scoped keys of the markdown mode still resolve.
 *
 *   Measured before the fix (2026-11-28): the markdown mode declares 58
 *   mode-scoped keys; 47 resolved to their command, `g b` ran a GLOBAL
 *   binding of the same sequence, and 10 three-key sequences (`, m s`, ...,
 *   `, N m`) did not resolve because their two-key prefix is itself a complete
 *   binding. The three-key gap is NOT #368 and is not changed by it; the
 *   tests below pin it as it is so a later fix changes it on purpose.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const str = (ed: Editor, form: string): string => {
  const r = executeTlisp(ed, form);
  return r?.type === "string" ? String(r.value) : JSON.stringify(r?.value ?? r);
};

/** A started editor whose current buffer is in the markdown major mode. */
async function setupMarkdownEditor(content: string): Promise<Editor> {
  const ed = await createStartedEditor(content);
  executeTlisp(ed, "(require-module editor/modes/markdown)");
  executeTlisp(ed, "(require-module editor/commands/markdown)");
  executeTlisp(ed, '(major-mode-set "markdown")');
  return ed;
}

/** The T-Lisp truth value of FORM (nil, false and the empty list are false). */
function truthy(ed: Editor, form: string): boolean {
  const r = ed.getInterpreter().execute(form);
  if (r?._tag !== "Right") return false;
  const v = (r as { right: { type: string; value?: unknown } }).right;
  if (v.type === "nil" || v.type === "boolean") return v.value === true;
  if (v.type === "list") return Array.isArray(v.value) && v.value.length > 0;
  if (v.type === "number") return v.value !== 0;
  return true;
}

/**
 * Record every command the normal handler hands to the editor. With `run`
 * false the command is NOT executed: the test observes exactly what the
 * dispatch decided, whatever the command's side effects would be.
 */
function spyCommands(ed: Editor, run = false): string[] {
  const calls: string[] = [];
  const original = ed.executeCommandAsync.bind(ed);
  ed.executeCommandAsync = async (command: string) => {
    calls.push(command);
    return run ? original(command) : undefined;
  };
  return calls;
}

/** Leave no pending state between two keys of a table (prefix, prompt). */
async function settle(ed: Editor): Promise<void> {
  if (ed.getState().mode === "mx") executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
  executeTlisp(ed, "(editor-set-mode \"normal\")");
  executeTlisp(ed, "(vim-reset-pending)");
  await ed.handleKey("Escape");
}

/** The raw bytes a terminal sends for a key of a binding table. */
const RAW: Record<string, string> = { RET: "\r", TAB: "\t", "S-TAB": "\x1b[Z" };
const raw = (key: string): string => RAW[key] ?? key;

describe("#368 a: every key of info, help, helpgrep and man runs the command of the mode", () => {
  const tables: { name: string; open: string; keys: [string, string][] }[] = [
    {
      name: "info",
      open: '(info)',
      keys: [
        ["n", "(info-next)"],
        ["p", "(info-prev)"],
        ["u", "(info-up)"],
        ["t", "(info-top)"],
        ["m", "(info-menu)"],
        ["i", "(info-goto-node)"],
        ["q", "(info-bury)"],
      ],
    },
    {
      name: "help",
      open: '(apropos-run "save")',
      keys: [
        ["RET", "(help-follow)"],
        ["TAB", "(help-next-ref)"],
        ["S-TAB", "(help-prev-ref)"],
        ["l", "(help-back)"],
        ["r", "(help-forward)"],
        ["q", "(help-bury)"],
      ],
    },
    { name: "helpgrep", open: '(helpgrep-run "mode")', keys: [["RET", "(helpgrep-jump)"]] },
    {
      name: "man",
      open: '(man "ls")',
      keys: [
        ["}", "(man-next-section)"],
        ["{", "(man-prev-section)"],
        ["RET", "(man-follow)"],
        ["s", "(man-search)"],
        ["q", "(man-quit)"],
      ],
    },
  ];

  for (const table of tables) {
    for (const [key, command] of table.keys) {
      test(`${table.name}: ${key} runs ${command} and not the vim command`, { timeout: 30_000 }, async () => {
        const ed = await createStartedEditor("");
        executeTlisp(ed, table.open);
        expect(str(ed, "(major-mode-get)")).toBe(table.name);
        const calls = spyCommands(ed);
        await ed.handleKey(raw(key));
        expect(calls).toEqual([command]);
        // The key did not leave the editor in a vim state either.
        expect(ed.getState().mode).toBe("normal");
        expect(truthy(ed, "(macro-record-pending-p)")).toBe(false);
        expect(truthy(ed, "(vim-find-pending-p)")).toBe(false);
      });
    }
  }
});

describe("#368 a: the keys work in the real editor (commands executed)", () => {
  test("info: n goes to the next node, t back to Top, i opens the Index, q does not start a macro", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(info)");
    expect(str(ed, "(buffer-current)")).toBe("*Info*");
    const node = (): string => str(ed, "(buffer-line 0)");
    expect(node()).toBe("Node: Top");
    await ed.handleKey("n");
    expect(node()).toBe("Node: Introduction");
    expect(ed.getState().mode).toBe("normal");
    await ed.handleKey("p");
    expect(node()).toBe("Node: Top");
    await ed.handleKey("n");
    await ed.handleKey("u");
    expect(node()).toBe("Node: Top");
    await ed.handleKey("n");
    await ed.handleKey("t");
    expect(node()).toBe("Node: Top");
    expect(truthy(ed, "(vim-find-pending-p)")).toBe(false);
    await ed.handleKey("i");
    // The node prompt of the reader (FIX ORDER 2, item 5), not vim's
    // insert mode; Enter alone opens the Index.
    expect(ed.getState().mode).toBe("mx");
    expect(ed.getState().minibufferView?.prompt).toContain("node");
    executeTlisp(ed, '(minibuffer-dispatch-key "Enter")');
    expect(node()).toBe("Node: Index");
    expect(ed.getState().mode).toBe("normal");
    await ed.handleKey("t");
    await ed.handleKey("m");
    expect(ed.getState().mode).toBe("mx"); // the menu prompt, not vim's mark
    expect(truthy(ed, "(vim-mark-pending-p)")).toBe(false);
    expect(ed.getState().minibufferView?.prompt).toContain("Menu item");
    executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    await ed.handleKey("q");
    expect(truthy(ed, "(macro-record-pending-p)")).toBe(false);
    expect(truthy(ed, "(macro-record-active)")).toBe(false);
  });

  test("help: l and r walk the history instead of moving the cursor", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(describe-function "save-buffer")');
    const pageOne = str(ed, "(buffer-line 0)");
    // A second help page; describe-to-help pushes the first one onto the history.
    executeTlisp(ed, '(describe-function "save-some-buffers")');
    const pageTwo = str(ed, "(buffer-line 0)");
    expect(pageTwo).not.toBe(pageOne);
    await ed.handleKey("l");
    expect(str(ed, "(buffer-line 0)")).toBe(pageOne); // back one page
    expect(str(ed, "(cursor-column)")).toBe("0"); // vim's l would move right
    await ed.handleKey("r");
    expect(str(ed, "(buffer-line 0)")).toBe(pageTwo); // forward one page
    // TAB moves to the first reference; S-TAB (never shadowed) back.
    const refs = ed.getInterpreter().execute("(help-scan-references)") as any;
    const refLines: number[] = refs.right.value.map((ref: any) => ref.value[0].value);
    const firstRef = Math.min(...refLines);
    const secondRef = Math.min(...refLines.filter((line: number) => line > firstRef));
    expect(firstRef).toBeGreaterThan(0);
    expect(Number.isFinite(secondRef)).toBe(true);
    await ed.handleKey("\t");
    expect(str(ed, "(cursor-line)")).toBe(String(firstRef));
    expect(str(ed, "(cursor-column)")).toBe("1"); // inside the [name]
    await ed.handleKey("\t");
    expect(str(ed, "(cursor-line)")).toBe(String(secondRef));
    // S-TAB goes back to the previous reference (never shadowed: a control).
    await ed.handleKey("\x1b[Z");
    expect(str(ed, "(cursor-line)")).toBe(String(firstRef));
  });

  test("a mode key pressed during a recording is part of the macro", { timeout: 30_000 }, async () => {
    // Vim records literal keys. Before #368 a mode binding that did run
    // (Tab in help, `, b` in markdown) reached its command through a path
    // that never recorded, so the replay of the macro lost that key.
    const recorded = async (ed: Editor, keys: string[]): Promise<string[]> => {
      executeTlisp(ed, '(macro-record-start "a")');
      for (const key of keys) await ed.handleKey(key);
      await ed.handleKey("q"); // stops the recording
      expect(truthy(ed, "(macro-record-active)")).toBe(false);
      const list = executeTlisp(ed, "(macro-list)") as any;
      const pair = list.value.find((entry: any) => entry.value[0].value === "a");
      return pair ? pair.value[1].value.map((k: any) => k.value) : [];
    };
    const md = await setupMarkdownEditor("# One\n**bold** text\n");
    // `,` is a prefix of the markdown mode only: both keys are recorded.
    expect(await recorded(md, [",", "b"])).toEqual([",", "b"]);
    const help = await createStartedEditor("");
    executeTlisp(help, '(describe-function "save-buffer")');
    expect(await recorded(help, ["\t"])).toEqual(["Tab"]);
  });

  test("help: q reaches help-bury and does not start a macro recording", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(describe-function "save-buffer")');
    const calls = spyCommands(ed, true);
    await ed.handleKey("q");
    expect(calls).toEqual(["(help-bury)"]);
    expect(truthy(ed, "(macro-record-pending-p)")).toBe(false);
    expect(truthy(ed, "(macro-record-active)")).toBe(false);
  });

  test("man: } and { jump between section headers; s is not vim's substitute", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    const r = ed.getInterpreter().execute('(man "ls")');
    if (r?._tag !== "Right") throw new Error("no man page for ls on this host");
    expect(str(ed, "(major-mode-get)")).toBe("man");
    const header = (line: number): boolean => /^[A-Z][A-Z &-]+$/.test(str(ed, `(buffer-line ${line})`).trim());
    await ed.handleKey("}");
    const first = Number(str(ed, "(cursor-line)"));
    expect(first).toBeGreaterThan(0);
    expect(header(first)).toBe(true); // vim's } stops on a blank line
    await ed.handleKey("}");
    const second = Number(str(ed, "(cursor-line)"));
    expect(second).toBeGreaterThan(first);
    expect(header(second)).toBe(true);
    await ed.handleKey("{");
    expect(Number(str(ed, "(cursor-line)"))).toBe(first);
    // Before HELP2 man-search opened no prompt and reported TL4001 (item J,
    // W2); it asks what to search for now. What is asserted here is the
    // DISPATCH: the mode command ran, and vim's `s` (delete the character,
    // insert mode) did not.
    const calls = spyCommands(ed, true);
    const line = str(ed, `(buffer-line ${first})`);
    executeTlisp(ed, `(cursor-move ${first} 0)`);
    await ed.handleKey("s");
    expect(calls).toEqual(["(man-search)"]);
    expect(ed.getState().mode).toBe("mx"); // the search prompt (HELP2, item J)
    expect(str(ed, `(buffer-line ${first})`)).toBe(line);
    executeTlisp(ed, '(editor-set-mode "normal")'); // leave the prompt
  });

  test("man: RET reaches man-follow and is not vim's move-down", { timeout: 30_000 }, async () => {
    // man-follow recognises a `name(section)` reference since HELP2 (item J,
    // W3; test/unit/man-help-defects.test.ts). The DISPATCH is what is
    // asserted here: the mode command ran once, and vim's Enter (cursor to
    // the next line) did not.
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(man "ls")');
    const first = str(ed, "(buffer-line 0)");
    const calls = spyCommands(ed, true);
    executeTlisp(ed, "(cursor-move 1 0)");
    await ed.handleKey("\r");
    expect(calls).toEqual(["(man-follow)"]);
    expect(str(ed, "(cursor-line)")).toBe("1");
    expect(str(ed, "(buffer-line 0)")).toBe(first);
    expect(str(ed, "(major-mode-get)")).toBe("man");
  });

  test("helpgrep: RET jumps to the corpus location instead of moving down", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(helpgrep-run "mode")');
    expect(str(ed, "(major-mode-get)")).toBe("helpgrep");
    const lines = Number(str(ed, "(buffer-line-count)"));
    let hit = -1;
    for (let i = 0; i < lines; i++) {
      if (/^[a-z]+\.texinfo:\d+:/.test(str(ed, `(buffer-line ${i})`))) { hit = i; break; }
    }
    expect(hit).toBeGreaterThan(0); // the corpus must have a hit
    executeTlisp(ed, `(cursor-move ${hit} 0)`);
    await ed.handleKey("\r");
    expect(str(ed, "(buffer-current)")).toMatch(/\.texinfo$/);
    expect(str(ed, "(major-mode-get)")).not.toBe("helpgrep");
  });
});

describe("#368 b: a buffer in fundamental (or with no major mode) keeps the vim keys", () => {
  const vimKeys: [string, string][] = [
    ["i", '(progn (vim-count-reset) (editor-set-mode "insert"))'],
    ["q", "(macro-handle-q)"],
    ["n", "(search-next)"],
    ["l", "(cursor-move-visible 1)"],
    ["t", '(vim-begin-find "forward" t)'],
    ["u", "(undo)"],
    ["{", "(paragraph-previous)"],
    ["}", "(paragraph-next)"],
    ["m", "(vim-mark-begin-set)"],
    ["r", "(vim-replace-begin)"],
  ];
  for (const [key, command] of vimKeys) {
    test(`fundamental: ${key} runs the vim command`, { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("hello");
      expect(str(ed, "(major-mode-get)")).toBe("fundamental");
      const calls = spyCommands(ed);
      await settle(ed);
      await ed.handleKey(key);
      expect(calls).toEqual([command]);
    });
  }

  test("a major mode that does not bind the key: the vim key runs", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, '(major-mode-register "plainmode" (quote ()) nil)');
    executeTlisp(ed, '(major-mode-set "plainmode")');
    expect(str(ed, "(major-mode-get)")).toBe("plainmode");
    const calls = spyCommands(ed);
    await ed.handleKey("n");
    expect(calls).toEqual(["(search-next)"]);
  });
});

describe("#368 c: a multi-key binding of a mode still works", () => {
  const MD = "# One\n\ntext one\n\n## Two\n\ntext two\n\n# Three\n\ntext three\n";

  test("markdown: ] h and [ h move between headings", { timeout: 30_000 }, async () => {
    const ed = await setupMarkdownEditor(MD);
    expect(str(ed, "(major-mode-get)")).toBe("markdown");
    executeTlisp(ed, "(cursor-move 0 0)");
    const calls = spyCommands(ed, true);
    await ed.handleKey("]");
    expect(ed.getState().whichKeyPrefix).toBe("]"); // waiting for the second key
    await ed.handleKey("h");
    expect(calls).toEqual(["(markdown-next-heading)"]);
    expect(str(ed, "(cursor-line)")).toBe("4");
    await ed.handleKey("[");
    await ed.handleKey("h");
    expect(calls).toEqual(["(markdown-next-heading)", "(markdown-prev-heading)"]);
    expect(str(ed, "(cursor-line)")).toBe("0");
    expect(ed.getState().whichKeyPrefix).toBe("");
  });
});

describe("#368 d: a mode key that is also the start of a global sequence", () => {
  const registerGMode = (ed: Editor): void => {
    executeTlisp(
      ed,
      '(progn (defvar gmode-hits 0) (major-mode-register "gmode" (quote ()) nil) (key-bind "g" "(setq gmode-hits (+ gmode-hits 1))" "normal" "gmode") t)',
    );
  };

  test("the binding of the mode runs for the bare g; no prefix is armed", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello");
    registerGMode(ed);
    executeTlisp(ed, '(major-mode-set "gmode")');
    await ed.handleKey("g");
    expect(str(ed, "gmode-hits")).toBe("1");
    expect(ed.getState().whichKeyPrefix).toBe(""); // not waiting for a second key
    expect(ed.getState().statusMessage).not.toContain("Which-key");
  });

  test("control: in fundamental the bare g still arms the global prefix", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello");
    registerGMode(ed);
    const calls = spyCommands(ed);
    await ed.handleKey("g");
    expect(calls).toEqual([]);
    expect(ed.getState().whichKeyPrefix).toBe("g");
  });

  test("in that mode every g runs the mode's binding: the global g sequences are shadowed there", { timeout: 30_000 }, async () => {
    // The consequence of the rule, written down: a mode that binds a global
    // prefix key makes that prefix's global sequences unreachable in its
    // buffers (vim's `g g` would have moved the cursor to line 0).
    const ed = await createStartedEditor("line one\nline two");
    registerGMode(ed);
    executeTlisp(ed, '(cursor-move 1 0)');
    executeTlisp(ed, '(major-mode-set "gmode")');
    await ed.handleKey("g");
    await ed.handleKey("g");
    expect(str(ed, "gmode-hits")).toBe("2");
    expect(str(ed, "(cursor-line)")).toBe("1");
    expect(ed.getState().whichKeyPrefix).toBe("");
  });
});

describe("#368 e: the mode-scoped keys of the markdown mode still resolve to their commands", () => {
  const source = readFileSync("src/tlisp/core/modes/markdown-mode.tlisp", "utf8");
  /** The source spells an inner quote as \"; the handler receives the command without the backslash. */
  const bindings = [...source.matchAll(/^\(key-bind "([^"]+)" "(.*)" "normal" "markdown"\)/gm)].map((m) => ({
    key: m[1]!,
    command: m[2]!.replace(/\\"/g, '"'),
  }));
  const byKey = new Map(bindings.map((b) => [b.key, b.command]));

  /** Drive KEY (a space-separated sequence) and return the commands the handler ran. */
  const drive = async (content: string, key: string): Promise<{ ed: Editor; calls: string[] }> => {
    const ed = await setupMarkdownEditor(content);
    const calls = spyCommands(ed);
    await settle(ed);
    for (const part of key.split(" ")) await ed.handleKey(raw(part));
    return { ed, calls };
  };

  test("the source declares 58 distinct mode-scoped keys", () => {
    expect(bindings.length).toBe(58);
    expect(byKey.size).toBe(bindings.length);
  });

  /** A global binding had the same sequence before #368; the mode's runs now. */
  const shadowedBefore = ["g b"];
  /** Three-key sequences whose two-key prefix is itself a complete binding. */
  const threeKeyGap = bindings
    .map(({ key }) => key)
    .filter((key) => key.split(" ").length === 3 && byKey.has(key.split(" ").slice(0, 2).join(" ")));
  const stillResolve = bindings.filter(({ key }) => !shadowedBefore.includes(key) && !threeKeyGap.includes(key));

  for (const { key, command } of stillResolve) {
    test(`markdown: ${key} resolves to ${command}`, { timeout: 30_000 }, async () => {
      const { ed, calls } = await drive("# Title\n\ntext\n", key);
      expect(calls).toEqual([command]);
      expect(ed.getState().whichKeyPrefix).toBe("");
    });
  }

  test("markdown: g b is the mode's binding, not the global binding of the same sequence", { timeout: 30_000 }, async () => {
    // Before #368 the global `g b` (markdown-jump-back) shadowed the mode's.
    const { calls } = await drive("# Title\n\ntext\n", "g b");
    expect(calls).toEqual(["(markdown-backlinks)"]);
  });

  test(`known gap, NOT #368: a three-key sequence whose two-key prefix is a complete binding does not resolve (${threeKeyGap.length} keys)`, { timeout: 30_000 }, async () => {
    // `, m s` (move the subtree up) cannot run: `, m` (frontmatter-show) is a
    // complete binding and fires on the second key; the third key then runs
    // as a vim key. True before #368 and after it — pinned so that a later
    // fix of the three-key prefix changes this test on purpose.
    expect(threeKeyGap).toEqual([", m s", ", m S", ", t f", ", t i", ", x e", ", x h", ", x t", ", x l", ", N d", ", N m"]);
    for (const key of threeKeyGap) {
      const [a, b] = key.split(" ");
      const { calls } = await drive("# Title\n\ntext\n", key);
      // The first two keys run their own (two-key) mode binding.
      expect(calls[0], key).toBe(byKey.get(`${a} ${b}`));
      // The third key ran once more, as a vim key (not the mode's command).
      expect(calls, key).not.toContain(byKey.get(key));
      expect(calls.length, key).toBe(2);
    }
  });
});

describe("#368, grading round 2: a count typed before a key of a mode does not survive the command", () => {
  const TEXT = "one two three four five";
  const tables: { name: string; open: string; keys: string[] }[] = [
    { name: "info", open: "(info)", keys: ["n", "p", "u", "t", "m", "i", "q"] },
    { name: "help", open: "(apropos-run \"save\")", keys: ["\r", "\t", "\x1b[Z", "l", "r", "q"] },
    { name: "helpgrep", open: "(helpgrep-run \"mode\")", keys: ["\r"] },
    { name: "man", open: "(man \"ls\")", keys: ["}", "{", "\r", "s", "q"] },
  ];

  /**
   * `3 <key>` in the buffer of a mode, then `x` in an ordinary buffer:
   * exactly one character must go. A count that the command of the mode
   * left behind would make `x` delete three.
   */
  async function countThenX(open: string, key: string): Promise<string> {
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, open);
    await ed.handleKey("3");
    expect(str(ed, "(vim-count-active-p)")).toBe("true"); // the count is pending
    await ed.handleKey(key);
    // Leave a prompt the command may have opened, then go back to the text.
    if (ed.getState().mode === "mx") executeTlisp(ed, '(minibuffer-dispatch-key "Escape")');
    executeTlisp(ed, '(switch-to-buffer "test")');
    executeTlisp(ed, "(cursor-move 0 0)");
    await ed.handleKey("x");
    return str(ed, "(buffer-text)");
  }

  for (const table of tables) {
    for (const key of table.keys) {
      test(`round 2: ${table.name}: 3 then ${JSON.stringify(key)}, then x deletes ONE character`, { timeout: 30_000 }, async () => {
        expect(await countThenX(table.open, key)).toBe("ne two three four five");
      });
    }
  }

  test("round 2: info: 3 n q x — the coach's case, by the keys alone", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, "(info)");
    await ed.handleKey("3");
    await ed.handleKey("n");
    await ed.handleKey("q");
    expect(str(ed, "(buffer-current)")).toBe("test");
    executeTlisp(ed, "(cursor-move 0 0)");
    await ed.handleKey("x");
    expect(str(ed, "(buffer-text)")).toBe("ne two three four five");
  });

  test("round 2: markdown: a count typed before a mode sequence does not survive it (3 ] h, then x)", { timeout: 30_000 }, async () => {
    const ed = await setupMarkdownEditor("# One\n\ntext one\n\n## Two\n\ntext two\n");
    executeTlisp(ed, "(cursor-move 2 0)");
    await ed.handleKey("3");
    await ed.handleKey("]");
    expect(str(ed, "(vim-count-active-p)")).toBe("true"); // kept while the sequence is incomplete
    await ed.handleKey("h");
    expect(str(ed, "(cursor-line)")).toBe("4"); // the sequence ran
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false);
    executeTlisp(ed, "(cursor-move 2 0)");
    await ed.handleKey("x");
    expect(str(ed, "(buffer-line 2)")).toBe("ext one");
  });

  test("round 2: a count typed before a command that reports something: the report stays (3 m in a node without a menu)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, "(info)");
    await ed.handleKey("n"); // the Introduction has no menu
    await ed.handleKey("3");
    expect(str(ed, "(editor-status)")).toBe("Count: 3"); // the count display is the status line
    await ed.handleKey("m");
    expect(ed.getState().mode).toBe("normal");
    expect(str(ed, "(editor-status)")).toBe("No menu items in this node"); // not wiped
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false);
  });

  test("round 2: the count display does not stay after a command of a mode (3 p at Top)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, "(info)");
    executeTlisp(ed, "(cursor-move 1 0)");
    await ed.handleKey("3");
    await ed.handleKey("p"); // no previous node at Top
    // "Count: 3" is gone. CORRECTED (HELP2, the user's decision 5): p at the
    // first node now says so; this used to expect an empty status because p
    // set no message there. What the test protects is that the count line
    // does not survive the command.
    expect(str(ed, "(editor-status)")).toBe("No previous node");
    expect(str(ed, "(editor-status)")).not.toContain("Count:");
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false);
  });

  test("round 2 control: in fundamental a count still reaches the vim command (3 x deletes three)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor(TEXT);
    await ed.handleKey("3");
    await ed.handleKey("x");
    expect(str(ed, "(buffer-text)")).toBe(" two three four five");
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false);
  });

  test("round 2: help: a count typed before S-TAB does not survive it either", { timeout: 30_000 }, async () => {
    // S-TAB ran through the old path too; no command of a mode reads the
    // count today, so what is left after the command must be cleared.
    const ed = await createStartedEditor(TEXT);
    executeTlisp(ed, '(describe-function "save-buffer")');
    await ed.handleKey("3");
    await ed.handleKey("\x1b[Z");
    expect(str(ed, "(buffer-current)")).toBe("*Help*");
    expect(truthy(ed, "(vim-count-active-p)")).toBe(false); // cleared after the command
  });
});

describe("landing round L1: a binding of a major mode stands between the inner keymaps and the global one", () => {
  /** The T-Lisp text of a command that sets STATUS (its quotes escaped). */
  const setStatusCommand = (status: string): string => JSON.stringify(`(editor-set-status ${JSON.stringify(status)})`);

  /** Give BUFFER a buffer-local binding of KEY that sets STATUS. */
  const bindLocal = (ed: Editor, buffer: string, key: string, status: string): void => {
    executeTlisp(
      ed,
      `(let ((kmap (editor/keymaps/keymap-init "l1")))
         (editor/keymaps/keymap-set-key kmap ${JSON.stringify(key)} ${setStatusCommand(status)})
         (editor/keymaps/buffer-set-keymap ${JSON.stringify(buffer)} kmap))`,
    );
  };
  const readers: { name: string; open: string; buffer: string; key: string; raw: string }[] = [
    { name: "info", open: "(info)", buffer: "*Info*", key: "n", raw: "n" },
    { name: "help", open: "(apropos-run \"save\")", buffer: "*Help*", key: "l", raw: "l" },
    { name: "helpgrep", open: "(helpgrep-run \"mode\")", buffer: "*Help*", key: "Enter", raw: "\r" },
    { name: "man", open: "(man \"ls\")", buffer: "*Man*", key: "s", raw: "s" },
  ];

  for (const { name, open, buffer, key, raw } of readers) {
    test(`L1: ${name}: a BUFFER-LOCAL binding of ${JSON.stringify(key)} wins over the binding of the mode (red first)`, { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, open);
      executeTlisp(ed, "(cursor-move 0 0)");
      bindLocal(ed, buffer, key, `local ${key} ran`);
      // The chain itself already says so: the inner level owns the key.
      expect(str(ed, `(keymap-ref-inner ${JSON.stringify(key)})`)).toContain(`local ${key} ran`);
      await ed.handleKey(raw);
      expect(ed.getState().statusMessage).toBe(`local ${key} ran`);
      // And the command of the mode did not run.
      expect(str(ed, "(cursor-line)")).toBe("0");
      expect(str(ed, "(buffer-current)")).toBe(buffer);
      if (name === "info") expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      if (name === "man" || name === "helpgrep") expect(ed.getState().mode).toBe("normal"); // no prompt opened
    });
  }

  test("L1: the binding of an ACTIVE MINOR MODE wins over the binding of the mode (red first)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(info)");
    executeTlisp(ed, `(progn
      (minor-mode-register "l1mm" "l1 minor" "L1")
      (keymap-register "l1mm-map" (keymap-init "l1mm"))
      (keymap-set-key (keymap-named "l1mm-map") "n" ${setStatusCommand("minor n ran")})
      (minor-mode-set-keymap "l1mm" "l1mm-map")
      (minor-mode-set "l1mm" t))`);
    expect(str(ed, '(keymap-ref-inner "n")')).toContain("minor n ran");
    await ed.handleKey("n");
    expect(ed.getState().statusMessage).toBe("minor n ran");
    expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
  });

  test("L1: markdown: a buffer-local FULL binding of a key that is a prefix of the mode runs at once (red first)", { timeout: 30_000 }, async () => {
    const ed = await setupMarkdownEditor("# One\n\ntext\n");
    bindLocal(ed, "test", "]", "local ] ran");
    await ed.handleKey("]");
    expect(ed.getState().statusMessage).toBe("local ] ran");
    expect(ed.getState().whichKeyPrefix).toBe(""); // not waiting for a second key
  });

  test("L1: markdown: a buffer-local binding of a WHOLE sequence wins over the same sequence of the mode (red first)", { timeout: 30_000 }, async () => {
    const ed = await setupMarkdownEditor("# One\n\ntext\n\n## Two\n\ntext two\n");
    bindLocal(ed, "test", "] h", "local ] h ran");
    await ed.handleKey("]");
    await ed.handleKey("h");
    expect(ed.getState().statusMessage).toBe("local ] h ran");
    expect(str(ed, "(cursor-line)")).toBe("0"); // markdown-next-heading did not run
  });

  test("L1: control: a buffer-local prefix that overlaps the mode keeps both: ] x is local, ] h is the mode's", { timeout: 30_000 }, async () => {
    const ed = await setupMarkdownEditor("# One\n\ntext\n\n## Two\n\ntext two\n");
    bindLocal(ed, "test", "] x", "local ] x ran");
    await ed.handleKey("]");
    await ed.handleKey("x");
    expect(ed.getState().statusMessage).toBe("local ] x ran");
    executeTlisp(ed, "(editor-set-status \"\")");
    executeTlisp(ed, "(cursor-move 0 0)");
    await ed.handleKey("]");
    await ed.handleKey("h");
    expect(ed.getState().statusMessage).not.toBe("local ] x ran");
    expect(str(ed, "(cursor-line)")).toBe("4"); // the mode's ] h ran
  });

  test("L1: control: with no inner binding, the binding of the mode still wins over the vim key", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(info)");
    expect(executeTlisp(ed, '(keymap-ref-inner "n")').type).toBe("nil"); // only the global keymap binds n
    await ed.handleKey("n");
    expect(str(ed, "(buffer-line 0)")).toBe("Node: Introduction");
  });

  test("L1: control: in a buffer without a major mode, a buffer-local binding still wins (as before)", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello");
    bindLocal(ed, "test", "n", "local n ran");
    await ed.handleKey("n");
    expect(ed.getState().statusMessage).toBe("local n ran");
  });

  describe("L2: an inner keymap's PREFIX against a complete binding of the mode", () => {
    test("L2: info: a buffer-local `n x` sequence can be typed: n waits, x runs the local command (red first)", { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      bindLocal(ed, "*Info*", "n x", "local n x ran");
      expect(str(ed, '(keymap-inner-lookup "n")')).toBe("..prefix..");
      await ed.handleKey("n");
      // The command of the mode did NOT run: still at Top, waiting for x.
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      expect(ed.getState().whichKeyPrefix).toBe("n");
      expect(ed.getState().statusMessage).not.toBe("local n x ran");
      await ed.handleKey("x");
      expect(ed.getState().statusMessage).toBe("local n x ran");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      expect(ed.getState().whichKeyPrefix).toBe("");
    });

    test("L2: info: the PREFIX of an active minor mode beats the complete binding of the mode (red first)", { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      executeTlisp(ed, `(progn
        (minor-mode-register "l2mm" "l2 minor" "L2")
        (keymap-register "l2mm-map" (keymap-init "l2mm"))
        (keymap-set-key (keymap-named "l2mm-map") "n x" ${setStatusCommand("minor n x ran")})
        (minor-mode-set-keymap "l2mm" "l2mm-map")
        (minor-mode-set "l2mm" t))`);
      await ed.handleKey("n");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      expect(ed.getState().whichKeyPrefix).toBe("n");
      await ed.handleKey("x");
      expect(ed.getState().statusMessage).toBe("minor n x ran");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
    });

    test("L2: two active minor modes and a buffer-local map: the innermost that knows the sequence decides", { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      executeTlisp(ed, `(progn
        (minor-mode-register "mma2" "A2" "A2")
        (minor-mode-register "mmb2" "B2" "B2")
        (keymap-register "mma2-map" (keymap-init "mma2"))
        (keymap-set-key (keymap-named "mma2-map") "n a" ${setStatusCommand("mma n a ran")})
        (minor-mode-set-keymap "mma2" "mma2-map")
        (minor-mode-set "mma2" t)
        (keymap-register "mmb2-map" (keymap-init "mmb2"))
        (keymap-set-key (keymap-named "mmb2-map") "n b" ${setStatusCommand("mmb n b ran")})
        (minor-mode-set-keymap "mmb2" "mmb2-map")
        (minor-mode-set "mmb2" t))`);
      // Both minor modes prefix n; the mode binds n completely. n waits.
      await ed.handleKey("n");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      await ed.handleKey("b");
      expect(ed.getState().statusMessage).toBe("mmb n b ran"); // the later-activated
      executeTlisp(ed, setStatusCommand(""));
      await ed.handleKey("n");
      await ed.handleKey("a");
      expect(ed.getState().statusMessage).toBe("mma n a ran"); // the other one's sequence
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top"); // info-next never ran
      // A buffer-local sequence is inner still.
      bindLocal(ed, "*Info*", "n x", "local n x ran");
      executeTlisp(ed, setStatusCommand(""));
      await ed.handleKey("n");
      await ed.handleKey("x");
      expect(ed.getState().statusMessage).toBe("local n x ran");
      executeTlisp(ed, setStatusCommand(""));
      await ed.handleKey("n");
      await ed.handleKey("b"); // the minor mode's sequence still completes
      expect(ed.getState().statusMessage).toBe("mmb n b ran");
    });

    test("L2: a buffer-local prefix of THREE keys against the complete binding of the mode", { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      bindLocal(ed, "*Info*", "n x y", "local n x y ran");
      await ed.handleKey("n");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      await ed.handleKey("x");
      expect(ed.getState().whichKeyPrefix).toBe("n x"); // still waiting
      await ed.handleKey("y");
      expect(ed.getState().statusMessage).toBe("local n x y ran");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
    });

    test("L2: Escape cancels the pending inner prefix; nothing ran (red first)", { timeout: 30_000 }, async () => {
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      bindLocal(ed, "*Info*", "n x", "local n x ran");
      executeTlisp(ed, setStatusCommand("a marker"));
      await ed.handleKey("n");
      await ed.handleKey("Escape");
      expect(ed.getState().whichKeyPrefix).toBe("");
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top");
      // x alone is a vim key here and does not run the local sequence.
      expect(ed.getState().statusMessage).not.toBe("local n x ran");
    });

    test("L2: control: a macro recording running while an inner sequence is typed closes cleanly, and the mode's command does not run", { timeout: 30_000 }, async () => {
      // Not asserted: the FIRST key of a prefix sequence being recorded. That
      // is not recorded for any sequence of the global keymap either
      // (FIX-REPORT.md, W5, older than this change), and this change must not
      // make it worse or better.
      const ed = await createStartedEditor("");
      executeTlisp(ed, "(info)");
      bindLocal(ed, "*Info*", "n x", "local n x ran");
      executeTlisp(ed, '(macro-record-start "b")');
      await ed.handleKey("n");
      await ed.handleKey("x");
      expect(ed.getState().statusMessage).toBe("local n x ran"); // the local command ran while recording
      expect(str(ed, "(buffer-line 0)")).toBe("Node: Top"); // the mode's n did not
      expect(str(ed, "(macro-record-active)")).toBe("true"); // still recording
      await ed.handleKey("q");
      expect(str(ed, "(macro-record-active)")).toBe("false"); // the stopping q closed it
      const list = executeTlisp(ed, "(macro-list)") as any;
      const pair = list.value.find((entry: any) => entry.value[0].value === "b");
      // The keys recorded end with x (the key that completed the sequence).
      const keys: string[] = pair.value[1].value.map((k: any) => k.value);
      expect(keys.at(-1)).toBe("x");
      expect(keys).not.toContain("q"); // the stopping q is not recorded
    });
  });

describe("L3: a sequence of a mode in a macro is recorded when it completes; an abandoned one records nothing", () => {
  const type = async (ed: Editor, keys: string[]): Promise<void> => {
    for (const key of keys) await ed.handleKey(key);
  };
  const recorded = (ed: Editor, register: string): string[] => {
    const list = executeTlisp(ed, "(macro-list)") as any;
    const pair = list.value.find((entry: any) => entry.value[0].value === register);
    return pair ? pair.value[1].value.map((k: any) => k.value) : [];
  };

  test("L3: an ABANDONED mode prefix does not swallow the next key on replay (red first: the text was changed on replay)", async () => {
    // The reviewer's case: `, z` is unbound, then x deletes one character.
    // Before: the recorded `,` stayed in the macro, so the replay of `, x`
    // ran markdown-toggle-code and changed text the user never typed.
    const ed = await setupMarkdownEditor("abcdef");
    executeTlisp(ed, "(cursor-move 0 1)");
    await type(ed, ["q", "a", ",", "z", "x", "q"]);
    expect(str(ed, "(buffer-text)")).toBe("acdef"); // what the user typed happened
    expect(recorded(ed, "a")).toEqual(["x"]); // no dangling prefix key
    await type(ed, ["@", "a"]);
    expect(str(ed, "(buffer-text)")).toBe("adef"); // the replay deletes one character, as x did
  });

  test("L3: a COMPLETED mode sequence is recorded whole and replays as the same keys (guard for , b)", async () => {
    // markdown-toggle-bold wraps again when it is applied twice; so the
    // expectation is what pressing the keys a second time gives.
    const direct = await setupMarkdownEditor("abcdef");
    executeTlisp(direct, "(cursor-move 0 1)");
    await type(direct, [",", "b", ",", "b"]);
    const twice = str(direct, "(buffer-text)");
    const ed = await setupMarkdownEditor("abcdef");
    executeTlisp(ed, "(cursor-move 0 1)");
    await type(ed, ["q", "a", ",", "b", "q"]);
    expect(str(ed, "(buffer-text)")).not.toBe("abcdef"); // toggled
    expect(recorded(ed, "a")).toEqual([",", "b"]);
    await type(ed, ["@", "a"]);
    expect(str(ed, "(buffer-text)")).toBe(twice); // the replay runs , b again
  });

  test("L3: ] h is recorded whole and replays as ] h (red first: only h was recorded, which replays as vim's left)", async () => {
    const ed = await setupMarkdownEditor("# A\n\n## B\n\ntext\n\n### C\n");
    executeTlisp(ed, "(cursor-move 0 2)"); // not at the line start, so vim's h would move
    await type(ed, ["q", "a", "]", "h", "q"]);
    expect(str(ed, "(cursor-line)")).toBe("2"); // the sequence ran: on ## B
    expect(recorded(ed, "a")).toEqual(["]", "h"]);
    executeTlisp(ed, "(cursor-move 0 2)");
    await type(ed, ["@", "a"]);
    expect(str(ed, "(cursor-line)")).toBe("2"); // the replay runs ] h again
  });

  test("L3: a mode prefix followed by the stopping q leaves no dangling key in the macro (red first)", async () => {
    const ed = await setupMarkdownEditor("abcdef");
    executeTlisp(ed, "(cursor-move 0 0)");
    await type(ed, ["q", "a", ",", "q"]);
    expect(str(ed, "(macro-record-active)")).toBe("false"); // the stopping q ended the recording
    expect(recorded(ed, "a")).toEqual([]); // the abandoned `,` is not in it
    await type(ed, ["@", "a"]);
    expect(str(ed, "(buffer-text)")).toBe("abcdef"); // the empty macro does nothing
    await ed.handleKey("x"); // and no prefix is pending after the replay
    expect(str(ed, "(buffer-text)")).toBe("bcdef");
  });

  test("L3: a mode prefix cancelled with Escape leaves no dangling key; the next key replays alone (red first)", async () => {
    const ed = await setupMarkdownEditor("l1\nl2\nl3");
    executeTlisp(ed, "(cursor-move 0 0)");
    await type(ed, ["q", "a", ",", "Escape", "j", "q"]);
    expect(str(ed, "(cursor-line)")).toBe("1"); // j moved down
    expect(recorded(ed, "a")).toEqual(["j"]);
    executeTlisp(ed, "(cursor-move 0 0)");
    await type(ed, ["@", "a"]);
    expect(str(ed, "(cursor-line)")).toBe("1"); // not swallowed by a dangling `,`
    expect(ed.getState().statusMessage ?? "").not.toContain("Unbound key");
  });

  test("L3: a three-key mode sequence is recorded with all its keys (guard for , k c)", async () => {
    const ed = await setupMarkdownEditor("abcdef");
    await type(ed, ["q", "a", ",", "k", "c", "q"]);
    expect(recorded(ed, "a")).toEqual([",", "k", "c"]);
  });
});
});
