/**
 * @file info-nodes.ts
 * @description The nodes of a compiled manual (a `.info` file) as the reader of
 * manuals reads them (SPEC-112, #179), and the entry of a name in them
 * (RFC-052, 6.5).
 *
 * Both are functions of the text of the file. `info-parse` and
 * `describe-form-data` read a manual through them, so the reader `*Info*` and
 * the page of a special form show the same text.
 */

import { readFileSync } from "fs";
import { createHashmap, createString } from "../../tlisp/values.ts";
import type { TLispHashmap, TLispValue } from "../../tlisp/types.ts";

/** A node of a manual: its name, its neighbours and the lines of its text. */
interface InfoNodeLines {
  name: string;
  next: string;
  prev: string;
  up: string;
  lines: string[];
}

/**
 * The nodes of the text of a `.info` file, in the order of the file. The file
 * is split on its node separator (`\x1f`); the header of a node is its first
 * line that has a `File:` and a `Node:` field, and its text is what follows
 * the header.
 *
 * @param content - The text of the file
 * @returns The nodes
 */
const readNodes = (content: string): InfoNodeLines[] => {
  const nodes: InfoNodeLines[] = [];
  const segments = content.split("\x1f");
  for (let i = 1; i < segments.length; i++) {
    const lines = segments[i]!.split("\n");
    const headerLine = lines.find((l) => l.includes("File:") && l.includes("Node:"));
    if (!headerLine) continue;
    const extract = (field: string): string => {
      const m = headerLine.match(new RegExp(field + ":\\s*([^,]+)"));
      return m ? m[1]!.trim() : "";
    };
    nodes.push({
      name: extract("Node"),
      next: extract("Next"),
      prev: extract("Prev"),
      up: extract("Up"),
      lines: lines.slice(lines.indexOf(headerLine) + 1),
    });
  }
  return nodes;
};

/**
 * The nodes of a manual as a value of T-Lisp: for each node, a hashmap with
 * its `name`, `next`, `prev`, `up` and `text`.
 *
 * @param content - The text of the `.info` file
 * @returns A hashmap of its nodes, by name
 */
export const parseInfoNodes = (content: string): TLispHashmap =>
  createHashmap(readNodes(content).map((node): [string, TLispValue] => [
    node.name,
    createHashmap([
      ["name", createString(node.name)],
      ["next", createString(node.next)],
      ["prev", createString(node.prev)],
      ["up", createString(node.up)],
      ["text", createString(node.lines.join("\n").replace(/^\n+/, "").trimEnd())],
    ]),
  ]));

/**
 * The text of a compiled manual, read from its file.
 *
 * @param path - The path of the `.info` file
 * @returns The text, or undefined when the file cannot be read
 */
export const readInfoText = (path: string): string | undefined => {
  try { return readFileSync(path, "utf-8"); } catch { return undefined; }
};

/**
 * The nodes of a compiled manual, read from its file. A file that cannot be
 * read has no nodes.
 *
 * @param path - The path of the `.info` file
 * @returns A hashmap of its nodes, by name
 */
export const readInfoFile = (path: string): TLispHashmap => {
  const content = readInfoText(path);
  return content === undefined ? createHashmap([]) : parseInfoNodes(content);
};

/** An entry of a manual: the node it is in and the lines of its text. */
export interface ManualEntry {
  node: string;
  text: string;
}

/** The head line of an entry as makeinfo writes it: ` -- Category: [Form ]NAME arguments…`. */
const ENTRY_HEAD = /^ -- [A-Za-z]+: (?:Form )?(\S+)(?:\s|$)/;
/** The margin makeinfo puts before a line of text. */
const TEXT_MARGIN = 5;
/** The margin makeinfo puts before a line of an example. */
const EXAMPLE_MARGIN = 10;

/** A line without the margin of the manual before it. */
const withoutMargin = (line: string): string => {
  const margin = /^ */.exec(line)![0].length;
  return line.slice(margin >= EXAMPLE_MARGIN ? EXAMPLE_MARGIN : Math.min(margin, TEXT_MARGIN));
};

/**
 * The first entry of NAME in the text of a compiled manual, whatever its
 * category (`Special: Form`, `Function`, `Macro`…).
 *
 * An entry is its head line and the lines after it that are blank or
 * indented. The head of the next entry, or a line at its first cell (a title
 * of the manual), ends it. The answer holds the node of the entry and the
 * lines after its head, without the margin before them and without the blank
 * lines at both ends.
 *
 * @param content - The text of the `.info` file
 * @param name - The name of the entry
 * @returns The entry, or undefined when the manual has none under that name
 */
export const manualEntry = (content: string, name: string): ManualEntry | undefined => {
  for (const node of readNodes(content)) {
    const start = node.lines.findIndex((line) => ENTRY_HEAD.exec(line)?.[1] === name);
    if (start < 0) continue;
    const body: string[] = [];
    for (const line of node.lines.slice(start + 1)) {
      if (ENTRY_HEAD.test(line) || (line.trim() !== "" && !line.startsWith(" "))) break;
      body.push(line);
    }
    while (body.length > 0 && body[0]!.trim() === "") body.shift();
    while (body.length > 0 && body[body.length - 1]!.trim() === "") body.pop();
    return { node: node.name, text: body.map(withoutMargin).join("\n") };
  }
  return undefined;
};
