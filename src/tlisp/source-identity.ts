/**
 * @file source-identity.ts
 * @description The identity of a source and its revision (RFC-043, Phase 1,
 *   item 6).
 */

/** Where a source came from. */
export type SourceOrigin =
  /** The embedded text of the editor. */
  | "embedded"
  /** A core path on disk. */
  | "core"
  /** A user root on disk. */
  | "user"
  /** A string that was evaluated. */
  | "string";

/**
 * The identity of a source. It has three parts: the module name, the origin
 * of the load, and the text to open.
 */
export interface SourceIdentity {
  /** The module name, or the name a string was evaluated under. */
  readonly module: string;
  /** Where the source came from. */
  readonly origin: SourceOrigin;
  /** The text to open: a path on disk, `<embedded:name>`, or the name of the string. */
  readonly location: string;
}

/**
 * A revision of a source: the exact text that was parsed when the source was
 * loaded. It is plain data. A function, a diagnostic or a report that refers
 * to it keeps it alive, and nothing can change it.
 */
export interface SourceRevision {
  readonly identity: SourceIdentity;
  readonly text: string;
}

/** The name of a string that was evaluated without a name. */
export const UNNAMED_STRING = "<string>";

/**
 * Make the identity of a string that was evaluated.
 * @param name - The name the string was evaluated under, when it has one
 * @returns The identity
 */
export const stringIdentity = (name?: string): SourceIdentity => {
  const module = name ?? UNNAMED_STRING;
  return { module, origin: "string", location: module };
};

/**
 * Make a revision of a source. The result cannot be changed afterwards.
 * @param identity - The identity of the source
 * @param text - The exact text that was parsed
 * @returns The revision
 */
export const createSourceRevision = (identity: SourceIdentity, text: string): SourceRevision =>
  Object.freeze({ identity: Object.freeze({ ...identity }), text });

/**
 * Tell a revision from a name of a string.
 * @param source - A revision, or the name a string was evaluated under, or nothing
 * @param text - The text that was parsed
 * @returns The revision of the source
 */
export const revisionOf = (source: string | SourceRevision | undefined, text: string): SourceRevision =>
  typeof source === "object" && source !== null ? source : createSourceRevision(stringIdentity(source), text);
