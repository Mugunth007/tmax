/**
 * @file help-pages-429.ts
 * @description The one delta of #429 (SPEC-429) in the pages that the tests of #424, #425 and #428 compare
 * with the record of `main` (`test/fixtures/help-424/pages-of-main.json`,
 * `test/fixtures/help-428/pages-of-main.json`): the page of the current mode shows the first line of the
 * docstring of each of the eleven commands beside its key, where `main` showed the key and the command only.
 *
 * The tests of those issues state the delta with `withoutDocstringsOf429`: on the code that has the
 * docstrings every entry is exactly `KEY  →  [(name)]  ; ` and the description of the table, and on the
 * record of `main` every entry is exactly `KEY  →  [(name)]`. Both sides then read as the record of `main`.
 */

import { expect } from "bun:test";
import { getDocumentation } from "../../src/editor/api/documentation.ts";

/** The entries of the page of the normal mode that #429 gave a docstring: the key and the command of its cell. */
export const KEYS_OF_429: readonly (readonly [key: string, name: string])[] = [
  ["g t", "tab-next"],
  ["g T", "tab-prev"],
  ["g _", "line-last-column"],
  ["n", "search-next"],
  ["N", "search-previous"],
  ["u", "undo"],
  ["gt", "tab-next"],
  ["gT", "tab-prev"],
  ["^", "line-first-non-blank"],
  ["C-r", "redo"],
  ["M-y", "yank-pop"],
  ["*", "word-under-cursor-next"],
  ["#", "word-under-cursor-previous"],
  ["SPC x u", "undo"],
];

const bareOf = (key: string, name: string): string => `${key}  →  [(${name})]`;
const BARE = new Set(KEYS_OF_429.map(([key, name]) => bareOf(key, name)));
const WITH_DOC: ReadonlyMap<string, string> = new Map(KEYS_OF_429.map(([key, name]) => [`${bareOf(key, name)}  ; ${getDocumentation(name)?.description}`, bareOf(key, name)] as const));

/**
 * The lines of the page of the current mode without the docstrings of #429. DOCUMENTED is true on the code
 * that has them: each entry must then carry exactly the description of the table, and it is written as
 * `main` wrote it. False on the record of `main`: each entry must be bare there. Every entry of
 * `KEYS_OF_429` must be on the page in both cases when EVERY is true (the page of the current mode), so
 * a key that moved or lost its entry fails there. A page that lists none of these keys passes with EVERY
 * false: nothing of it is cut.
 */
export function withoutDocstringsOf429(lines: string[], documented: boolean, every = true): string[] {
  const out: string[] = [];
  let entries = 0;
  for (const line of lines) {
    const bare = documented ? WITH_DOC.get(line) : undefined;
    if (bare !== undefined) { out.push(bare); entries++; continue; }
    if (BARE.has(line)) entries++;
    out.push(line);
  }
  expect({ documented, entries, keys: every ? KEYS_OF_429.length : entries }).toEqual({ documented, entries, keys: entries });
  return out;
}
