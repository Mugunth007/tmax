/**
 * @file state.ts
 * @description SPEC-423 F1-9: the state that draws a sample file of this folder (x.tlisp, x.md,
 * x.ts), shared by the script that records the frames of a source tree (record-frames.ts) and the
 * test that compares the frames of the branch with them (test/unit/faces.test.ts).
 */
import { readFileSync } from "node:fs";
import type { EditorConfig, EditorState } from "../../../src/core/contracts/editor.ts";

/** A case: a sample file, wrap on or off, the size of the terminal. */
export interface FrameCase {
  name: string;
  wrap: boolean;
  width: number;
  height: number;
}

/** Every case: each sample file without wrap at 80x10 and with wrap at 30x12. */
export const CASES: readonly FrameCase[] = (["x.tlisp", "x.md", "x.ts"] as const).flatMap((name) => [
  { name, wrap: false, width: 80, height: 10 },
  { name, wrap: true, width: 30, height: 12 },
]);

const CONFIG: EditorConfig = {
  theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100,
  showLineNumbers: true, relativeLineNumbers: false, wordWrap: false,
};

/** The text of a sample file. */
export const sampleText = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");

/** The factory of buffers of a source tree: `TextBufferImpl` of THAT tree. */
export type MakeBuffer = (text: string) => EditorState["currentBuffer"];

/** The state that shows the sample file NAME: its buffer, the cursor at 0:0, the file name of the buffer. */
export const stateFor = (case_: FrameCase, makeBuffer: MakeBuffer): EditorState =>
  ({
    currentBuffer: makeBuffer(sampleText(case_.name)),
    cursorPosition: { line: 0, column: 0 },
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    viewportLeft: 0,
    config: { ...CONFIG, wordWrap: case_.wrap },
    commandLine: "",
    mxCommand: "",
    currentFilename: case_.name,
    activeMinorModes: case_.wrap ? ["visual-line"] : [],
  }) as EditorState;
