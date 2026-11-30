# SPEC-343 — A protected folder as the source of a rename or a copy asks first (#387)

## Goal

`rename-file-do "~" "<dest>"` moves the home folder without a word. The
fix of #376 closed one way to reach a protected folder (through a link
and `..`); the direct form was never guarded. The same holds for `/` and
for the working folder, and for the source of `copy-file`.

The user decided on 2026-11-29 (in the issue): "perhaps give a warning
and confirmation".

## Rule

When the source of a rename — and of a copy — is the home folder, `/` or
the working folder, named directly or through a path, the command does
not run at once:

1. It shows a warning that names the folder (which of the three it is,
   and its path as given) and what will happen: moved or copied, and
   where.
2. Only the exact word `yes` carries it out. Anything else, and Enter
   on the empty input, cancels (the rule of #372: the question opens
   empty).
3. The question is asked after the other refusals (an empty path, a
   source that is not there, a destination that is taken): a command
   that is refused anyway does not ask.
4. `yes` carries out what the warning said, and only that: the source
   must still be the entry it was when the question opened, it must
   still denote the folder it denoted (a link left in place while what
   it leads to was replaced is a change), and the destination must
   still be free. Otherwise the command refuses and says why. These
   are identities, not bytes.
5. An answer handler works only for the question that is being
   answered — Enter pressed on the live question. Called by hand, or
   after its question was cancelled or replaced, it refuses. What the
   question promised is kept privately by the module that asked, bound
   to that opening; nothing in the session of the question can change
   it while it is open. (Round 2 and round 3: the same holds for the
   two confirms that already existed, `delete-file` and
   `delete-directory`, whose deletion policy does not change.) The
   authority of an answer lasts for its accept call only: when that
   call fails — the accept function replaced by one that signals an
   error, a failure while the question is closed — before or after the
   handler took it, no later call can act. (Round 4; the cleanup form
   `unwind-protect`, ADR-0333.)
6. What a command answers is an OUTCOME — a list of exactly two
   strings: asked, ran, or refused, and what was said — never a value a
   caller must guess from; any other value is not an outcome. A caller with a follow-up
   (dired refreshes its listing) does it once the work is done: through
   the function it passed when the command asked first, at once when
   the command ran at once; never while the question is open, and
   never after a refusal. (Round 2, the coach's class 4.)

The rule holds wherever the two commands are called from: the prompts
(`rename-file`, `copy-file`), dired (`R`, `C`) and code that calls
`rename-file-do` / `copy-file-do`.

## Completion criteria

- [ ] A test for the home folder and each command, seen to fail first,
      in a private HOME: the warning is shown, names the folder and the
      destination, and nothing has moved or been copied while it is
      shown.
- [ ] Enter on the empty input cancels; `no`, `y` and `YES` cancel;
      nothing has moved or been copied.
- [ ] `yes` carries it out: the folder is moved (renamed) to the
      destination the warning named.
- [ ] The source replaced while the question is open: refused, and the
      replacement is not moved.
- [ ] The destination taken while the question is open: refused.
- [ ] A source that is not protected does not ask (a plain file, an
      ordinary folder): the command runs at once, as before.
- [ ] A command that is refused anyway does not ask: a destination that
      is taken, a source that is not there.
- [ ] A path that names the home folder through a link asks too.
- [ ] In dired, `R` and `C` on a protected folder ask, and the listing
      does not say "done" before the answer.
- [ ] For the WORKING folder the commands are driven (round 7) on a
      private folder the test file makes and makes the process's working
      folder for the length of one row, with both primitives of that
      editor replaced by stubs: seen to fail first on main (the command
      reached the stub at once, with no question).
- [ ] For `/` the PREDICATE is tested (it names it); the commands are
      NOT driven on `/` — a failing run would move it (the safety rule of
      the test of #376, kept by the owner's order for this issue: never,
      not even to see a test fail). `rename-file` and `copy-file` on `/`
      as the source are therefore not tested at the command; the
      criterion above ("a test for each of the three folders and each
      command") is met for four of the six combinations and NOT for
      these two.
- [ ] OPEN — FOR THE USER: may the two rows for `/` be run with `/` as
      the source when both primitives of the test's editor are stubs
      that never call the real ones, verified installed before the
      command runs (also on the earlier code)? Until the user answers,
      the two rows are not written.
- [ ] Whether `/System/Volumes/Data` joins the protected trees on macOS
      is put to the user in the report (measured: what the predicate
      says of it today).
- [ ] `delete-directory` is not changed: whether it asks instead of
      refusing is not decided.
- [ ] (Round 2) The folder the source DENOTES is checked at `yes` too:
      a link to the home folder whose referent is replaced while the
      question is open makes no rename call and no copy call — direct
      and from dired.
- [ ] (Round 2) The work is proven by the call, not by a message: the
      filesystem primitive of the test's editor is a spy; `yes` makes
      exactly one call with the operands the warning named, every
      other answer and every refusal makes none.
- [ ] (Round 2) For each of the three confirms (the warning,
      `delete-file`, `delete-directory`) and each way a question ends
      or is left behind (Escape, C-g, another command's prompt, a
      buffer change, a buffer kill): the handler called by hand with
      `yes` does nothing — also while its question is still open; the
      question then answered through Enter acts once, on its own
      operands; a replay does nothing.
- [ ] (Round 2) `rename-file-do` and `copy-file-do` answer an outcome
      (asked, ran, refused), read by `file-ops-outcome` and
      `file-ops-said`; any other shape reads as no outcome.
- [ ] (Round 3) While a question is open, its session can be rewritten by
      code (the destination, the verb, the source with both identities,
      the path of a delete, the kind of a delete-directory, the number
      of the opening, the accept function): `yes` does what the WARNING
      said or refuses — never what the session says.
- [ ] (Round 3) A prompt opened by hand for a file-ops handler — with no
      question of the editor, or in place of a cancelled one with its
      session copied onto it — authorizes no work and no follow-up.
- [ ] (Round 4) The accept function of a confirm replaced by one that
      signals an error before the handler takes its number; Enter; the
      handler called by hand with `yes` does nothing — and the same after
      a failure while the question is being closed — for the rename
      warning, the copy warning, `delete-file` and `delete-directory`.
      The error is still observable.
- [ ] (Round 4) `unwind-protect` in the evaluator: the cleanups run on a
      return, an error, a `return-from`, a host exception; the body's
      error is the same object; a cleanup's failure when the body
      succeeded is the answer; tail calls inside the body still are
      tail calls — through both entry points.
- [ ] (Round 5) One precedence rule for `unwind-protect`, every cell of
      the matrix of three exits of the body by three exits of a cleanup:
      the body's throw goes on; else the body's error object; else the
      first failure of a cleanup (an error does not stop the cleanups
      after it, a throw does); else the body's value. The quit signal
      as the body survives a cleanup that throws.
- [ ] (Round 3) An outcome is a list of exactly two strings: a list with
      a third element is not one; dired refreshes for a valid
      `file-ops-ran` only and says nothing for a value that is not a
      string.
- [ ] (Round 2) In dired, the listing is refreshed exactly once the
      work is done (after a confirmed action and after an immediate
      one) and never while the question is open, after a cancel, or
      after a refusal.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).
