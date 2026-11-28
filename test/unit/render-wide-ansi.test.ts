/**
 * @file render-wide-ansi.test.ts
 * @description #379 (with #378) — the acceptance matrix of the render family.
 *
 *   The lead's probe (704 rendered states of `renderBufferLines`) as a test.
 *   One line of text per state, the cursor at every column 0 to length + 1,
 *   with and without a highlight on the first two characters, with and
 *   without line numbers, unwrapped (width 20) and wrapped (width 7), with
 *   and without ghost text at the cursor. Every returned row is checked.
 *
 *   Families (#379):
 *     A. A colour code is printed as text, the cursor cell holds no
 *        character or an ESC, a surrogate pair is cut, or a combining mark
 *        is apart from its base.
 *     B. A row that is not the last of the screen is LONGER than the content width.
 *     C. A row that is not the last of the screen is SHORTER (not padded).
 *
 * COUNTS ON THE CODE OF TODAY (main `c0517dd6`), measured by this file on
 *   its first run: states with at least one defect, of 704.
 *
 *     the lead's matrix exactly as probed        A  34   B  96   C  65
 *     the matrix as the acceptance tests run it  A 102   B  28   C  33
 *
 *   #379 reports 34 / 92 / 69 for the first line: its B and C come from the
 *   text comparison described under CORRECTIONS (eight states on the wrong
 *   side) and from two different summations of the lead's table.
 *
 *   What the acceptance matrix finds today, by check (rows):
 *     D1 a colour code is printed as text                  12
 *     D2 an ESC that starts no sequence                   18
 *     D3 the cursor cell holds no character or an ESC     18
 *     D5 a surrogate pair is cut                          48
 *     D6 a combining mark apart from its base             36
 *     D4 a row longer than the content width              28
 *     D4 a row shorter than the content width             33
 *   By path: the 28 rows too long are all wrapped rows with line numbers
 *   (`中a`, `😀x`, `x😀y`); the 33 rows too short are all rows with ghost
 *   text; the 102 of family A are the cursor function (members 1 to 4).
 *
 *   (The first line is information only — test "reference: the lead's
 *   matrix"; the second line is the acceptance bar.)
 *
 * CORRECTIONS TO THE LEAD'S PROBE (both make it stronger, none weaker):
 *
 *   1. Wrap did not reach the renderer. The probe set `config.wordWrap`,
 *      but since #334 the renderer wraps only when the buffer's minor mode
 *      `visual-line` (or `auto-fill`) is active (`wordWrapActive` reads
 *      `activeMinorModes`). So every "wrap=1" state of the probe was a
 *      NARROW UNWRAPPED state, and the wrapped renderer — where member 7
 *      (a wide character at the wrap boundary) lives — was never run. The
 *      acceptance tests put `visual-line` in `activeMinorModes` for the wrap
 *      states. The line-number flag does reach the renderer (it is the
 *      fallback of `gutterConfigFromState`); it is left as the probe set it.
 *   2. Two checks were missing for two members the matrix has to catch:
 *      D5 (member 2): a surrogate pair is cut — a row holds one half alone.
 *      D6 (member 3): a combining mark is apart from its base — the cursor
 *         cell starts with a mark, or the text right after the cursor cell does.
 *      D1 to D3 cannot see either. Both count for family A.
 *   3. The probe's own highlight cut a surrogate pair. The highlight of the
 *      matrix is "on the first two characters", but the probe set its end
 *      at UTF-16 offset 2. On `x😀y` that is `x` + the first half of the
 *      emoji, and on `😀x` the first half alone: every highlighted state of
 *      those two lines held a cut pair before the cursor was even looked at
 *      (all 68 "surrogate pair cut" states of a first run with checks D5/D6
 *      and this probe span). The acceptance states highlight the first two
 *      CHARACTERS (`x😀`, `😀x`); the lead's matrix keeps the probe's span.
 *
 * A slip in the lead's classifier, for the record: it compares the two
 * numbers of "row is 10 cells, not 7" as TEXT, and "10" > "7" is false, so
 * a row that is ten cells or more too long was counted as "too short".
 * Eight states of the lead's matrix move from C to B with a numeric
 * comparison. This file compares numbers.
 *
 * The width of a row is measured with `Bun.stringWidth` on the row without its
 * escape sequences: the judge is outside the code under test. A check is
 * never weakened to make a step pass.
 */
import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState, HighlightSpan } from "../../src/core/contracts/editor.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";

/** `e` + COMBINING ACUTE ACCENT (U+0301) + `x`, written with escapes: no editor
 *  may normalize it to the precomposed `é` (U+00E9), which is one character. */
const E_COMBINING_X = "éx";
const LINES = ["- 《", "《", "中a", "a中b", "😀x", E_COMBINING_X, "《中", "ab《cd", "x😀y"];
const FLAGS = { highlight: [false, true], lineNumbers: [false, true], wrap: [false, true], ghost: [false, true] } as const;

