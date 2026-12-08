/**
 * @file terminal-screen.ts
 * @description Read the screen of a terminal as text: a row of ANSI as its runs and as its cells, and a
 * frame of a terminal client's output as cells. Shared by the tests that read a real client in a
 * pseudo-terminal (SPEC-422 moved the functions here for #431; the bodies are those of SPEC-422).
 */

/** One run of a row: its text and the codes that open it. */
export interface Run { text: string; codes: string[] }
/** A row of ANSI as its runs of text, each with the SGR codes in force when it begins. */
export function runs(row: string): Run[] {
  const out: Run[] = [];
  let open: string[] = [];
  let text = "";
  let last = 0;
  for (const m of row.matchAll(/\x1b\[([0-9;]*)m|\x1b\[[0-9;]*[A-Za-z]/g)) {
    text += row.slice(last, m.index);
    last = m.index! + m[0]!.length;
    const code = m[0]!;
    if (!code.endsWith("m")) continue;
    if (text) { out.push({ text, codes: [...open] }); text = ""; }
    const params = code.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
    for (let i = 0; i < params.length; i++) {
      const p = params[i]!;
      if (p === "0") open = [];
      else if (p === "22") open = open.filter((c) => !c.startsWith("\x1b[1m") && !c.startsWith("\x1b[2m"));
      else if (p === "24") open = open.filter((c) => !c.startsWith("\x1b[4m"));
      else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
      else open.push(`\x1b[${p}m`);
    }
  }
  text += row.slice(last);
  if (text) out.push({ text, codes: [...open] });
  return out;
}
export const plainText = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
/** The cells of a row: one a character, each with the codes in force on it. */
export type Cell = { text: string; codes: string[] };
export const cells = (row: string): Cell[] => runs(row).flatMap((r) => [...r.text].map((ch) => ({ text: ch, codes: r.codes })));
export const has = (cell: Cell | undefined, code: string): boolean => cell?.codes.includes(code) ?? false;
export const colour = (cell: Cell | undefined): boolean => (cell?.codes ?? []).some((c) => c.startsWith("\x1b[38;"));

/** One frame of the client's output as a terminal shows it: every cell with the codes in force on it. */
export function screenCells(rawFrame: string): Cell[][] {
  const rows: Cell[][] = [];
  let row = 0;
  let col = 0;
  let open: string[] = [];
  for (const token of rawFrame.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[[0-9;]*m|\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]+/g)) {
    if (token[1] !== undefined) {
      row = Number(token[1]) - 1;
      col = Number(token[2]) - 1;
    } else if (token[0]!.startsWith("\x1b")) {
      if (token[0]!.endsWith("m")) {
        const params = token[0]!.slice(2, -1).split(";").map((n) => (n === "" ? "0" : n));
        for (let i = 0; i < params.length; i++) {
          const p = params[i]!;
          if (p === "0") open = [];
          else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
          else open.push(`\x1b[${p}m`);
        }
      } else if (token[0] === "\x1b[K") {
        const cellsRow = (rows[row] ??= []);
        cellsRow.length = Math.min(cellsRow.length, col);
      }
    } else {
      const cellsRow = (rows[row] ??= []);
      for (const ch of token[0]!) cellsRow[col++] = { text: ch, codes: [...open] };
    }
  }
  return rows;
}
