/**
 * @file row-defects.ts
 * @description The checks of the render family (#379) on a rendered screen.
 *
 * They live apart from the acceptance matrix (test/unit/render-wide-ansi.test.ts)
 * so that they can be tested themselves — with deliberately broken screens
 * (test/unit/render-checks.test.ts).
 *
 * The families: A = a broken escape sequence, cursor cell or text;
 * B = a row longer than the content width; C = a row shorter.
 *
 * THE LEAD'S FOUR CHECKS (D1 to D4), as probed, are kept as they were
 * (`leadChecksOnly`): the lead's counts stay comparable. The ACCEPTANCE
 * checks add to them:
 *   D2  every escape sequence complete, and one the renderer writes;
 *   D3  exactly one cursor block, at the row and cell the cursor's column
 *       names, holding the whole character unit that is there;
 *   D4  every row but the status line exactly the width, `~` rows included;
 *   D6  no combining mark apart from its base, anywhere in a row;
 *   D7  the rows of the cursor's line show the line the buffer holds.
 *
 * The expected cursor and text are computed HERE, from the line and the
 * column alone (Intl.Segmenter and Bun.stringWidth), not with the
 * renderer's own cursor function — a check must not trust what it checks.
 *
 *   D8  with line numbers, every row shows a gutter of the width the buffer's
 *       numbers make; the cursor's line shows exactly its own (` N │` on its
 *       first row, `  ~ ` on a wrapped one). The expectation says which: the
 *       gutter is never read off the row that is being checked.
 *
 * WHAT THESE CHECKS DO NOT MODEL:
 *   - the number on a row that is not the cursor's line, relative line
 *     numbers, fold markers (only their presence is looked at);
 *   - a row cut with dots (a line longer than its row without wrap): it is
 *     reported as not showing the line. The matrix has no such row; the
 *     split-window test covers it with its own assertion;
 *   - a column PAST the end of the line (the editor never holds one): every
 *     blank between the line's end and the column's own cell is accepted.
 */

export type Family = "A" | "B" | "C";
export interface Defect { family: Family; kind: string; row: number; text: string; }

export const stripAnsi = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
export const showEsc = (row: string): string => JSON.stringify(row.replace(/\x1b/g, "ESC"));
const cells = (text: string): number => Bun.stringWidth(text);