interface MatrixState {
  line: string;
  col: number;
  hl: boolean;
  ln: boolean;
  wrap: boolean;
  ghost: boolean;
}

function* matrix(): Generator<MatrixState> {
  for (const line of LINES) {
    for (let col = 0; col <= line.length + 1; col++) {
      for (const hl of FLAGS.highlight) for (const ln of FLAGS.lineNumbers) for (const wrap of FLAGS.wrap) for (const ghost of FLAGS.ghost) {
        yield { line, col, hl, ln, wrap, ghost };
      }
    }
  }
}

/** The lead's label of a state: the line, the cursor column and the options. */
const labelOf = (s: MatrixState): string =>
  `${JSON.stringify(s.line)} col ${s.col} hl=${+s.hl} ln=${+s.ln} wrap=${+s.wrap} ghost=${+s.ghost}`;

function makeState(s: MatrixState, wrapViaMinorMode: boolean): EditorState {
  const state = {
    currentBuffer: TextBufferImpl.create(s.line + "\nsecond"),
    cursorPosition: { line: 0, column: s.col },
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    config: {
      theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100,
      showLineNumbers: s.ln, relativeLineNumbers: false, wordWrap: s.wrap,
    },
    commandLine: "",
    mxCommand: "",
    currentFilename: "note.md",
    currentMajorMode: "fundamental",
    // CORRECTION 1: the renderer reads the buffer's minor modes, not
    // config.wordWrap. `config.wordWrap` is still set as the lead's probe
    // set it, so that the lead's matrix can be measured as it was probed.
    activeMinorModes: s.wrap && wrapViaMinorMode ? ["visual-line"] : [],
  } as unknown as EditorState;
  if (s.ghost) {
    (state as { ghostText?: string }).ghostText = "gh";
    (state as { ghostAnchor?: { line: number; column: number } }).ghostAnchor = { line: 0, column: s.col };
  }
  return state;
}

/** `config.wordWrap` is still set as the lead's probe set it, so that the
 * lead's matrix can be measured as it was probed. */
const HIGHLIGHT_FIRST_CHARACTERS = 2;

/** The highlight of the matrix: on the first two CHARACTERS of the line. */
function highlightOf(s: MatrixState, leadMatrix: boolean): HighlightSpan[][] | undefined {
  if (!s.hl) return undefined;
  if (leadMatrix) {
    // The lead's probe: offsets 0 to 2 in UTF-16 code units. On `x😀y` and
    // `😀x` the offset 2 is the MIDDLE of the emoji, so the probe's own
    // highlight cut the surrogate pair (CORRECTION 3).
    return s.line.length >= 2 ? [[{ start: 0, end: 2, style: { fg: "#56b6c2" } }]] : undefined;
  }
  const characters = Array.from(s.line);
  if (characters.length < HIGHLIGHT_FIRST_CHARACTERS) return undefined;
  const end = characters.slice(0, HIGHLIGHT_FIRST_CHARACTERS).join("").length;
  return [[{ start: 0, end, style: { fg: "#56b6c2" } }]];
}

// ── the checks ────────────────────────────────────────────────────────────

type Family = "A" | "B" | "C";
interface Defect { family: Family; kind: string; row: number; text: string; }
interface Finding { state: MatrixState; defects: Defect[]; }

const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const showEsc = (row: string): string => JSON.stringify(row.replace(/\x1b/g, "ESC"));

/** The block cursor as the dark theme paints it: its face, the cell, then the reset. */
const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/g;

function startsWithMark(text: string): boolean {
  // A Unicode mark (combining, enclosing, spacing): it never stands alone.
  return text.length > 0 && /^\p{M}/u.test(text);
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const high = c >= 0xd800 && c <= 0xdbff;
    const low = c >= 0xdc00 && c <= 0xdfff;
    if (!high && !low) continue;
    const next = text.charCodeAt(i + 1);
    const prev = text.charCodeAt(i - 1);
    if (high && !(next >= 0xdc00 && next <= 0xdfff)) return true;
    if (low && !(prev >= 0xd800 && prev <= 0xdbff)) return true;
    i++; // the pair is one character
  }
  return false;
}

