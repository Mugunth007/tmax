# SPEC-342 — In a scrolled row, the block cursor sits on the cursor's character (#382)

## Goal

A row that the editor has scrolled sideways starts with the `«` marker,
which takes the first cell. The block cursor was painted at the cursor's
cell of the row WITHOUT that marker, so it sat one cell to the left of
the cursor's character (on the `«` when the cursor was on the first
scrolled character). The hardware cursor had the same error.

## What was found

`renderSingleWindow` (`src/frontend/render/buffer-lines.ts`) computes
the cursor's cell in the row as `cursorCell - viewportLeft`, and paints
the block with `renderWithBlockCursorAnsi(row, cell)` — on a scrolled row
whose text begins with `«`. The cell did not count the marker, in both
branches (with and without a highlight). `getCursorScreenOffset` made
the same omission for the hardware cursor.

A second error, found by the first grade: the slice keeps whole
characters only, so a cut that falls inside a wide character drops that
character and the row starts one cell further right than the cut that was
asked for. The cursor's cell was counted from the asked cut, and the block
sat one character right of the cursor's (`retainedScroll` counts from
where the row really starts).

A third, in the branch with a highlight: the highlight spans of a
scrolled row were moved by the scroll in CELLS, while a span is given in
string indexes — and the `«` the row starts with was not counted. With a
wide character before the cut the colour sat one character left of its
text. A span is now cut to the text the row shows (in string indexes,
taken from the slice itself), dropped when it is not shown at all, and
moved past the marker. The marker itself is never coloured.

## Completion criteria

- [x] The block sits on the cursor's character in a scrolled row: for a
      cursor at the first scrolled column, in the middle, and on the last
      character; with and without a gutter; with and without the `»`
      marker.
- [x] The same with a highlight that crosses the cut, given as an
      explicit span: the block is on the cursor's character, the colour
      covers the shown highlighted characters and not the marker, and no
      colour code is printed as text.
- [x] A highlight that lies before the cut, or ends exactly at it,
      leaves no colour in the row; one that starts at the cut colours the
      shown characters from the first; in a row with a wide character
      before the cut the colour sits on its own characters; one that goes
      on past the right edge colours the shown characters and not the `»`.
- [x] The hardware cursor (`getCursorScreenOffset`) is on the same cell
      as the block.
- [x] An unscrolled row is as before (no marker, the block on the
      cursor's cell).
- [x] A cut inside a wide character: the row starts after it, and the
      block is on the cursor's character (the cursor after the wide
      character; on it; the cut at its first cell). A cut at a combining
      mark drops the base with it.
- [x] A narrow screen, where the scrolled row ends with `»`: the block is
      on the cursor's character while it is shown, and on the `»` when
      the cursor lies past the right edge.
- [x] In a split screen the focused pane is scrolled like a single window:
      its block is on the cursor's character.
- [x] Typecheck passes for the four projects.
- [x] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

Done on 2026-11-29: the full unit suite on `413ae270` gave 5922 pass,
16 fail, the known set of #345 and nothing else. `tmax-use` gave 57
passed, 5 failed: the two known ones (#343, #344); `vim-parity-motions`
and `which-key`, which pass alone (load); and `embedded-save`, which
fails on main too (before this change).

## Tests

`test/unit/scrolled-row-block-cursor.test.ts` (23 tests).

This is a plain bug fix inside the rule of ADR-0323 (the painted block
cursor and the hardware cursor walk visual widths): no new ADR.
