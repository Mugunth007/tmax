/**
 * @file which-key-status-real-message.test.ts
 * @description HELP2 ORDER, item I — #377: a real status message that starts
 *   with `Which-key: ` is erased by the next key.
 *
 *   While the which-key popup shows, its callback writes the candidate list
 *   as the status line ("Which-key: …"). When a key goes through the
 *   handler, the handler takes that line off — but it recognized the line by
 *   its start only, so a real message that happens to start the same way was
 *   erased too — by any key that keeps a message (a motion key clears the
 *   status line whatever it holds).
 *
 * THE RULE: the status is cleared only when it is equal to the exact line
 *   the popup wrote — the line built from the prefix and the candidates the
 *   popup was scheduled with.
 *
 *   Keys are driven through the key handler, as test/unit/dired-delete-flow.test.ts
 *   does. Each title says whether the test was red before the fix ("red
 *   first") or was written as a guard for what already worked ("guard").
 */
import { describe, test, expect } from "bun:test";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;

const status = (ed: Editor): string => ed.getState().statusMessage ?? "";
const REAL = "Which-key: build finished";

/** Wait until the which-key popup is active (the timer of the handle fired). */
async function popupShown(ed: Editor): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (ed.getState().whichKeyActive) return;
    await Bun.sleep(10);
  }
  throw new Error("the which-key popup did not show");
}

describe("#377: a real status message that starts with `Which-key: ` survives the next key", () => {
  // WHERE THE DEFECT CAN SHOW: a key that keeps a status message. A motion
  // key (j, k, l, h, w, x) clears the status line whatever it holds — that
  // is how motions work here, and not #377. A key of a mode whose command
  // sets no message keeps it: n and t in the info reader.

  test("red first: a mode key that sets no message (n in *Info*) keeps a real message with that start", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(info)");
    executeTlisp(ed, `(editor-set-status "${REAL}")`);
    expect(status(ed)).toBe(REAL);
    await ed.handleKey("n");
    expect(status(ed)).toBe(REAL);
  });

  test("red first: t in *Info*, the same", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    executeTlisp(ed, "(info)");
    await ed.handleKey("n");
    executeTlisp(ed, `(editor-set-status "${REAL}")`);
    await ed.handleKey("t");
    expect(status(ed)).toBe(REAL);
  });

  test("guard: a motion key still clears the status line, whatever it holds", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello\nworld\n");
    for (const message of ["A plain real message", REAL]) {
      executeTlisp(ed, `(editor-set-status "${message}")`);
      await ed.handleKey("j");
      expect(status(ed), message).toBe("");
    }
  });
});

describe("#377: the popup's own line still goes (guards)", () => {
  test("guard: when the sequence completes, the line the popup wrote is taken off", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("");
    ed.getWhichKeyHandle().reset(30);
    await ed.handleKey(" ");
    await popupShown(ed);
    const written = status(ed);
    expect(written).toMatch(/^Which-key: /);
    await ed.handleKey("d");
    await popupShown(ed);
    await ed.handleKey("d");
    expect(executeTlisp(ed, "(buffer-current)")).toMatchObject({ type: "string", value: "*Dired*" });
    expect(status(ed)).not.toMatch(/^Which-key: /);
    expect(written.length).toBeGreaterThan("Which-key: ".length);
  });

  test("guard: a command's own message is kept, whatever it starts with", { timeout: 30_000 }, async () => {
    const ed = await createStartedEditor("hello");
    ed.getWhichKeyHandle().reset(30);
    await ed.handleKey(" ");
    await popupShown(ed);
    await ed.handleKey("x");
    await popupShown(ed);
    await ed.handleKey("z");
    expect(status(ed)).toBe("Buried test");
  });
});
