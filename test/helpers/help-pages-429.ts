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

/** The entry of a key as `main` wrote it. */
const bareOf = (key: string, name: string): string => `${key}  →  [(${name})]`;
/** The entry of a key with the description of the table, as the page writes the first line of a docstring. */
const withDocOf = (key: string, name: string): string => `${bareOf(key, name)}  ; ${getDocumentation(name)?.description}`;

/**
 * The lines of the page of the current mode without the docstrings of #429. DOCUMENTED is true on the code
 * that has them: each entry of `KEYS_OF_429` is then exactly the entry with the description of the table,
 * and it is written as `main` wrote it. False on the record of `main`: each entry is exactly the bare
 * entry. A line of such an entry that is not the one expected fails here: bare on the code that has the
 * docstrings, with a docstring on the record, or the entry twice. When EVERY is true (the page of the
 * current mode) each key must have its entry: one that is missing fails. A page that lists none of these
 * keys passes with EVERY false. No other line is read or cut.
 */
export function withoutDocstringsOf429(lines: string[], documented: boolean, every = true): string[] {
  const problems: string[] = [];
  const cut = new Map<string, string>();
  for (const [key, name] of KEYS_OF_429) {
    const bare = bareOf(key, name);
    const withDoc = withDocOf(key, name);
    cut.set(withDoc, bare);
    const expected = documented ? withDoc : bare;
    const found = lines.filter((line) => line === bare || line === withDoc);
    if (found.length === 0) { if (every) problems.push(`${key}: no entry`); }
    else if (found.length !== 1) problems.push(`${key}: ${found.length} entries`);
    else if (found[0] !== expected) problems.push(`${key}: ${documented ? "bare, without its docstring" : "with a docstring on the record of main"}`);
  }
  expect({ documented, problems }).toEqual({ documented, problems: [] });
  return lines.map((line) => cut.get(line) ?? line);
}
