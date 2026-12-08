/**
 * @file info-nodes-428.test.ts
 * @description #428 / SPEC-428 (RFC-052, 6.5): the reading of a compiled manual, shared by the reader of
 * manuals (`info-parse`) and by `describe-form-data` — `src/editor/api/info-nodes.ts`.
 *
 * The manual of these rows is written here, in the format makeinfo gives a `.info` file: it has three
 * nodes, entries of three categories, a title after an entry, an entry with a blank line inside, and an
 * entry that ends with its node. The real manual is read by the tests of the pages (S-2, S-3).
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manualEntry, parseInfoNodes, readInfoFile, readInfoText } from "../../src/editor/api/info-nodes.ts";

const HEADER = (name: string, rest: string): string => `File: t.info,  Node: ${name},  ${rest}`;
/** The manual of these rows. A line of text has a margin of five cells, a line of an example ten. */
const MANUAL = [
  "This is t.info, produced by makeinfo version 7.", // before the first node: no header
  "\x1f",
  HEADER("Top", "Next: First,  Up: (dir)"),
  "",
  "1 Top",
  "****",
  "",
  "The top node has text at its first cell, and no entry.",
  "\x1f",
  HEADER("First", "Next: Second,  Prev: Top,  Up: Top"),
  "",
  "2 First",
  "*******",
  "",
  " -- Special: Form if condition then",
  "     Evaluate COND.",
  "          (if t 1 2)",
  "",
  " -- Function: ifx argument",
  "     A name that begins with the name of another.",
  "",
  " -- Macro: twice forms...",
  "     Two times.",
  "",
  " -- Function: long",
  "     A first paragraph.",
  "",
  "     A second paragraph, after a blank line.",
  "          (long 'a",           // a line of an example that goes on: two cells more
  "            'b)",
  "   A line of three cells only.",
  "",
  "2.1 A section of the node",
  "=========================",
  "",
  " -- Function: after-the-title",
  "     The title above is no part of the entry before it.",
  "\x1f",
  HEADER("Second", "Prev: First,  Up: Top"),
  "",
  " -- Special: Form set! name value",
  "     Set NAME.",
  "          (set! n 2)",
].join("\n");

const NODE = (name: string, next: string, prev: string, up: string, text: string) => ({ name, next, prev, up, text });
const plain = (value: unknown): unknown => {
  const x = value as { type?: string; value?: unknown };
  if (x === null || x === undefined || typeof x !== "object") return x;
  if (x.type === "hashmap" && x.value instanceof Map) return Object.fromEntries([...x.value.entries()].map(([k, v]) => [k, plain(v)]));
  if ("value" in x) return x.value;
  return x;
};

describe("SPEC-428: the nodes of a compiled manual, as the reader of manuals reads them", () => {
  test("parseInfoNodes: the nodes in the order of the file, each its name, its neighbours and its text after its header", () => {
    const nodes = parseInfoNodes(MANUAL).value;
    expect([...nodes.keys()]).toEqual(["Top", "First", "Second"]);
    expect(plain(nodes.get("Top"))).toEqual(NODE("Top", "First", "", "(dir)", "1 Top\n****\n\nThe top node has text at its first cell, and no entry."));
    expect(plain(nodes.get("Second"))).toEqual(NODE("Second", "", "First", "Top", " -- Special: Form set! name value\n     Set NAME.\n          (set! n 2)"));
    expect(plain(nodes.get("First"))).toEqual(NODE("First", "Second", "Top", "Top", [
      "2 First",
      "*******",
      "",
      " -- Special: Form if condition then",
      "     Evaluate COND.",
      "          (if t 1 2)",
      "",
      " -- Function: ifx argument",
      "     A name that begins with the name of another.",
      "",
      " -- Macro: twice forms...",
      "     Two times.",
      "",
      " -- Function: long",
      "     A first paragraph.",
      "",
      "     A second paragraph, after a blank line.",
      "          (long 'a",           // a line of an example that goes on: two cells more
      "            'b)",
      "   A line of three cells only.",
      "",
      "2.1 A section of the node",
      "=========================",
      "",
      " -- Function: after-the-title",
      "     The title above is no part of the entry before it.",
    ].join("\n")));
  });

  test("readInfoText and readInfoFile: the text of a file that is there; nothing (no nodes) for a file that is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "info428-"));
    try {
      const file = join(dir, "t.info");
      writeFileSync(file, MANUAL);
      expect(readInfoText(file)).toBe(MANUAL);
      expect(readInfoFile(file).value.size).toBe(3);
      expect(readInfoText(join(dir, "no-such.info"))).toBeUndefined();
      expect(readInfoFile(join(dir, "no-such.info")).value.size).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("SPEC-428 S-2: the entry of a name in a compiled manual", () => {
  test("S-2 the first entry of the name, be its category Special: Form, Function or Macro; its node; its lines after the head without the margin", () => {
    expect(manualEntry(MANUAL, "if")).toEqual({ node: "First", text: "Evaluate COND.\n(if t 1 2)" });
    expect(manualEntry(MANUAL, "ifx")).toEqual({ node: "First", text: "A name that begins with the name of another." });
    expect(manualEntry(MANUAL, "twice")).toEqual({ node: "First", text: "Two times." }); // ends at the title of a section
    expect(manualEntry(MANUAL, "after-the-title")).toEqual({ node: "First", text: "The title above is no part of the entry before it." });
    expect(manualEntry(MANUAL, "set!")).toEqual({ node: "Second", text: "Set NAME.\n(set! n 2)" }); // ends with its node
  });

  test("S-2 the blank line inside an entry stays; a line of an example that goes on keeps its two cells; a line of three cells loses them", () => {
    expect(manualEntry(MANUAL, "long")).toEqual({ node: "First", text: "A first paragraph.\n\nA second paragraph, after a blank line.\n(long 'a\n  'b)\nA line of three cells only." });
  });

  test("S-2 a name the manual has no entry for answers nothing: another case, a longer name, a shorter name, the empty name, a word of the text, a title", () => {
    for (const name of ["If", "IF", "i", "iff", "", "Top", "section", "cond", "not-there", "constructor", "toString", "__proto__", ".*"]) {
      expect({ name, entry: manualEntry(MANUAL, name) }).toEqual({ name, entry: undefined });
    }
  });
});
