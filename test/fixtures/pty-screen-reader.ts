/**
 * @file pty-screen-reader.ts
 * @description What a terminal SHOWS for one frame of the TUI client's output. Moved unchanged
 * from reconnect-tui.test.ts (#411 piece 3 needs the same reader for its proof); there is ONE
 * screen reader — a test that reads a client's screen imports it from here.
 */

/** What a terminal SHOWS for one frame of the client's output: every row, as it was left.
 *  The output is replayed the way a terminal takes it — a cursor position moves, styling
 *  draws nothing, text lands where the cursor is, erase-to-end-of-line erases — so a row
 *  drawn and then drawn over shows only what covered it. (The output with its escapes
 *  merely stripped shows both, and so cannot tell a banner ON the command line from a
 *  banner merely written after it.) */
export function screenOf(rawFrame: string): string[] {
  const rows: string[][] = [];
  let row = 0;
  let col = 0;
  for (const token of rawFrame.matchAll(/\x1b\[(\d+);(\d+)H|\x1b\[[0-9;?]*[A-Za-z]|[^\x1b]+/g)) {
    if (token[1] !== undefined) {
      row = Number(token[1]) - 1;
      col = Number(token[2]) - 1;
    } else if (token[0] === "\x1b[K") {
      const cells = (rows[row] ??= []);
      cells.length = Math.min(cells.length, col);
    } else if (!token[0].startsWith("\x1b")) {
      const cells = (rows[row] ??= []);
      for (const ch of token[0]) cells[col++] = ch;
    }
  }
  return rows.map((cells) => cells.map((c) => c ?? " ").join("").trimEnd());
}
