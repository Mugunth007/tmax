/**
 * @file buffer-readonly.ts
 * @description #341 — the read-only buffers of ONE editor, and the question
 *   every primitive asks before it changes the text of the current buffer.
 *
 *   `buffer-set-read-only` names the buffers the user must not change by
 *   hand: generated ones (*Help*, *Info*, *Messages*, a dired listing), or a
 *   file opened with `find-file-read-only`. The check used to live in five
 *   primitives of buffer-ops.ts only, so every operator that goes through
 *   another primitive changed such a buffer anyway: `D`, `J`, `cw`, `dw`,
 *   `~`, `S`, `r`, `>>`, `gUU`, the visual `d`/`c`/`x`/`r`/`~`/`>`, `p`,
 *   `R`.
 *
 *   The names are kept per editor, under the editor's SESSION STATE — the
 *   object every operator factory reaches through its model access, and
 *   the one object the model snapshots share (it is mutated in place).
 *   The rule of buffer-ops.ts is kept: a buffer is read-only under the name
 *   it has in the editor's buffer map (found by object), not under a name
 *   it carries.
 */

import type { TextBuffer } from "../../core/contracts/buffer.ts";
import type { AppError } from "../../error/types.ts";
import { createBufferError } from "../../error/types.ts";

const bySession = new WeakMap<object, Set<string>>();

/** The names of the read-only buffers of the editor whose session state is `session`. */
export function readonlyBuffers(session: object): Set<string> {
  let names = bySession.get(session);
  if (!names) {
    names = new Set<string>();
    bySession.set(session, names);
  }
  return names;
}

/**
 * Is `buffer` read-only? It is found in the editor's buffer map by object,
 * and asked for under that name (the rule of buffer-ops.ts, #135).
 */
export function isReadOnlyBuffer(session: object, buffers: Map<string, TextBuffer>, buffer: TextBuffer | null): boolean {
  if (!buffer) return false;
  const names = readonlyBuffers(session);
  for (const [name, candidate] of buffers) {
    if (candidate === buffer) return names.has(name);
  }
  return false;
}

/**
 * The error a primitive returns when the current buffer is read-only, or
 * null when it may go on. Asked before the text of the current buffer
 * changes. A primitive that writes ANOTHER buffer (by name) is not concerned.
 */
export function readOnlyRefusal(session: object, buffers: Map<string, TextBuffer>, buffer: TextBuffer | null): AppError | null {
  return isReadOnlyBuffer(session, buffers, buffer) ? createBufferError("ReadOnly", "Buffer is read-only") : null;
}
