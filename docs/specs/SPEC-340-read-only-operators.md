# SPEC-340 — The operators of normal and visual mode respect `buffer-set-read-only` (#341)

## Goal

A buffer flagged with `buffer-set-read-only` (a generated one such as
`*Help*`, `*Info*`, `*Dired*`; a file opened with `find-file-read-only`)
must not be changed by any normal-mode or visual-mode key. Before this
change the flag was asked by five primitives only, so `D`, `J`, `cw`, `p`
— and with them `dw`, `~`, `S`, `C`, `r`, `>>`, `<<`, `gUU`, `d$`, `c$`,
`R`, the visual `d`/`c`/`x`/`r`/`~`/`>`/`u`/`U` and a paste — changed
such a buffer anyway. A listing whose rows no longer match its data can
then act on the wrong row.

## What was found

- The check lived in `buffer-insert`, `buffer-append`,
  `buffer-insert-at-position` and `buffer-delete-range`
  (`src/editor/api/buffer-ops.ts`) and nowhere else. The operators that
  refused (`x`, `dd`, `daw`, `dG`, `guu`) are those that go through one of
  these; the others go through `delete-to-line-end`, `delete-word`,
  `change-word`, `paste-after`, `buffer-replace-range`, `indent-apply-line`
  and the visual primitives, which did not ask.
- The set of read-only names was private to the buffer-ops factory. The
  other factories had no way to ask.

## Completion criteria

- [x] `test/unit/read-only-operators.test.ts`: for each row of the table
      (the four keys of the issue, the keys measured on `*Info*`,
      `*Help*` and `*Dired*`, those found by the same measurement on a
      plain buffer, and `diw`), the keys pressed in a read-only buffer
      change no text and the status says "read-only"; the same keys
      pressed in a writable buffer change the text (38 rows, 76 tests).
- [x] The primitives T-Lisp calls answer `Buffer is read-only` and change
      nothing: `delete-to-line-end`, `delete-word`, `change-word`,
      `change-to-line-end`, `buffer-replace-range`, `indent-apply-line`,
      `transpose-chars`, and the text-object primitives
      (`delete-inner-word`, `delete-around-word`, `change-inner-paren`,
      `change-around-double-quote`). `yank-pop` is refused before the
      kill ring turns.
- [x] The flag is per editor and per buffer (another buffer of the same
      editor and another editor stay writable).
- [x] The dired writer primitives refuse any read-only buffer, and the
      dired commands still mark, unmark and refresh their listing (which
      stays read-only).
- [x] A paste from a named register (`"a p`, `"a P`) is refused and leaves
      the unnamed register as it was; the prefix belongs to the refused
      command, so the next plain paste reads the unnamed register.
- [x] After a refused operator — with a count (`3D`, `2J`, `3~`, `2>>`,
      `3r x`, `2cw`, `3p`), with a register (`"a p`), with a character
      typed after it (`cw`, then `Z`), and `S` and `cc` — text, mode,
      cursor and the registers are those of an editor that never got the
      keys, and the next command gets no count, no operator and no
      register from it. `cG` is refused and leaves the registers as they
      were (its cursor goes where the operator would have acted).
      `S`, `cc` and `cG` put the line into the unnamed register before
      they change it; they ask before that write (found in the sixth
      grading round: a refused `S` replaced the register).
      `R` enters replace mode and stays there; every character typed is
      refused and says why, and text and cursor are as they were.
- [x] The code that renders a generated buffer still works: it lifts the
      flag around its own write (`buffer-set-read-only nil`, write,
      `buffer-set-read-only t`), and `buffer-append-to` still writes
      another buffer by name.
- [x] The pin "known gap, NOT this item: cw changes the text of a
      read-only buffer" in `test/unit/info-keyboard.test.ts` is replaced
      by a guard on the real manual.
- [x] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

  **Not met to the letter (2026-11-29, on `d409e518`, main `b501b897`).**
  Two runs of the full unit suite gave 6094 pass and 18 fail (6113 tests,
  378 files): the known set of #345 and two more each time, all in files
  this change does not touch.
  - `server-observability.test.ts`: setup hooks that timed out (27 and 28
    seconds, load 41). They pass alone.
  - `memoryPressure clears the interpreter parse cache`: a timeout at 30
    seconds (load 59). It passes alone.
  - `#301 … the banner is drawn over a terminal`
    (`reconnect-tui.test.ts`): after a resize the banner row is empty. It
    fails alone, and on an export of main too.

  `tmax-use` gave 59 passed, 3 failed: the two known ones, and
  `embedded-save` ("did not reach normal mode within 3000ms"), which
  failed alone in 2 of 3 runs and on an export of main during #382.

  The issue was landed with this box open; the evidence is in
  `GRADE/341/` of the burn-down worktree (not committed).

## Not in this change

- `:w` on a read-only buffer writes the file (measured: the file on disk
  was replaced by the buffer's text, and the status said "Saved"). The
  issue scopes the fix to the operators. The user decided on 2026-11-29
  (#388): `:w` refuses and `:w!` writes. That is #388's change, not this
  one.
- `R` enters replace mode, and every typed character is then refused —
  the same as `i`, which enters insert mode and has every typed
  character refused. `cw`, `C`, `S` and `s` leave the editor in normal
  mode. Whether `R` should refuse and stay in normal mode too is a
  question for the user, not decided here.
- Found on the way: `Ctrl-v j d` and `Ctrl-v j c` change nothing on a
  writable buffer either.
- Asked too: the five dired writer primitives (`dired-insert-lines`,
  `dired-insert-listing`, `dired-toggle-mark`, `dired-mark-rows`,
  `dired-refresh`). The dired commands lift the flag around their own
  writes (`dired-with-writable`): a mark can be set and removed on the
  read-only listing, and a refresh keeps it.
- Not asking, on purpose: `buffer-append-to` (it writes a buffer BY NAME and lifts the flag for
  its target, also when that buffer is the one shown: the log of
  `*Messages*` is written whatever buffer is displayed).
- A refused operator leaves the undo bookend it opened with `undo-begin`
  uncommitted. That was already so for `x` and `dd`; not changed.
