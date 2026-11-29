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
   source is not asked about again.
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
`delete-file`, `delete-directory` — is opened by `file-ops-open-confirm`:
it gives the question an identity no other question of the module has,
and writes what the question promises (the path, the kind, the source,
the entry's identity, the folder it denotes, the destination) into the
session of the question (`minibuffer-set-mark`), not into a variable of
the module. Nothing outlives the question: cancelled, replaced or
abandoned, its record is gone with its session. `minibuffer-accept`
keeps the session it is dispatching known for the length of that one
call, and a handler TAKES it once, first thing
(`file-ops-take-question` → `minibuffer-take-answer`): it acts only
when the session handed out is one whose handler it is. The session is
gone from the dispatch before any of the handler's own work runs, so a
failure cannot leave it there. Nothing is caught around an accept
function to achieve this: a `condition-case` there caught the editor's
quit signal and re-raised it as another error, and `M-x editor-quit`
no longer quit (found by the neighbouring tests before the grade). An answer handler
receives only the answer, so no secret token could reach it through its
argument: the dispatch itself is the authorization. Before this, Escape
left the pending path of `delete-file` in a module variable, and
`delete-file-do` called with `yes` deleted it.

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
- `minibuffer.tlisp` gains two functions, `minibuffer-set-mark` and
  `minibuffer-take-answer`, and `minibuffer-accept` keeps the session
  being answered for the length of its accept function's call. No other
  prompt's behaviour changes; an accept function's error goes on as it
  did.
- The tests prove the work by the call: the filesystem primitive of
  the test's editor is replaced by a spy that records every call with
  its operands.
