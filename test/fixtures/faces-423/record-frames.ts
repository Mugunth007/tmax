/**
 * @file record-frames.ts
 * @description SPEC-423 F1-9: record what a source tree draws for the three sample files of this
 * folder (x.tlisp, x.md, x.ts), through the two renderers: `captureFrame` (the way of
 * `tmax --capture`) and the frame of the terminal client (`render` of src/client/tui-client.ts).
 *
 * The frames of MAIN are recorded once, with the source of main, and kept in main-frames.json;
 * the test of F1-9 compares the frames of a branch with them.
 *
 * Usage (the three private things of a test run on the command line):
 *   TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$(mktemp -d) \
 *     bun test/fixtures/faces-423/record-frames.ts <root of a source tree> <output file> <commit>
 * The root is a folder that holds `src/` of the tree to record (for main: `git archive <commit>
 * src | tar -x -C <folder>`; it is never a checkout of the repository).
 *
 * A tree whose tui-client.ts does not export its `render` (main before SPEC-423) gets one line
 * appended to that file in the folder given: `export { render as renderFrame };`. The function
 * itself is the tree's own.
 */

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, stateFor, type FrameCase } from "./state.ts";

interface Recorded {
  main: string;
  cases: { case: FrameCase; capture: string[]; client: string[] }[];
}

const [root, output, commit] = process.argv.slice(2) as [string, string, string];
if (!root || !output || !commit) throw new Error("usage: record-frames.ts <root of a source tree> <output file> <commit>");

const clientPath = join(root, "src/client/tui-client.ts");
const clientSource = readFileSync(clientPath, "utf8");
if (!/export \{ render as renderFrame \};/.test(clientSource)) {
  appendFileSync(clientPath, "\nexport { render as renderFrame };\n");
}

type Tree = {
  buffer: { TextBufferImpl: { create(text: string): unknown } };
  capture: { captureFrame(state: unknown, width: number, height: number): string[] };
  client: { renderFrame(state: unknown): void };
};
const tree: Tree = {
  buffer: (await import(join(root, "src/core/buffer.ts"))) as Tree["buffer"],
  capture: (await import(join(root, "src/render/capture-frame.ts"))) as Tree["capture"],
  client: (await import(clientPath)) as Tree["client"],
};
if (typeof tree.client.renderFrame !== "function") throw new Error("the terminal client of this tree does not export its render as renderFrame");

/** The rows the terminal client writes for one frame: each write of a row, as it is written. */
function clientRows(case_: FrameCase): string[] {
  const state = stateFor(case_, (text) => tree.buffer.TextBufferImpl.create(text) as never);
  const written: string[] = [];
  const out = process.stdout as unknown as { write: (chunk: string) => boolean; columns: number; rows: number };
  const original = out.write;
  const { columns, rows } = out;
  out.write = (chunk: string) => { written.push(chunk); return true; };
  out.columns = case_.width;
  out.rows = case_.height;
  try {
    tree.client.renderFrame(state as never);
  } finally {
    out.write = original;
    out.columns = columns;
    out.rows = rows;
  }
  return written;
}

const recorded: Recorded = { main: commit, cases: [] };
for (const case_ of CASES) {
  const state = stateFor(case_, (text) => tree.buffer.TextBufferImpl.create(text) as never);
  recorded.cases.push({ case: case_, capture: tree.capture.captureFrame(state as never, case_.width, case_.height), client: clientRows(case_) });
}
writeFileSync(output, JSON.stringify(recorded, null, 1) + "\n");
console.log(`${recorded.cases.length} cases recorded for ${commit} in ${output}`);
