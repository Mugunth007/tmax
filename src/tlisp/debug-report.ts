/**
 * @file debug-report.ts
 * @description A failure snapshot as T-Lisp data, for the hook
 *   `debugger-on-error` (RFC-043, Phase 1, item 9).
 */

import type { FailureSnapshot, DebugFrameSnapshot, SnapshotLocation } from "./debug-snapshot.ts";
import type { TLispValue } from "./types.ts";
import { createBoolean, createHashmap, createList, createNil, createNumber, createString } from "./values.ts";

const string = (text: string): TLispValue => createString(text);

/** A position as T-Lisp data. Lines and columns count from 1 in the report. */
const locationToTlisp = (location: SnapshotLocation | null): TLispValue => {
  if (!location) return createNil();
  const identity = location.source?.identity;
  return createHashmap([
    ["module", string(identity?.module ?? location.file ?? "<unknown>")],
    ["origin", string(identity?.origin ?? "unknown")],
    ["file", string(identity?.location ?? location.file ?? "")],
    ["line", createNumber(location.line + 1)],
    ["column", createNumber(location.column + 1)],
  ]);
};

/** One frame as T-Lisp data. The values are the copies of the snapshot. */
const frameToTlisp = (frame: DebugFrameSnapshot): TLispValue =>
  createHashmap([
    ["name", string(frame.name)],
    ["native", createBoolean(frame.native)],
    ["args", createList(frame.args)],
    ["call", locationToTlisp(frame.call)],
    ["definition", locationToTlisp(frame.definition)],
    ["bindings", createList(frame.bindings.map((binding) => createList([string(binding.name), binding.value])))],
    ["unavailable", createList(frame.unavailable.map(string))],
  ]);

/**
 * The identity of a report: the code, the message and the failure location.
 * Two errors without a position are the same error only when their code and
 * their message are equal (RFC-043 section 5.8).
 * @param snapshot - The snapshot of the error
 * @returns The identity
 */
export const reportIdentity = (snapshot: FailureSnapshot): string => {
  const failure = snapshot.failure;
  const where = failure
    ? `${failure.source?.identity.module ?? failure.file ?? ""}:${failure.line}:${failure.column}`
    : "no position";
  return `${snapshot.code ?? ""}\0${snapshot.message}\0${where}`;
};

/**
 * Turn a failure snapshot into a T-Lisp hashmap. It holds copies only.
 * @param snapshot - The snapshot
 * @returns A hashmap with the error, its phase, the failure location, the
 *   frames nearest the error first, and what the limits left out
 */
export const snapshotToTlisp = (snapshot: FailureSnapshot): TLispValue =>
  createHashmap([
    ["message", string(snapshot.message)],
    ["code", snapshot.code ? string(snapshot.code) : createNil()],
    ["phase", string(snapshot.phase)],
    ["failure", locationToTlisp(snapshot.failure)],
    ["frames", createList([...snapshot.frames].reverse().map(frameToTlisp))],
    ["omitted", createNumber(snapshot.omitted)],
    ["limits", createList(snapshot.limits.map(string))],
    ["minimal", createBoolean(snapshot.minimal)],
  ]);

/**
 * Turn a failure snapshot into the report of an owner: the snapshot, the
 * owner, and how many times this error was reported in a row.
 * @param snapshot - The snapshot
 * @param owner - The ID of the frame that owns the evaluation
 * @param count - The number of reports of this error in a row
 * @returns The report
 */
export const reportToTlisp = (snapshot: FailureSnapshot, owner: string, count: number): TLispValue => {
  const report = snapshotToTlisp(snapshot) as { value: Map<string, TLispValue> };
  const fields = new Map(report.value);
  fields.set("owner", string(owner));
  fields.set("count", createNumber(count));
  return createHashmap([...fields]);
};
