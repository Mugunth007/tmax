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
   must still be the entry it was when the question opened, it must
   still denote the folder it denoted (a link left in place while what
   it leads to was replaced is a change), and the destination must
   still be free. Otherwise the command refuses and says why. The
   source is not asked about again. The destination is bound to the
   place it names when the warning opens: a relative one counts from
   the working folder of that moment and keeps that meaning while the
   question is open (round 9); and the folder it lies in must be the
   same readable folder at the opening and at `yes` — read through the
   path as the filesystem reads it, so a link in the path retargeted, a
   folder replaced, removed or absent at the opening, or `~` come to
   mean another folder is a refusal (round 10, the coach of round 9).
5. An answer handler works only for the question that is being
   answered — Enter pressed on the live question. Called by hand, or
   after its question was cancelled or replaced, it refuses and does
   nothing.
6. The two commands answer an outcome — asked, ran, or refused — not a
   string a caller must guess from.

The question is asked in `rename-file-do` and `copy-file-do`
(`src/tlisp/core/commands/file-ops.tlisp`), so every caller gets it: the
prompts, dired's `R` and `C`, and code. The work itself moved into
`rename-file-run` and `copy-file-run`, which never ask.

Which of the three a protected path is, is answered by one function,
`file-ops-protected-name`; it judges as `file-ops-destructive-p` judges
(by identity first, then by `file-realpath`), so the two cannot
disagree.

**What a command answers.** `rename-file-do` and `copy-file-do` answer
a list whose first element says what became of the command and whose
second is what the status line was told: `("file-ops-asked" …)` while
the question is open, `("file-ops-ran" …)` when the work was done or
was attempted and failed, `("file-ops-refused" …)` when nothing was
done. `file-ops-outcome` and `file-ops-said` read it; any other shape
is not an outcome. A caller with a follow-up does it once the work is
done, and only then: through the function it passes as the third
argument when the command asked first (the answer calls it), at once
when the command ran at once — never while the question is open, and
never after a refusal. Dired refreshes its listing that way
(`dired-after-file-op`). The follow-up is a function VALUE, not a name:
the `file-ops` module does not see dired's functions.

**The question's identity.** A confirm of `file-ops` — this warning,
`delete-file`, `delete-directory` — is opened by `file-ops-open-confirm`.
What the question promises (the path, the kind, the source, the entry's
identity, the folder it denotes, the destination, the follow-up) and
which handler answers it are kept in ONE record that is private to the
module (`file-ops-pending`): it is not exported, no function returns it,
and nothing in the session of the question carries an operand — a
session can be read and rewritten by any code while the question is
open. The record is bound to the OPENING of its question by a number the
minibuffer gives each opening and keeps to itself
(`minibuffer-opening`). A handler acts only when its question is being
answered: the dispatch hands that number out once
(`minibuffer-take-answer`), and `file-ops-take-question` gives the
record out only when the number is the record's and the handler is the
record's. So a handler called by hand gets nothing (and takes nothing:
its question may still be open); a handler called after its question was
cancelled or replaced gets nothing (no later opening has that number);
a prompt opened by hand with a file-ops handler as its accept function
gets nothing (its number is its own); and an operand written into the
session changes nothing, because none is read from there. An altered
session can do no more than make the answer refuse. Before this, the
operands lived in the session (round 2) and code could rewrite the
destination while the warning was open; before that, in module
variables with no binding to the question (round 1), and Escape left
the pending path of `delete-file` behind for a later `yes`.

This is a confirmation-integrity rule, not a sandbox against T-Lisp:
code can call `rename-file-run`, `copy-file-run` or a filesystem
primitive without any question, and it can answer an open question by
driving the keys.

**What an outcome is.** A list of exactly two strings: one of the three
names and what was said. Any other value is not an outcome.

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
- The checks at `yes` are identities, not bytes: a file edited in place
  inside the folder is not seen, and the check and the move are two
  steps, not one atomic operation.
- A buffer change or a buffer kill does not end an open question (it
  stays open until it is answered or cancelled); a handler cannot
  profit from it — only Enter on that question authorizes the work.
- A prompt cancelled with Escape says nothing: the status line keeps
  its last note (`… waiting for a confirmation`) until the next
  message, as after any cancelled prompt.
- `minibuffer.tlisp` gains two functions, `minibuffer-opening` and
  `minibuffer-take-answer`: each opening of a question has a number that
  the minibuffer keeps to itself, and an accept function can compare the
  number of the opening being answered with its own. That number exists
  for the length of the accept call only: the call is under an
  `unwind-protect` whose cleanup clears it, so a dispatch that fails —
  before or after a handler took its number — leaves nothing a later
  call can use (round 4; ADR-0333 adds the form). No other prompt's
  behaviour changes; an accept function's error goes on as it did.
- The tests prove the work by the call: the filesystem primitive of
  the test's editor is replaced by a spy that records every call with
  its operands.
