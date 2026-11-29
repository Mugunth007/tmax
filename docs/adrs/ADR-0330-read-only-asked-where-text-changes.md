# ADR-0330 — Read-only is asked where the text changes: one question for every primitive

**Issue:** #341 · **Spec:** [SPEC-340](../specs/SPEC-340-read-only-operators.md)
**Status:** accepted · **Date:** 2026-11-29

## Context

`buffer-set-read-only` names the buffers the user must not change by
hand. The check lived in five primitives of `buffer-ops.ts`, and the set
of names was private to that factory. Every operator that reaches the
text through another primitive — `delete-to-line-end`, `change-word`,
`paste-after`, `buffer-replace-range`, `indent-apply-line`, the visual
primitives — changed a flagged buffer: `D`, `J`, `cw`, `dw`, `~`, `S`,
`r`, `>>`, `gUU`, the visual `d`/`c`/`x`/`r`, `p`, `R`. A fix key by key
would have left the next primitive open in the same way.

## Decision

1. **The question is asked by the primitive, before its first write.**
   Every primitive that changes the text of the CURRENT buffer asks
   `readOnlyRefusal(...)` (`src/editor/api/buffer-readonly.ts`) and
   returns `Buffer is read-only` when the answer is yes. The operators
   in T-Lisp are not changed, with one exception (rule 5): they refuse
   because the primitive refuses. The text-object primitives and
   `yank-pop` ask as well.
2. **The names are kept once per editor**, under the editor's
   model-held session state — the object every operator factory reaches
   through its model access, and the one object the model snapshots
   share. The buffer-ops factory reads the same set.
3. **The rule of the set does not change**: a buffer is read-only under
   the name it has in the editor's buffer map (found by object), as
   `buffer-read-only-p` has judged it since #135.
4. **A primitive that writes ANOTHER buffer by name is not concerned.**
   `buffer-append-to` keeps lifting the flag for its target (also when
   that buffer is the one shown: the log of `*Messages*` is written
   whatever buffer is displayed), and the code that renders a generated
   buffer keeps lifting it around its own write.
5. **Two operators ask before they touch anything else.** A paste from
   a named register swaps the unnamed register for the named one, pastes,
   and swaps back. A refused paste would leave the swap in place — and
   the register prefix pending for the next command. So `vim-paste-after`
   and `vim-paste-before` take the prefix, then ask `buffer-read-only-p`,
   then swap. In the same way `vim-change-line-range` (`S`, `cc`, `cG`)
   puts the line into the unnamed register before it changes the line:
   asked only by the primitive, a refused `S` left the text as it was and
   replaced the register — the text yanked before was lost. It asks
   first. The primitives still ask: they are the ones every other caller
   has.
6. **The dired primitives ask like the others.** They write whichever
   buffer is current, so a caller could write any read-only buffer
   through them. The dired commands lift the flag around their own
   writes (`dired-with-writable` in `dired.tlisp`); the listing stays
   read-only between them.

## Consequences

- A primitive that changes the current buffer and does not ask is a
  defect. The table test of SPEC-340 names the keys; a new primitive
  needs a row there.
- A primitive used on a read-only buffer by the editor's own code must
  lift the flag first, as help, grep, man, stagehand and fikra already
  did and dired does now (it wrote its read-only listing through
  primitives that did not ask). A renderer that relied on an unguarded primitive now gets
  `Buffer is read-only`.
- The refusal reaches the user through the path every primitive error
  takes (the status line says "Buffer is read-only").
- `:w` is not a change of the buffer and is not affected. Whether a
  read-only buffer may be saved is a rule for the user (SPEC-340, "Not in
  this change").
