/**
 * @file buffer-faces.test.ts
 * @description SPEC-423, piece 1: the two pure functions behind the criteria F1-1, F1-4 and F1-5,
 * each read by itself. `moveFaces` is the rule by which a range follows the text (SPEC-423 3.1);
 * `faceSpansOf` is the way a range becomes the spans of a frame.
 */

import { describe, expect, test } from "bun:test";
import { moveFaces, type EditZone } from "../../src/core/buffer-faces.ts";
import type { FaceRange } from "../../src/core/contracts/buffer.ts";
import { faceSpansOf } from "../../src/syntax/faces.ts";
import { TextBufferImpl } from "../../src/core/buffer.ts";

const P = (line: number, column: number) => ({ line, column });
const R = (sl: number, sc: number, el: number, ec: number, face = "help-link"): FaceRange => ({ start: P(sl, sc), end: P(el, ec), face });
const A = (sl: number, sc: number, el: number, ec: number, face = "help-link") => [sl, sc, el, ec, face];
const asArrays = (ranges: readonly FaceRange[]): (number | string)[][] => ranges.map((r) => [r.start.line, r.start.column, r.end.line, r.end.column, r.face]);

/** The zone of an insertion at LINE:COLUMN of a text with LINES new lines, in a line of OLD length. */
const insertion = (line: number, column: number, newLines: number, oldLength: number, newLastLength: number): EditZone =>
  ({ startLine: line, startCol: column, endLine: line, endCol: column, newLineCount: newLines, oldLastLineLength: oldLength, newLastLineLength: newLastLength });
/** The zone of a deletion from SL:SC to EL:EC, in an old buffer whose last line of the zone had OLDEND cells. */
const deletion = (sl: number, sc: number, el: number, ec: number, oldEnd: number, newLastLength: number): EditZone =>
  ({ startLine: sl, startCol: sc, endLine: el, endCol: ec, newLineCount: 1, oldLastLineLength: oldEnd, newLastLineLength: newLastLength });

describe("SPEC-423 F1-4: moveFaces, the rule by which a range follows the text", () => {
  test("F1-4 a range before the zone does not move, one after it moves with the change of lines", () => {
    expect(asArrays(moveFaces([R(0, 0, 0, 3), R(5, 1, 5, 4)], insertion(2, 0, 3, 10, 10)))).toEqual([A(0, 0, 0, 3), A(7, 1, 7, 4)]);
    expect(asArrays(moveFaces([R(0, 0, 0, 3), R(5, 1, 5, 4)], deletion(1, 0, 3, 0, 10, 10)))).toEqual([A(0, 0, 0, 3), A(3, 1, 3, 4)]);
  });

  test("F1-4 on the last line of the zone a position moves by the change of the length of that line", () => {
    // "hello world" (11): the cells 2 to 5 are deleted (3 left): the range began inside the zone at 4,
    // it begins where the zone began (2); what stood at 6 stands at 3
    expect(asArrays(moveFaces([R(0, 4, 0, 6)], deletion(0, 2, 0, 5, 11, 8)))).toEqual([A(0, 2, 0, 3)]);
    // an insertion of 2 cells at 2 gives 13; what stood at 6 stands at 8
    expect(asArrays(moveFaces([R(0, 4, 0, 6)], insertion(0, 2, 1, 11, 13)))).toEqual([A(0, 6, 0, 8)]);
    // an insertion of "ab\ncd" (2 lines) at column 2: the rest of the line goes to the second new line
    expect(asArrays(moveFaces([R(0, 4, 0, 6)], insertion(0, 2, 2, 11, 11)))).toEqual([A(1, 4, 1, 6)]);
  });

  test("F1-4 text inserted exactly at the start or at the end of a range is outside it", () => {
    expect(asArrays(moveFaces([R(0, 2, 0, 6)], insertion(0, 2, 1, 11, 13)))).toEqual([A(0, 4, 0, 8)]);
    expect(asArrays(moveFaces([R(0, 2, 0, 6)], insertion(0, 6, 1, 11, 13)))).toEqual([A(0, 2, 0, 6)]);
    expect(asArrays(moveFaces([R(0, 2, 0, 6)], insertion(0, 4, 1, 11, 13)))).toEqual([A(0, 2, 0, 8)]);
  });

  test("F1-4 a start inside the zone comes to where the zone began, an end inside to the same place", () => {
    // "hello world": 2 cells deleted at 1, the range began at 2: it begins at 1
    expect(asArrays(moveFaces([R(0, 2, 0, 8)], deletion(0, 1, 0, 3, 11, 9)))).toEqual([A(0, 1, 0, 6)]);
    // the range ends at 4, the zone runs from 2 to 6: it ends at 2
    expect(asArrays(moveFaces([R(0, 1, 0, 4)], deletion(0, 2, 0, 6, 11, 7)))).toEqual([A(0, 1, 0, 2)]);
    // the zone runs over the whole range: nothing is left
    expect(asArrays(moveFaces([R(0, 2, 0, 4)], deletion(0, 1, 0, 6, 11, 6)))).toEqual([]);
  });

  test("F1-4 a multi-line range grows or shrinks with the lines inside it, and ends with its lines", () => {
    expect(asArrays(moveFaces([R(0, 1, 2, 2)], insertion(1, 0, 2, 3, 3)))).toEqual([A(0, 1, 3, 2)]);
    expect(asArrays(moveFaces([R(0, 1, 2, 2)], deletion(1, 0, 2, 0, 3, 3)))).toEqual([A(0, 1, 1, 2)]);
    // the lines under a one-line range are deleted with the line before it: nothing is left
    expect(asArrays(moveFaces([R(1, 0, 1, 5)], deletion(0, 0, 2, 0, 4, 4)))).toEqual([]);
    // the end of the range is on the last line of the zone: it comes to the new line
    expect(asArrays(moveFaces([R(0, 1, 2, 2)], deletion(1, 1, 2, 1, 3, 3)))).toEqual([A(0, 1, 1, 2)]);
  });

  test("F1-4 a range left with no cell is removed: its one cell deleted, or an insertion where an empty range stood", () => {
    expect(asArrays(moveFaces([R(0, 2, 0, 3)], deletion(0, 2, 0, 3, 11, 10)))).toEqual([]);
    expect(asArrays(moveFaces([R(0, 2, 0, 4)], deletion(0, 1, 0, 5, 11, 7)))).toEqual([]);
    expect(asArrays(moveFaces([R(0, 3, 0, 3)], insertion(0, 3, 1, 11, 13)))).toEqual([]);
    // the ranges around the one that is emptied stay, in their order
    expect(asArrays(moveFaces([R(0, 0, 0, 1), R(0, 2, 0, 3), R(0, 5, 0, 6)], deletion(0, 2, 0, 3, 11, 10)))).toEqual([A(0, 0, 0, 1), A(0, 4, 0, 5)]);
  });

  test("F1-4 no range, no work: the list stays empty, and the order of the ranges is kept", () => {
    expect(moveFaces([], insertion(0, 0, 1, 0, 1))).toEqual([]);
    expect(asArrays(moveFaces([R(3, 0, 3, 1, "help-count"), R(0, 0, 0, 1, "help-heading")], insertion(1, 0, 1, 5, 6))).map((r) => r[4])).toEqual(["help-count", "help-heading"]);
  });
});

