/**
 * @file ansi-cells.ts
 * @description The cells of a row of ANSI for a test of what a renderer draws: a row as runs of
 * text, each with the SGR codes in force when it begins (SPEC-423). The same reader as
 * `test/unit/faces.test.ts` keeps to itself.
 */

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const UNDERLINE = "\x1b[4m";

/** One run of a row: its text and the codes that open it. */
interface Run { text: string; codes: string[] }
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
      else if (p === "22") open = open.filter((c) => c !== BOLD && c !== DIM);
      else if (p === "24") open = open.filter((c) => c !== UNDERLINE);
      else if (p === "38" || p === "48") { open.push(`\x1b[${params.slice(i, i + 5).join(";")}m`); i += 4; }
      else open.push(`\x1b[${p}m`);
    }
  }
  text += row.slice(last);
  if (text) out.push({ text, codes: [...open] });
  return out;
}
/** The codes in force on the CELL-th cell of a row (cells counted on the text only). */
export const codesAt = (row: string, cell: number): string[] => {
  let n = 0;
  for (const r of runs(row)) {
    if (cell < n + r.text.length) return r.codes;
    n += r.text.length;
  }
  throw new Error(`no cell ${cell} on the row: ${JSON.stringify(row)}`);
};
export const plainText = (row: string): string => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
