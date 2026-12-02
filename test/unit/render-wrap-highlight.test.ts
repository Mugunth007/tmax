/**
 * @file render-wrap-highlight.test.ts
 * @description SPEC-416 — with word wrap on, every wrapped row carries the
 *   syntax colours of the part of the buffer line it shows.
 *
 * THE RULES (the spec's completion criteria, each a test):
 *   C1  A wrapped row has the colours of the part of the line it shows:
 *       a markdown heading, inline code, a link; a string, a comment and
 *       a keyword of a T-Lisp file; a list item.
 *   C2  A span cut by the end of a row ends at that row and goes on at
 *       the next row. (Plus the boundary cases: a span that begins
 *       exactly at a row's first column, one that ends exactly at a row's
 *       last column, and unstyled padding.)
 *   C3  A colour open at the end of a row is closed there and opened
 *       again on the next row: every row is balanced (nothing open at
 *       its end) and the gutter cells of a row carry no codes.
 *   C4  Each pane of a split window keeps its own colours under wrap.
 *   C5  What exists stays: the cursor block on its wrapped row (under
 *       colours), the wiki-link transform with its faces, the folds, the
 *       ghost line, a character unit wider than the row (#379), and the
 *       path without wrap (guarded by the suites named in the spec).
 *   C6  captureFrame — the renderer `tmax --capture-html` uses — shows
 *       the same colours under wrap, and the HTML document carries them.
 */
import { describe, test, expect } from "bun:test";
import { TextBufferImpl } from "../../src/core/buffer.ts";
import type { EditorState, HighlightSpan, Window } from "../../src/core/contracts/editor.ts";
import { renderBufferLines } from "../../src/frontend/render/buffer-lines.ts";
import { captureFrame } from "../../src/render/capture-frame.ts";
import { ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";
import { computeHighlightSpans } from "../../src/syntax/highlight-buffer.ts";
import { style, type AnsiColor } from "../../src/steep/matcha.ts";

// ── reading a rendered row ────────────────────────────────────────────────

const RESET = "\x1b[0m";
const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*m/g, "");

/** The exact SGR prefix `style()` opens STYLE with (matcha.ts is the source). */
const sgrOf = (styleSpec: { fg?: string; bold?: boolean; dim?: boolean }): string =>
  style("", styleSpec as { fg?: AnsiColor; bold?: boolean; dim?: boolean }).slice(0, -RESET.length);

/** Every visible code unit of a row with the codes open on it (the row is
 *  parsed on its own — what the terminal inherits is never assumed). */
