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
   are identities, not bytes. The destination is bound to the place it
   names when the warning opens: a relative one counts from the working
   folder of that moment and keeps that meaning, whatever the working
   folder becomes while the question is open (round 9).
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
- [ ] For `/` the PREDICATE is tested (it names it), and (round 8) the
      commands are driven on `/` in ONE form only, by the decision of the
      user of 2026-11-30 (a comment on the issue): "Stubbed only" — both
      file primitives of the test's editor are replaced by stubs that
      record the call and do nothing, and a probe proves first that the
      stubs are in place. Nothing touches the disk. This is an exception
      to the rule never to drive a destructive operation on `/`, and
      only in this form.
- [ ] (Round 8) The matrix folder × command × door: the home folder, the
      working folder (a private folder that is the process's working
      folder for the row) and `/`, each with rename and copy, by code,
      through the prompts and from dired where that door can deliver the
      source. `/` has no cell through the prompts (a typed `/` is
      completed to the first entry under it) and none from dired (`/`
      cannot be an entry of a listing). Every cell runs with both
      primitives stubbed and proven, and is red on main.
- [ ] (Round 9) A relative destination named in one working folder,
      with the working folder changed while the warning is open: `yes`
      calls the primitive with the destination of the FIRST folder, for
      rename and for copy — seen to fail first on the code of round 8.

- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).
