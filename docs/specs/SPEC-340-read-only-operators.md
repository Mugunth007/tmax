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

- [ ] `test/unit/read-only-operators.test.ts`: for each row of the table
      (the four keys of the issue, the keys measured on `*Info*`,
      `*Help*` and `*Dired*`, and those found by the same measurement on
      a plain buffer), the keys pressed in a read-only buffer change no
      text and the status says "read-only"; the same keys pressed in a
      writable buffer change the text (30 rows, 60 tests).
- [ ] The primitives T-Lisp calls answer `Buffer is read-only` and change
      nothing: `delete-to-line-end`, `delete-word`, `change-word`,
      `change-to-line-end`, `buffer-replace-range`, `indent-apply-line`,
      `transpose-chars`.
- [ ] The flag is per editor and per buffer (another buffer of the same
      editor and another editor stay writable).
- [ ] The code that renders a generated buffer still works: it lifts the
      flag around its own write (`buffer-set-read-only nil`, write,
      `buffer-set-read-only t`), and `buffer-append-to` still writes
      another buffer by name.
- [ ] The pin "known gap, NOT this item: cw changes the text of a
      read-only buffer" in `test/unit/info-keyboard.test.ts` is replaced
      by a guard on the real manual.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

## Not in this change

- `:w` on a read-only buffer writes the file (measured: the file on disk
  was replaced by the buffer's text, and the status said "Saved"). The
  issue scopes the fix to the operators. Whether `:w` should refuse is a
  rule for the user: Emacs lets a read-only buffer be saved, Vim refuses
  it without `!`.
- `R` enters replace mode, and every typed character is then refused —
  the same as `i`, which enters insert mode and has every typed
  character refused.
- Found on the way: `Ctrl-v j d` and `Ctrl-v j c` change nothing on a
  writable buffer either.