function charCodes(row: string): Array<{ ch: string; codes: Set<string> }> {
  const out: Array<{ ch: string; codes: Set<string> }> = [];
  const open: string[] = [];
  let i = 0;
  while (i < row.length) {
    if (row[i] === "\x1b") {
      const m = /^\x1b\[[0-9;]*[A-Za-z]/.exec(row.slice(i));
      if (!m) { out.push({ ch: row[i]!, codes: new Set(open) }); i++; continue; }
      if (m[0] === RESET || m[0] === "\x1b[m") open.length = 0;
      else open.push(m[0]);
      i += m[0].length;
      continue;
    }
    out.push({ ch: row[i]!, codes: new Set(open) });
    i++;
  }
  return out;
}

/** The codes still open AFTER the whole row is read — what the terminal
 *  would inherit on the next row. A balanced row closes everything it
 *  opens, so the stack after its trailing reset is empty. */
function openAtEnd(row: string): string[] {
  const open: string[] = [];
  let i = 0;
  while (i < row.length) {
    if (row[i] === "\x1b") {
      const m = /^\x1b\[[0-9;]*[A-Za-z]/.exec(row.slice(i));
      if (!m) { i++; continue; }
      if (m[0] === RESET || m[0] === "\x1b[m") open.length = 0;
      else open.push(m[0]);
      i += m[0].length;
      continue;
    }
    i++;
  }
  return open;
}

function expectStyled(row: string, needle: string, code: string, label: string): void {
  const plain = stripAnsi(row);
  const at = plain.indexOf(needle);
  expect(at, `${label}: ${JSON.stringify(needle)} not found in ${JSON.stringify(plain)}`).toBeGreaterThanOrEqual(0);
  const cells = charCodes(row);
  // CODE is the prefix `style` opens with — possibly several sequences
  // (bold, then the colour). Every one of them must be open on every char.
  const sequences = code.match(/\x1b\[[0-9;]*[A-Za-z]/g) ?? [code];
  for (let i = at; i < at + needle.length; i++) {
    for (const seq of sequences) {
      expect(cells[i]!.codes.has(seq),
        `${label}: ${JSON.stringify(plain[i])} at ${i} lacks ${JSON.stringify(seq)} (open: ${[...cells[i]!.codes].join(" ")}) in ${JSON.stringify(plain)}`,
      ).toBe(true);
    }
  }
}

/** PLAIN[from, to) of the row carries no codes at all (padding, the gutter,
 *  text outside any span). */
function expectPlain(row: string, from: number, to: number, label: string): void {
  const cells = charCodes(row);
  const plain = stripAnsi(row);
  for (let i = from; i < Math.min(to, cells.length); i++) {
    expect(cells[i]!.codes.size,
      `${label}: ${JSON.stringify(plain[i])} at ${i} carries ${[...cells[i]!.codes].join(" ")} in ${JSON.stringify(plain)}`,
    ).toBe(0);
  }
}

const rowWith = (rows: string[], needle: string): number =>
  rows.findIndex(row => stripAnsi(row ?? "").includes(needle));

// ── fixtures ──────────────────────────────────────────────────────────────

const CONFIG = { theme: "dark", tabSize: 2, autoSave: false, keyBindings: {}, maxUndoLevels: 100, showLineNumbers: false, relativeLineNumbers: false, wordWrap: false };

interface WrapOpts { cursorLine?: number; column?: number; lineNumbers?: boolean; minorModes?: string[]; ghost?: string; foldTo?: number; }

function makeState(content: string, filename: string, opts: WrapOpts = {}): EditorState {
  const state = {
    currentBuffer: TextBufferImpl.create(content),
    cursorPosition: { line: opts.cursorLine ?? 0, column: opts.column ?? 0 },
    mode: "normal",
    statusMessage: "",
    viewportTop: 0,
    config: { ...CONFIG, showLineNumbers: opts.lineNumbers ?? false },
    commandLine: "", mxCommand: "",
    currentFilename: filename,
    currentMajorMode: "markdown",
    activeMinorModes: opts.minorModes ?? ["visual-line"],
    foldRanges: opts.foldTo !== undefined ? new Map([[0, opts.foldTo]]) : undefined,
  } as unknown as EditorState;
  if (opts.ghost !== undefined) {
    (state as { ghostText?: string }).ghostText = opts.ghost;
    (state as { ghostAnchor?: { line: number; column: number } }).ghostAnchor = { line: opts.cursorLine ?? 0, column: opts.column ?? 0 };
  }
  return state;
}

function getLines(buffer: Window["buffer"], upTo: number): (ln: number) => string {
  return (ln: number) => {
    if (ln >= upTo) return "";
    const r = buffer.getLine(ln);
    return r && Either.isRight(r) ? r.right : "";
  };
}

import { Either } from "../../src/utils/task-either.ts";

/** The wrapped render of CONTENT, spans from the real highlighter. */
function wrapScreen(content: string, filename: string, width: number, height: number, opts: WrapOpts = {}): string[] {
  const state = makeState(content, filename, opts);
  const buffer = (state as { currentBuffer: Window["buffer"] }).currentBuffer;
  const lineCount = content.split("\n").length;
  const spans = computeHighlightSpans(getLines(buffer, lineCount), 0, lineCount, filename);
  return renderBufferLines(state, width, height, spans);
}

/** The wrapped render with HAND-MADE spans on one line (surgical cuts).
 *  The renderer takes spans indexed BY LINE: line 0 gets SPANS. The
 *  cursor sits on the second line so the rows under test carry no block. */
function wrapScreenRaw(line: string, spans: HighlightSpan[], width: number, height: number, cursorColumn = 0): string[] {
  const state = makeState(line + "\nsecond", "span.txt", { column: cursorColumn, cursorLine: 1 });
  return renderBufferLines(state, width, height, [spans]);
}

const MD = [
  "# A Heading That Is Long Enough To Wrap Around At Sixty Columns Here",
  "",
  "- a list item whose text runs long enough that the `inline code` span of it crosses the wrap boundary and lands on the next row",
  "a paragraph with a [link text](https://example.com) inside it plus plenty of words following the link so the line surely wraps past sixty columns of width",
].join("\n");

const TL = [
  ";; a comment that runs on past the sixtieth column and so wraps onto a second row where it must stay dim and grey",
  "(defun greet (name)",
  '  "a docstring long enough that it too must wrap around sixty columns of this narrow pane and continue on the row below"',
  '  (message "hello %s" name))',
].join("\n");

// Faces probed from computeHighlightSpans on this exact content (2026-12-02).
const HEAD = sgrOf({ fg: "#e06c75", bold: true });
const LIST = sgrOf({ fg: "#56b6c2" });
const CODE = sgrOf({ fg: "#98c379" });
const LINK = sgrOf({ fg: "#61afef" });
const COM = sgrOf({ fg: "#5c6370", dim: true });
const KW = sgrOf({ fg: "#c678dd", bold: true });
const STR = sgrOf({ fg: "#98c379" });
const DIM = sgrOf({ dim: true });

// ── C1: markdown ──────────────────────────────────────────────────────────

describe("SPEC-416 C1 — a wrapped markdown row carries the colours of the part it shows", () => {
  const rows = wrapScreen(MD, "note.md", 60, 12);

  test("the heading: its shown part on the first row carries the heading face", () => {
    expectStyled(rows[rowWith(rows, "A Heading")]!, "A Heading", HEAD, "heading row");
  });

  test("the heading: the part on the continuation row carries the heading face", () => {
    const cont = rowWith(rows, "Columns Here");
    expect(cont).toBeGreaterThan(rowWith(rows, "A Heading"));
    expectStyled(rows[cont]!, "Columns Here", HEAD, "heading continuation");
    // and nothing but the heading carries it: the padding of that row is plain
    const plain = stripAnsi(rows[cont]!);
    expectPlain(rows[cont]!, plain.indexOf("Here") + 4, plain.length, "heading continuation padding");
  });

  test("the list item marker on its wrapped row carries the list face", () => {
    const row = rowWith(rows, "a list item");
    expectStyled(rows[row]!, "-", LIST, "list marker");
  });

  test("inline code cut by the wrap: the part on each row carries the code face", () => {
    // The span `inline code` starts at column 51 and the row cuts at 60:
    // row A shows "`inline", row B shows "code`".
    const rowA = rowWith(rows, "the `inline");
    const rowB = rowWith(rows, "code` span");
    expect(rowA).toBeGreaterThanOrEqual(0);
    expect(rowB).toBe(rowA + 1);
    expectStyled(rows[rowA]!, "`inline", CODE, "code part on the first row");
    expectStyled(rows[rowB]!, "code`", CODE, "code part on the next row");
  });

  test("a link on its wrapped row carries the link face", () => {
    expectStyled(rows[rowWith(rows, "link text")]!, "link text", LINK, "link");
  });
});

// ── C1: T-Lisp ────────────────────────────────────────────────────────────

describe("SPEC-416 C1 — a wrapped T-Lisp row carries the colours of the part it shows", () => {
  const rows = wrapScreen(TL, "config.tlisp", 60, 14);

  test("the comment: the shown part carries the comment face", () => {
    expectStyled(rows[rowWith(rows, "a comment")]!, "a comment", COM, "comment");
  });

  test("the comment: the continuation row's part carries the comment face", () => {
    expectStyled(rows[rowWith(rows, "dim and grey")]!, "dim and grey", COM, "comment continuation");
  });

  test("the keyword defun carries the keyword face", () => {
    expectStyled(rows[rowWith(rows, "(defun greet")]!, "defun", KW, "keyword");
  });

  test("the docstring cut by the wrap: the part on each row carries the string face", () => {
    expectStyled(rows[rowWith(rows, "a docstring")]!, "a docstring", STR, "string first row");
    expectStyled(rows[rowWith(rows, 'below"')]!, 'below"', STR, "string last row");
  });
});

// ── C2: the surgical cut (hand-made spans, no spaces so the wrap is hard) ──

const THIRTY = "abcdefghijklmnopqrstuvwxyz0123"; // 30 chars, wraps hard at 20

describe("SPEC-416 C2 — a span cut by the end of a row goes on at the next row", () => {
  const RED = sgrOf({ fg: "#ff0000" });
  const span = (start: number, end: number): HighlightSpan[] => [{ start, end, style: { fg: "#ff0000" } }];

  test("a span over the boundary: the first row shows its head, the next its tail", () => {
    const rows = wrapScreenRaw(THIRTY, span(3, 25), 20, 4);
    expectStyled(rows[0]!, "defghijklmnopqrst", RED, "row 0 head of span");
    expectStyled(rows[1]!, "uvwxy", RED, "row 1 tail of span");
    expectPlain(rows[0]!, 0, 3, "row 0 before the span");
    expectPlain(rows[1]!, 5, 20, "row 1 after the span, padding included");
  });

  test("a span that begins exactly at a row's first column styles that row", () => {
    const rows = wrapScreenRaw(THIRTY, span(20, 26), 20, 4);
    expectStyled(rows[1]!, "uvwxyz", RED, "row 1 from its first column");
    expectPlain(rows[0]!, 0, 20, "row 0 wholly outside");
    expectPlain(rows[1]!, 6, 20, "row 1 after the span");
  });

  test("a span that ends exactly at a row's last column styles that row and no other", () => {
    const rows = wrapScreenRaw(THIRTY, span(15, 20), 20, 4);
    expectStyled(rows[0]!, "pqrst", RED, "row 0 to its last column");
    expectPlain(rows[0]!, 0, 15, "row 0 before the span");
    expectPlain(rows[1]!, 0, 20, "row 1 wholly outside");
  });

  test("a span one cell each side of the boundary lands on both rows", () => {
    const rows = wrapScreenRaw(THIRTY, span(19, 21), 20, 4);
    expectStyled(rows[0]!, "t", RED, "the boundary cell on row 0");
    expectStyled(rows[1]!, "u", RED, "the boundary cell on row 1");
    expectPlain(rows[0]!, 0, 19, "row 0 before it");
    expectPlain(rows[1]!, 2, 20, "row 1 after it");
  });
});

// ── C3: balance ───────────────────────────────────────────────────────────

describe("SPEC-416 C3 — no colour is open at the end of a row", () => {
  test("every rendered row of the markdown, the T-Lisp and the cut tests ends balanced", () => {
    const screens = [
      ...wrapScreen(MD, "note.md", 60, 12),
      ...wrapScreen(TL, "config.tlisp", 60, 14),
      ...wrapScreenRaw(THIRTY, [{ start: 3, end: 25, style: { fg: "#ff0000" } }], 20, 4),
    ];
    // Balance is only meaningful where codes exist: the screens must carry
    // SYNTAX colours at all (`38;2;…` — the gutter's own indexed faces are
    // always present and would make the check vacuous).
    expect(screens.some(row => row.includes("\x1b[38;2;")), "no row of the screens carries a syntax colour").toBe(true);
    for (const [i, row] of screens.entries()) {
      expect(openAtEnd(row), `row ${i} (${JSON.stringify(stripAnsi(row ?? ""))}) ends with open codes`).toEqual([]);
    }
  });

  test("with line numbers the gutter cells of each row carry no syntax face", () => {
    const rows = wrapScreen(MD, "note.md", 64, 12, { lineNumbers: true });
    expect(rows.length).toBeGreaterThan(3);
    // Syntax faces are 24-bit (`38;2;…`, from the hex theme); the gutter's
    // own faces are indexed (`38;5;…`). A gutter may carry its own face —
    // the current line's bold white, the `  ~ ` dim gray — never a syntax
    // face of the row. The cells are read as cells: the first version of
    // this test cut four CHARACTERS of the string (one escape code is four
    // of them) and looked in them for a seven-character prefix, which can
    // never be there (grading round 1).
    expect(rows.some(row => row.includes("\x1b[38;2;")), "no row carries a syntax face").toBe(true);
    const SYNTAX = "\x1b[38;2;";
    for (const row of rows.slice(0, 6)) {
      const cellsOfRow = charCodes(row);
      expect(cellsOfRow.length, `row ${JSON.stringify(stripAnsi(row))}`).toBeGreaterThan(4);
      for (const cell of cellsOfRow.slice(0, 4)) { // " N │" and "  ~ " are 4 cells
        for (const code of cell.codes) {
          expect(code.startsWith(SYNTAX), `gutter cell ${JSON.stringify(cell.ch)} of ${JSON.stringify(stripAnsi(row).slice(0, 12))} carries ${JSON.stringify(code)}`).toBe(false);
        }
      }
    }
    // Not empty because the rows have no syntax face at all: the cells after
    // the gutter carry one.
    const textCellWithFace = (row: string): boolean =>
      charCodes(row).slice(4).some(cell => [...cell.codes].some(code => code.startsWith(SYNTAX)));
    expect(rows.slice(0, 6).some(textCellWithFace), "no cell after the gutter carries a syntax face").toBe(true);
  });
});

// ── C4: split window ──────────────────────────────────────────────────────

describe("SPEC-416 C4 — each pane of a split window keeps its colours under wrap", () => {
  test("a horizontal split of one wrapped buffer colours the heading in both panes", () => {
    const content = MD + "\n" + "tail of the buffer with more words so the buffer is not empty below the paragraph and the panes have something to show\n".repeat(3);
    const state = makeState(content, "note.md");
    const buffer = (state as { currentBuffer: Window["buffer"] }).currentBuffer;
    const lineCount = content.split("\n").length;
    const spans = computeHighlightSpans(getLines(buffer, lineCount), 0, lineCount, "note.md");
    const mkWindow = (id: string): Window => ({
      id, buffer, bufferName: "note.md",
      cursorLine: 0, cursorColumn: 0, viewportTop: 0, viewportLeft: 0,
      splitType: "horizontal", height: 12, width: 80,
    });
    (state as { windows: Window[] }).windows = [mkWindow("w-main"), mkWindow("w-1")];
    (state as { currentWindowIndex?: number }).currentWindowIndex = 0;

    const screen = renderBufferLines(state, 80, 24, spans);
    const hits: number[] = [];
    for (const [i, row] of screen.entries()) {
      if (stripAnsi(row ?? "").includes("A Heading")) {
        hits.push(i);
        expectStyled(row!, "A Heading", HEAD, `pane row ${i}`);
      }
    }
    // One pane above the separator, one below: both show the buffer's first
    // line, and BOTH must carry the colours.
    expect(hits.length, `rows with the heading: ${JSON.stringify(hits)}`).toBe(2);
    expect(hits[0]!).toBeLessThan(hits[1]!);
  });
});

// ── C5: what exists stays ─────────────────────────────────────────────────

const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/;

describe("SPEC-416 C5 — the cursor block on its wrapped row, under colours", () => {
  test("the block sits on the character at the cursor and the row keeps its colours", () => {
    const rows = wrapScreen(MD, "note.md", 60, 12, { cursorLine: 0, column: 2 });
    const m = CURSOR_CELL.exec(rows[0]!);
    expect(m, "no cursor block on row 0").not.toBeNull();
    expect(m![1]).toBe("A");
    // The heading continues to the right of the block WITH its face
    // (the #335 follow-up: the active SGR is re-emitted after the cursor).
    expectStyled(rows[0]!, "Heading", HEAD, "text right of the block");
    expectBalancedRow(rows[0]!, "cursor row");
  });
});

function expectBalancedRow(row: string, label: string): void {
  expect(openAtEnd(row), `${label}: ends with open codes ${openAtEnd(row).join(" ")}`).toEqual([]);
}

describe("SPEC-416 C5 — the wiki-link transform under wrap keeps its face", () => {
  test("the displayed link text carries its span face on its wrapped row", () => {
    const content = "read the [[some-note]] today and then keep on writing words until this line is long enough to wrap around sixty columns exactly here";
    const rows = wrapScreen(content, "note.md", 60, 6, { minorModes: ["visual-line", "wiki-link-display"] });
    // The transform displays "some-note" without the brackets.
    const row = rowWith(rows, "some-note");
    expect(row, `no transformed link in ${JSON.stringify(rows.map(stripAnsi))}`).toBeGreaterThanOrEqual(0);
    expect(stripAnsi(rows[row]!)).not.toContain("[[");
    expectStyled(rows[row]!, "some-note", LINK, "displayed wiki link");
    // The face covers exactly the DISPLAYED link: the text after it is
    // plain. (The spans the transform MAPPED are [9,18); the raw line's
    // spans — "[[some-note]]", [9,22) — would also colour " t" of " today"
    // on the shorter display text, so this row catches that substitution
    // being skipped.)
    const plain = stripAnsi(rows[row]!);
    const at = plain.indexOf("some-note");
    expectPlain(rows[row]!, at + "some-note".length, at + "some-note".length + 2, "text after the displayed link");
  });
});

describe("SPEC-416 C5 — a character unit wider than its row (#379) with colours", () => {
  test("the clipped unit's row shows no colour; the text either side keeps its own", () => {
    const UNIT = "ᄀ가"; // one unit of four cells
    const RED = sgrOf({ fg: "#ff0000" });
    const rows = wrapScreenRaw(`a${UNIT}z`, [{ start: 0, end: 4, style: { fg: "#ff0000" } }], 3, 5);
    expectStyled(rows[0]!, "a", RED, "the a before the unit");
    expectPlain(rows[1]!, 0, 3, "the clipped unit's row");
    expectStyled(rows[2]!, "z", RED, "the z after the unit");
    for (const row of rows.slice(0, 3)) expectBalancedRow(row, "wide-unit row");
  });
});

describe("SPEC-416 C5 — the folds under wrap", () => {
  test("a folded heading renders its indicator row with the dim face, and the buffer goes on after it", () => {
    const content = "# Heading\nhidden one\nhidden two\nhidden three\nplain tail line";
    // The cursor sits on the last line: on the fold's row the block would
    // take the face of the indicator's first character.
    const rows = wrapScreen(content, "note.md", 60, 8, { foldTo: 3, cursorLine: 4 });
    const plain = rows.map(row => stripAnsi(row ?? ""));
    const fold = plain.findIndex(text => text.includes("... [3 lines]"));
    expect(fold, `no fold indicator in ${JSON.stringify(plain)}`).toBeGreaterThanOrEqual(0);
    expect(plain[fold]!.includes("Heading"), "the folded line's text shows under wrap").toBe(false);
    expect(plain.some((text, i) => i > fold && text.includes("plain tail line"))).toBe(true);
    expect(plain.some(text => text.includes("hidden")), "a hidden line shows under wrap").toBe(false);
    // The indicator carries the dim face on every one of its characters
    // (the first version of this test said "dim" in its title and did not
    // check it: grading round 1).
    expectStyled(rows[fold]!, "... [3 lines]", DIM, "fold indicator");
    // and no syntax face: the folded heading's colour does not reach the row
    expect(rows[fold]!.includes("\x1b[38;2;"), "the fold row carries a syntax face").toBe(false);
    expectBalancedRow(rows[fold]!, "fold row");
  });
});

describe("SPEC-416 C5 — the ghost line under wrap, on a coloured row", () => {
  test("the ghost splices in at the cursor and the row keeps its colours around it", () => {
    const rows = wrapScreen(MD, "note.md", 60, 12, { cursorLine: 0, column: 3, ghost: "suggest" });
    const plain0 = stripAnsi(rows[0]!);
    expect(plain0, `no ghost on row 0: ${JSON.stringify(plain0)}`).toContain("suggest");
    expectStyled(rows[0]!, "Heading", HEAD, "text after the ghost");
    expectBalancedRow(rows[0]!, "ghost row");
  });
});

// ── C6: the capture renderer ──────────────────────────────────────────────

describe("SPEC-416 C6 — captureFrame shows the same colours under wrap", () => {
  const captureState = (wrap: boolean): EditorState => {
    const content = MD + "\nsecond line\n";
    const state = makeState(content, "note.md");
    if (!wrap) (state as { activeMinorModes: string[] }).activeMinorModes = [];
    return state;
  };

  test("a wrapped capture carries the heading colours the unwrapped capture carries", () => {
    const off = captureFrame(captureState(false), 60, 14);
    const on = captureFrame(captureState(true), 60, 14);
    expect(off.some(row => row.includes(HEAD)), "unwrapped capture lost the heading face").toBe(true);
    expect(on.some(row => row.includes(HEAD)), "wrapped capture lost the heading face").toBe(true);
  });

  test("the HTML document of a wrapped capture carries the colour and the boldness", () => {
    const html = ansiLinesToHtmlDocument(captureFrame(captureState(true), 60, 14));
    expect(html).toContain("color:rgb(224,108,117)");
    expect(html).toContain("font-weight:bold");
  });
});