/** The lead's four checks (D1 to D4) and the two added ones (D5, D6), on one row. */
function scanRow(row: string, r: number, rowCount: number, width: number, leadChecksOnly: boolean): Defect[] {
  const out: Defect[] = [];
  const add = (family: Family, kind: string): void => {
    out.push({ family, kind: `${kind} (row ${r})`, row: r, text: showEsc(row.slice(0, 110)) });
  };
  if (/(^|[^\x1b])\[[0-9;]+m/.test(row)) add("A", "D1 a colour code is printed as text");
  if (/\x1b[^\[\]]/.test(row)) add("A", "D2 an ESC that starts no sequence");
  for (const m of row.matchAll(CURSOR_CELL)) {
    if (m[1]!.includes("\x1b") || m[1] === "") add("A", "D3 the cursor cell holds no character or an ESC");
    if (leadChecksOnly) continue;
    if (startsWithMark(m[1]!)) add("A", "D6 the cursor cell holds a combining mark apart from its base");
    if (startsWithMark(row.slice(m.index + m[0].length))) add("A", "D6 a combining mark follows the cursor cell, apart from its base");
  }
  if (!leadChecksOnly && hasLoneSurrogate(row)) add("A", "D5 a surrogate pair is cut");
  const w = Bun.stringWidth(stripAnsi(row));
  if (r < rowCount - 1 && w !== width && !row.includes("~")) {
    add(w > width ? "B" : "C", `D4 the row is ${w} cells, not ${width}`);
  }
  return out;
}

/** Everything the matrix finds in one state; an error of the renderer counts as family A. */
function renderState(s: MatrixState, leadMatrix: boolean): Defect[] {
  const width = s.wrap ? 7 : 20;
  let rows: string[];
  try {
    rows = renderBufferLines(makeState(s, !leadMatrix), width, 6, highlightOf(s, leadMatrix));
  } catch (error) {
    return [{ family: "A", kind: `D0 the renderer threw: ${String(error).slice(0, 80)}`, row: 0, text: "" }];
  }
  const defects = rows.flatMap((row, r) => scanRow(row, r, rows.length, width, leadMatrix));
  if (rows.length !== 6) defects.push({ family: "C", kind: `D4 the screen has ${rows.length} rows, not 6`, row: rows.length, text: "" });
  return defects;
}

interface Measurement { states: number; findings: Finding[]; families: Record<Family, number>; }

/** Run every state of the matrix and collect what the checks find. */
function measure(leadMatrix = false): Measurement {
  const states = [...matrix()];
  const findings: Finding[] = [];
  for (const state of states) {
    const defects = renderState(state, leadMatrix);
    if (defects.length > 0) findings.push({ state, defects });
  }
  // A state counts once per family it has a defect in.
  const families: Record<Family, number> = { A: 0, B: 0, C: 0 };
  for (const f of findings) for (const family of new Set(f.defects.map((d) => d.family))) families[family] += 1;
  return { states: states.length, findings, families };
}

/** The acceptance bar: the matrix with wrap switched on the way the renderer reads it, and all six checks. */
const ACCEPTANCE = measure();
/** Information only: the lead's matrix exactly as probed. */
const LEAD_MATRIX = measure(true);

/** One block of lines per state: its label, then every defect with its row. */
const lineOf = (f: Finding): string =>
  `${labelOf(f.state)}  [${[...new Set(f.defects.map((d) => d.family))].join(", ")}]\n` +
  f.defects.map((d) => `      row ${d.row}: ${d.kind}: ${d.text}`).join("\n");

const statesOf = (family: Family, m: Measurement = ACCEPTANCE): string[] =>
  m.findings.filter((f) => f.defects.some((d) => d.family === family)).map(lineOf);

/** The kinds of a family and how many rows carry them: what a fix has to remove. */
function kindsOf(family: Family, m: Measurement = ACCEPTANCE): Map<string, number> {
  const kinds = new Map<string, number>();
  for (const f of m.findings) for (const d of f.defects) {
    if (d.family !== family) continue;
    const kind = d.kind.replace(/ \(row \d+\)$/, "").replace(/\d+/g, "N");
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  return kinds;
}

const counts = (m: Measurement = ACCEPTANCE): string =>
  `states with a defect: A ${m.families.A}, B ${m.families.B}, C ${m.families.C} (of ${m.states} states)`;

const FAMILY_NAMES: Record<Family, string> = {
  A: "a broken escape sequence, cursor cell or text",
  B: "a row longer than the content width",
  C: "a row shorter than the content width",
};

// ── the tests ─────────────────────────────────────────────────────────────

describe("#379 — the acceptance matrix of the render family (704 states)", () => {
  test("the matrix has the 704 states of the lead's probe", () => {
    expect(ACCEPTANCE.states).toBe(704);
  });

  test(`reference (information only): the lead's matrix exactly as probed — ${counts(LEAD_MATRIX)}`, () => {
    // config.wordWrap for wrap and the four checks D1 to D4, as the lead ran
    // it. Not the acceptance bar: the tests below are.
    const { A, B, C } = LEAD_MATRIX.families;
    expect(A + B + C).toBeGreaterThan(0);
  });

  test(`no state renders a defect — ${counts()}`, () => {
    expect(ACCEPTANCE.findings.map(lineOf)).toEqual([]);
  });

  for (const family of ["A", "B", "C"] as const) {
    test(`family ${family} (${FAMILY_NAMES[family]}) is empty — ${counts()}`, () => {
      expect(statesOf(family)).toEqual([]);
    });

    test(`family ${family}: what the defects are — ${counts()}`, () => {
      expect([...kindsOf(family)].sort()).toEqual([]);
    });
  }

  for (const line of LINES) {
    test(`line ${JSON.stringify(line)}: every cursor column and option renders clean`, () => {
      expect(ACCEPTANCE.findings.filter((f) => f.state.line === line).map(lineOf)).toEqual([]);
    });
  }
});