describe("SPEC-423 F1-5: faceSpansOf, the ranges of a buffer as the spans of a frame", () => {
  const lines = ["Function: key-bind", "", "[key-bind] ()", "Name: [key-bind]"];
  const getLine = (n: number): string => lines[n] ?? "";

  test("F1-5 one span a line, the array dense from line 0 to the last line that has one, undefined for none", () => {
    expect(faceSpansOf(TextBufferImpl.create("x"), getLine)).toBeUndefined();
    expect(faceSpansOf(undefined, getLine)).toBeUndefined();
    const buffer = TextBufferImpl.create("x").withFaces([R(3, 6, 3, 16)]);
    expect(faceSpansOf(buffer, getLine)).toEqual([[], [], [], [{ start: 6, end: 16, style: { fg: "#61afef" } }]]);
    const two = TextBufferImpl.create("x").withFaces([R(0, 0, 0, 18, "help-heading"), R(3, 6, 3, 16)]);
    expect(faceSpansOf(two, getLine)).toEqual([
      [{ start: 0, end: 18, style: { bold: true } }],
      [],
      [],
      [{ start: 6, end: 16, style: { fg: "#61afef" } }],
    ]);
  });

  test("F1-5 a range over several lines gives each line its slice; a range past the end of its line is cut to it", () => {
    expect(faceSpansOf(TextBufferImpl.create("x").withFaces([R(0, 9, 2, 9)]), getLine)).toEqual([
      [{ start: 9, end: 18, style: { fg: "#61afef" } }],
      [], // an empty line: no cell to style
      [{ start: 0, end: 9, style: { fg: "#61afef" } }],
    ]);
    // a range wider than its line (the buffer grew shorter by a road that moved no range)
    expect(faceSpansOf(TextBufferImpl.create("x").withFaces([R(2, 6, 2, 40)]), getLine)).toEqual([
      [],
      [],
      [{ start: 6, end: 13, style: { fg: "#61afef" } }], // line 2 has 13 cells
    ]);
  });

  test("F1-5 a word that is not a face gives no span; a range with no cell gives none", () => {
    expect(faceSpansOf(TextBufferImpl.create("x").withFaces([R(0, 0, 0, 5, "no-such-face")]), getLine)).toBeUndefined();
    expect(faceSpansOf(TextBufferImpl.create("x").withFaces([R(1, 0, 1, 0)]), getLine)).toBeUndefined();
    expect(faceSpansOf(TextBufferImpl.create("x").withFaces([]), getLine)).toBeUndefined();
  });

  test("F1-5 a plain buffer (not a TextBufferImpl) holds no range", () => {
    const plain = { getContent: () => ({ _tag: "Right", right: "x" }) } as unknown as Parameters<typeof faceSpansOf>[0];
    expect(faceSpansOf(plain, getLine)).toBeUndefined();
  });
});
