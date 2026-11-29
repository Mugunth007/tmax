# ADR-0332 — A protected folder as the source of a rename or a copy asks first

**Issue:** #387 · **Spec:** [SPEC-343](../specs/SPEC-343-protected-source-asks.md)
**Status:** accepted · **Date:** 2026-11-29

## Context

`rename-file-do "~" "<dest>"` moved the home folder without a word.
The guard of #376 closed one way to reach a protected folder — through
a link and `..` — for the commands that refuse; the direct form of the
source of a rename was never guarded, and `copy-file` had no guard on
its source either. The same holds for `/` and for the working folder.

The user decided on 2026-11-29 (in the issue): a warning and a
confirmation.

## Decision

**When the source of a rename — and of a copy — is the home folder, `/`
or the working folder, named directly or through a path, the command
does not run at once.**

1. It shows a warning that names the folder (which of the three it is,
   and its path as given) and what will happen: moved or copied, and
   where.
2. Only the exact word `yes` carries it out. Anything else, and Enter
   on the empty input, cancels — the rule of #372: the question opens
   empty.
3. The refusals come first (an empty path, a source that is not there,
   a destination that is taken): a command that is refused anyway does
   not ask.
4. `yes` carries out what the warning said, and only that: the source
   must still be the entry it was when the question opened, and the
   destination must still be free. Otherwise the command refuses and
   says why. The source is not asked about again.

The question is asked in `rename-file-do` and `copy-file-do`
(`src/tlisp/core/commands/file-ops.tlisp`), so every caller gets it: the
prompts, dired's `R` and `C`, and code. The work itself moved into
`rename-file-run` and `copy-file-run`, which never ask.

Which of the three a protected path is, is answered by one function,
`file-ops-protected-name`; it judges as `file-ops-destructive-p` judges
(by identity first, then by `file-realpath`), so the two cannot
disagree.

A caller that prints "done" when a command answered nothing (dired)
must not print it while the question is open: the command answers
`"<command>: waiting for a confirmation"`, on the status line and as a
value. A caller that has work of its own to do after a confirmed action
passes a function as the third argument (dired passes one that refreshes
its listing); the answer calls it. It is a function VALUE, not a name:
the `file-ops` module does not see dired's functions.

## Consequences

- `rename-file "~"` asks before it moves the home folder; so do `R` and
  `C` in dired on such an entry, and a call from code.
- The move or copy of a protected folder is now possible where it was
  not refused before: `yes` carries it out. (`copy-file` can copy a
  folder only with #369; until then a confirmed copy of a folder says
  that it failed.)
- Nothing is refused that was not refused before. `delete-directory`
  still refuses a protected folder outright: whether it should ask
  instead is not decided.
- On macOS, `/System/Volumes/Data` is not among the protected trees
  (nor are `/Users`, `/private` and `/System`): the predicate answers
  nil for them. Whether they join the three is a question for the user.
- An editor that cannot ask (a call with no minibuffer) opens the
  question all the same, as `delete-file` does.