/** The block cursor as the dark theme paints it: its face, the cell, then the reset. */
export const CURSOR_CELL = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/g;
/** The same, for one lookup (a global pattern keeps its place between calls). */
const ONE_BLOCK = /\x1b\[38;5;16m\x1b\[48;5;231m([\s\S]*?)\x1b\[0m/;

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
export function scanRow(row: string, r: number, rowCount: number, width: number, leadChecksOnly: boolean): Defect[] {
  const out: Defect[] = [];
  const add = (family: Family, kind: string): void => {
    out.push({ family, kind: `${kind} (row ${r})`, row: r, text: showEsc(row.slice(0, 110)) });
  };
  if (/(^|[^\x1b])\[[0-9;]+m/.test(row)) add("A", "D1 a colour code is printed as text");
  if (leadChecksOnly && /\x1b[^\[\]]/.test(row)) add("A", "D2 an ESC that starts no sequence");
  for (const m of row.matchAll(CURSOR_CELL)) {
    if (m[1]!.includes("\x1b") || m[1] === "") add("A", "D3 the cursor cell holds no character or an ESC");
    if (leadChecksOnly) continue;
    if (startsWithMark(m[1]!)) add("A", "D6 the cursor cell holds a combining mark apart from its base");
    if (startsWithMark(row.slice(m.index + m[0].length))) add("A", "D6 a combining mark follows the cursor cell, apart from its base");
  }
  if (!leadChecksOnly && hasLoneSurrogate(row)) add("A", "D5 a surrogate pair is cut");
  const w = cells(stripAnsi(row));
  // The lead's check leaves `~` rows out; the acceptance check measures them
  // too (scanScreen).
  if (r < rowCount - 1 && w !== width && !row.includes("~")) {
    add(w > width ? "B" : "C", `D4 the row is ${w} cells, not ${width}`);
  }
  return out;
}

// ── the acceptance checks ──────────────────────────────────────────────────

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MARK = /^\p{M}/u;

/** An escape sequence that is complete and one a row of this renderer can hold:
 *  an SGR code (the renderer writes those), or a title sequence (OSC) ended by
 *  BEL or by ESC \. Anything else after an ESC — a lone ESC, a CSI that ends
 *  in a letter the renderer never writes (what a cut colour code followed by
 *  text looks like), an OSC without its end — is broken. */
/** `incomplete` when an escape sequence is not complete; `alien` when it is complete but not one the renderer writes. */
function brokenEscape(row: string): "incomplete" | "alien" | undefined {
  for (let i = row.indexOf("\x1b"); i !== -1; i = row.indexOf("\x1b", i + 1)) {
    const good = /^\x1b(?:\[[0-9;]*m|\][\x20-\x7e]*?(?:\x07|\x1b\\))/.exec(row.slice(i, i + 400));
    if (good) { i += good[0].length - 1; continue; }
    // Complete, but not an SGR or an OSC: where does it end?
    const csi = /^\x1b\[[0-9;]*[ -/]*[@-~]/.exec(row.slice(i, i + 400));
    const osc = /^\x1b\][\s\S]*?(?:\x07|\x1b\\)/.exec(row.slice(i));
    if (csi || osc) return "alien";
    return "incomplete";
  }
  return undefined;
}

/** What a screen is supposed to show — taken from the FIXTURE, never read
 *  off the screen: the buffer line the cursor is on, the cursor's column in
 *  it, the ghost text spliced at the cursor (if any), and the gutter (none,
 *  or its width in cells and the number of the cursor's line).
 *  The cursor is on the screen's first line.
 *  A gutter's width follows the buffer's number of lines (gutter.ts): three
 *  cells for a number of up to two digits, one more per digit, and one for
 *  the separator. */
export interface ScreenExpectation {
  line: string;
  column: number;
  ghost?: string;
  gutter?: { width: number; lineNumber: number };
}

/** The gutter a row shows, if any: ` N │` (a numbered line), `  ~ ` (the
 *  continuation of a wrapped line, an empty line), or a fold marker. */
const GUTTER_SHAPE = /^(\s*\d+\s│|\s*~\s|\s*[▶▼]\s*│)/;
const gutterShown = (plain: string): string | undefined => GUTTER_SHAPE.exec(plain)?.[0];

/** The longest start of CONTENT that is also a start of TEXT (the line's
 *  remaining text), ending at the end of a unit of TEXT. */
function commonStart(content: string, text: string): number {
  let n = 0;
  while (n < content.length && n < text.length && content[n] === text[n]) n++;
  let end = 0;
  for (const part of segmenter.segment(text)) {
    const next = end + part.segment.length;
    if (next > n) break;
    end = next;
  }
  return end;
}

/** The gutter the row R of the cursor's line must show, exactly. */
function expectedGutterOf(expect: ScreenExpectation, r: number): string | undefined {
  if (!expect.gutter) return undefined;
  const { width, lineNumber } = expect.gutter;
  return r === 0 ? `${String(lineNumber).padStart(width - 2)} │` : `${" ".repeat(width - 2)}~ `;
}

interface Block { row: number; cell: number; text: string }
interface Place { row: number; local: number }

/** The character units of a line, each with the cell it starts at. */
function unitsOf(line: string): { text: string; start: number; cell: number }[] {
  const units: { text: string; start: number; cell: number }[] = [];
  let start = 0;
  for (const part of segmenter.segment(line)) {
    units.push({ text: part.segment, start, cell: units.length === 0 ? 0 : units[units.length - 1]!.cell + cells(units[units.length - 1]!.text) });
    start += part.segment.length;
  }
  return units;
}

/** The visible text of a row: no escape sequences, no ghost. */
function plainOf(row: string, ghost: boolean): string {
  const text = ghost ? row.replace(/\x1b\[2m\x1b\[3m[^\x1b]*\x1b\[0m/g, "") : row;
  return stripAnsi(text);
}

/** Everything the checks find on one screen. The last row is the status line. */
export function scanScreen(rows: string[], width: number, expect: ScreenExpectation, leadChecksOnly: boolean): Defect[] {
  const defects = rows.flatMap((row, r) => scanRow(row ?? "", r, rows.length, width, leadChecksOnly));
  if (leadChecksOnly) return defects;
  const add = (family: Family, kind: string, r: number): void => {
    defects.push({ family, kind: `${kind} (row ${r})`, row: r, text: showEsc((rows[r] ?? "").slice(0, 110)) });
  };

  // D2: every escape sequence complete, and one the renderer writes.
  // D4: every row but the status line exactly the width — `~` rows included.
  rows.forEach((row, r) => {
    const broken = brokenEscape(row ?? "");
    if (broken === "incomplete") add("A", "D2 an escape sequence that is not complete", r);
    if (broken === "alien") add("A", "D2 an escape sequence the renderer does not write", r);
    if (r < rows.length - 1 && cells(stripAnsi(row ?? "")) !== width && (row ?? "").includes("~")) {
      add(cells(stripAnsi(row ?? "")) > width ? "B" : "C", `D4 the row is ${cells(stripAnsi(row ?? ""))} cells, not ${width}`, r);
    }
    // D8: with line numbers every row but the status line shows a gutter,
    // and it is as wide as the buffer's numbers make it. (The gutter of the
    // cursor's line is compared exactly below.)
    if (expect.gutter && r < rows.length - 1) {
      const shown = gutterShown(plainOf(row ?? "", false));
      if (shown === undefined) add("A", "D8 the row shows no gutter; one is expected", r);
      else if (cells(shown) !== expect.gutter.width) add("A", `D8 the gutter of the row is ${cells(shown)} cells wide, not ${expect.gutter.width}`, r);
    }
  });

  // D7: every row of the cursor's line, from the first row on, shows a piece
  // of the line — whole units, in order — and then nothing but padding. The
  // line may end in any of its rows; an empty line is one row of padding.
  // (The ghost may push the line's tail off its row: when the row before
  //  showed no end of the line and the next row shows none of it either,
  //  the tail is taken as pushed off, only if that row drew the ghost.)
  const GHOST_STYLE = /\x1b\[2m\x1b\[3m[^\x1b]*\x1b\[0m/;
  const shownRows: string[] = [];
  const pieces: string[] = [];
  let remaining = expect.line;
  let verdict: "ok" | "defect" | "pushed off" = "ok";
  for (let r = 0; r < rows.length - 1; r++) {
    const plain = plainOf(rows[r] ?? "", !!expect.ghost);
    const ghostBefore = r > 0 && GHOST_STYLE.test(rows[r - 1] ?? "");
    const ghostCells = expect.ghost ? cells(expect.ghost) : 0;
    // D8: the gutter of this row of the cursor's line — exactly the one expected.
    const gutter = expectedGutterOf(expect, r);
    if (gutter !== undefined && !plain.startsWith(gutter)) {
      if (ghostBefore && remaining !== "") { verdict = "pushed off"; break; } // the rest went off the ghost's row
      const shown = gutterShown(plainOf(rows[r] ?? "", false));
      add("A", shown === undefined
        ? `D8 the row shows no gutter; \`${gutter}\` is expected`
        : `D8 the row shows the gutter \`${shown}\`, not \`${gutter}\``, r);
      verdict = "defect";
      break;
    }
    const content = plain.slice(gutter?.length ?? 0);
    // The ghost takes cells of its row, and as many cells of that row's tail
    // go off it while it shows (#248's design, the same without wrap). So
    // after the ghost's row the line may be short by up to the ghost's width.
    let n = commonStart(content, remaining);
    if (n === 0 && ghostBefore && remaining !== "") {
      let dropped = 0;
      let emptied = false;
      for (const part of segmenter.segment(remaining)) {
        if (dropped + cells(part.segment) > ghostCells) break;
        dropped += cells(part.segment);
        remaining = remaining.slice(part.segment.length);
        if (remaining === "") { emptied = true; break; }
        n = commonStart(content, remaining);
        if (n > 0) break;
      }
      if (emptied) { verdict = "ok"; break; }
      if (n === 0) {
        // This row is not the line's: the rest of the line went off the ghost's
        // row, and it must have fitted in the ghost's width.
        verdict = cells(remaining) <= ghostCells - dropped ? "pushed off" : "defect";
        break;
      }
    }
    const restIsBlank = content.slice(n).trim() === "";
    if (!restIsBlank && (n === 0 || expect.line === "")) {
      // Shown where the line has nothing left: on an empty line anything but
      // padding, on any line a row that is not the line's at all.
      if (r === 0) shownRows.push(content);
      verdict = "defect";
      break;
    }
    if (n === 0) {
      // Nothing of the line in this row. An empty line is one row of padding;
      // the first row of any other line is the wrong row and is named.
      if (r === 0 && expect.line !== "") shownRows.push(content);
      verdict = remaining === "" ? "ok" : ghostBefore ? "pushed off" : "defect";
      break;
    }
    shownRows.push(content);
    if (content.slice(n).trim() !== "") { verdict = "defect"; break; } // shown where the line's text ended
    pieces.push(content.slice(0, n));
    remaining = remaining.slice(n);
    if (remaining === "") { verdict = "ok"; break; }
  }
  if (remaining !== "" && verdict === "ok") {
    // The screen's rows ended with the line not shown to its end.
    verdict = GHOST_STYLE.test(rows[Math.max(0, pieces.length - 1)] ?? "") ? "pushed off" : "defect";
  }
  if (verdict === "defect") {
    // Reported, and the checks go on: a wrong row can be wrong in more ways.
    const shownText = shownRows.join("").trimEnd();
    add("A", `D7 the row shows \`${shownText.slice(0, 40)}\`, not the line \`${expect.line}\``, 0);
  }

  // D6: no combining mark apart from its base, anywhere in the line's rows —
  // a mark right after a blank. (A mark at the start of a row is not judged:
  // under wrap a row starts between units, so it cannot happen; a line may
  // begin with one on purpose.)
  shownRows.forEach((content, i) => {
    const characters = Array.from(content.trimEnd());
    for (let k = 1; k < characters.length; k++) {
      if (MARK.test(characters[k]!) && characters[k - 1] === " ") {
        add("A", "D6 a combining mark apart from its base", i);
        break;
      }
    }
  });

  // D3: the cursor — exactly one block, where the column says, holding the unit that is there.
  const blocks: Block[] = rows.flatMap((row, r) =>
    [...(row ?? "").matchAll(CURSOR_CELL)].map(m => ({ row: r, cell: cells(stripAnsi((row ?? "").slice(0, m.index))), text: m[1]! })));
  if (blocks.length === 0) { add("A", "D3 no cursor block on the screen", 0); return defects; }
  if (blocks.length > 1) { add("A", "D3 two cursor blocks on the screen", blocks[1]!.row); return defects; }
  if (pieces.length === 0) pieces.push(""); // an empty line is one row
  const block = blocks[0]!;

  const units = unitsOf(expect.line);
  const gutter = expect.gutter?.width ?? 0;
  const contentWidth = width - gutter;
  const widths = pieces.map(text => cells(text));
  const before = (i: number): number => widths.slice(0, i).reduce((sum, w) => sum + w, 0);
  /** Where a cursor at CELL of the line is drawn: its row, its cell in that row, and what the block holds. */
  const place = (cell: number): Place & { text: string } => {
    let row = widths.findIndex((w, i) => cell < before(i) + w);
    if (row === -1) row = widths.length - 1;
    let local = cell - before(row);
    const unit = units.find(u => cell >= u.cell && cell < u.cell + cells(u.text));
    let text = unit?.text ?? " ";
    if (local >= contentWidth) {
      // Rule 3: no cell left on the row — the block is on the row's last unit.
      const last = Array.from(pieces[row]!.trimEnd()).pop() ?? " ";
      local = widths[row]! - cells(last);
      text = last;
    }
    return { row, local, text };
  };
  // A column ON a character: the cell where that unit starts. A column AT
  // the end of the line: the first blank after it. A column PAST the end the
  // editor never holds (it clamps the column to the line); a matrix can build
  // one, and the two render paths answer it differently — under wrap the
  // block is at the line's end, without wrap one blank further per column.
  // The check accepts every blank from the line's end to the column's own
  // cell, and names the range.
  const onUnit = units.find(u => expect.column >= u.start && expect.column < u.start + u.text.length);
  const lineCells = cells(expect.line);
  const low = place(onUnit ? onUnit.cell : lineCells);
  const high = onUnit ? low : place(lineCells + Math.max(0, expect.column - expect.line.length));

  // THE GHOST (the renderer's rule, kept): on the cursor's row, before the
  // cursor's unit, cut to the cells that are free beside it, in whole units;
  // not drawn when its first unit does not fit. It is computed here from the
  // expectation, for each place the cursor may have — never read off the row.
  const ghostBeside = (p: Place & { text: string }): string => {
    if (!expect.ghost) return "";
    const room = contentWidth - p.local - (p.text.trim() === "" ? 1 : cells(p.text));
    let ghost = "";
    if (room < 1) return ghost;
    for (const part of segmenter.segment(expect.ghost)) {
      if (cells(ghost + part.segment) > room) break;
      ghost += part.segment;
    }
    return ghost;
  };
  // Every place the cursor may be drawn at, with the ghost that belongs to it.
  const candidates: (Place & { text: string; ghost: string })[] = [];
  const from = low.row === high.row ? Math.min(low.local, high.local) : low.local;
  const to = low.row === high.row ? Math.max(low.local, high.local) : low.local;
  for (let local = from; local <= to; local++) candidates.push({ ...low, local, ghost: ghostBeside({ ...low, local }) });
  if (low.row !== high.row) candidates.push({ ...high, ghost: ghostBeside(high) });
  const name = (p: Place & { ghost: string }): string => `row ${p.row} cell ${gutter + cells(p.ghost) + p.local}`;

  // D9: the ghost text — the one expected, where it belongs, once; none when
  // none is expected.
  const shownGhosts = rows.flatMap((row, r) =>
    [...(row ?? "").matchAll(/\x1b\[2m\x1b\[3m([^\x1b]*)\x1b\[0m/g)].map(m => ({ row: r, cell: cells(stripAnsi((row ?? "").slice(0, m.index))), text: m[1]! })));
  const shownText = shownGhosts.map(g => g.text).join("");

  // D3: the cursor. A place matches when the block is where that place puts
  // it, ghost included; the ghost's TEXT decides which matching place it is.
  const placed = candidates.filter(p => block.row === p.row && block.cell === gutter + cells(p.ghost) + p.local);
  const reference = placed.find(p => p.ghost === shownText)
    ?? placed.find(p => cells(p.ghost) === cells(shownText) && shownGhosts.length < 2)
    ?? placed[0]
    ?? candidates[0]!;
  const expected = candidates.length === 1 ? name(candidates[0]!)
    : `${name(candidates[0]!)}, or anywhere up to ${name(candidates[candidates.length - 1]!)}`;
  if (placed.length === 0) add("A", `D3 the cursor block is at row ${block.row} cell ${block.cell}, not ${expected}`, block.row);
  else if (block.text !== reference.text) add("A", `D3 the cursor block holds \`${block.text}\`, not \`${reference.text}\``, block.row);

  if (!expect.ghost) {
    if (shownGhosts.length > 0) add("A", "D9 a ghost is shown; none is expected", shownGhosts[0]!.row);
  } else if (shownGhosts.length > 1) {
    add("A", shownGhosts.length === 2 ? "D9 the ghost is shown twice" : `D9 the ghost is shown ${shownGhosts.length} times`, shownGhosts[1]!.row);
  } else if (shownText !== reference.ghost) {
    if (shownGhosts.length === 0) add("A", `D9 no ghost is shown; \`${reference.ghost}\` is expected`, reference.row);
    else add("A", reference.ghost === ""
      ? `D9 a ghost is shown (\`${shownText}\`), where nothing fits beside the cursor`
      : `D9 the ghost shown is \`${shownText}\`, not \`${reference.ghost}\``, shownGhosts[0]!.row);
  } else if (shownGhosts.length === 1 && (shownGhosts[0]!.row !== reference.row || shownGhosts[0]!.cell !== gutter + reference.local)) {
    add("A", `D9 the ghost is at row ${shownGhosts[0]!.row} cell ${shownGhosts[0]!.cell}, not row ${reference.row} cell ${gutter + reference.local}`, shownGhosts[0]!.row);
  }
  return defects;
}

/** The cursor of a column of a line when its row has room: the character
 *  unit the column is in, at the cell where that unit starts — or, at or past
 *  the end of the line, the first blank after it and one further per column. */
export function cursorOf(line: string, column: number): { text: string; cell: number } {
  const units = unitsOf(line);
  const unit = units.find(u => column >= u.start && column < u.start + u.text.length);
  if (unit) return { text: unit.text, cell: unit.cell };
  return { text: " ", cell: cells(line) + Math.max(0, column - line.length) };
}

/** For one lookup: is the pattern in the row, and what does it hold? */
export function blockIn(row: string): string | undefined {
  return ONE_BLOCK.exec(row)?.[1];
}
