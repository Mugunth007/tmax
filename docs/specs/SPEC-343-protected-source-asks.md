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
   answered — Enter pressed on the live question, and it takes that
   question's session once. Called by hand, or after its question was
   cancelled or replaced, it refuses. (Round 2,
   the coach's class 2: the same holds for the two confirms that
   already existed, `delete-file` and `delete-directory`, whose
   deletion policy does not change.)
6. What a command answers is an OUTCOME — asked, ran, or refused —
   never a string a caller must guess from. A caller with a follow-up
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
- [ ] For `/` and the working folder the PREDICATE is tested (it
      names them); the commands are not driven on them — a failing run
      would move them (the safety rule of the test of #376).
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
- [ ] (Round 2) In dired, the listing is refreshed exactly once the
      work is done (after a confirmed action and after an immediate
      one) and never while the question is open, after a cancel, or
      after a refusal.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).
