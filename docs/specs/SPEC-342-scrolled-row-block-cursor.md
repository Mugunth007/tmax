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
scrolled row were shifted by the scroll only, not by the `«` the row
starts with — the marker wore the colour of the first shown character,
and the last shown character lost its own. They are shifted by one more.

## Completion criteria

- [ ] The block sits on the cursor's character in a scrolled row: for a
      cursor at the first scrolled column, in the middle, and on the last
      character; with and without a gutter; with and without the `»`
      marker.
- [ ] The same with a highlight that crosses the cut, given as an
      explicit span: the block is on the cursor's character, the colour
      covers the marker and the shown highlighted characters, and no
      colour code is printed as text.
- [ ] The hardware cursor (`getCursorScreenOffset`) is on the same cell
      as the block.
- [ ] An unscrolled row is as before (no marker, the block on the
      cursor's cell).
- [ ] A cut inside a wide character: the row starts after it, and the
      block is on the cursor's character (the cursor after the wide
      character; on it; the cut at its first cell). A cut at a combining
      mark drops the base with it.
- [ ] A narrow screen, where the scrolled row ends with `»`: the block is
      on the cursor's character while it is shown, and on the `»` when
      the cursor lies past the right edge.
- [ ] In a split screen the focused pane is scrolled like a single window:
      its block is on the cursor's character.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

## Tests

`test/unit/scrolled-row-block-cursor.test.ts` (20 tests).

This is a plain bug fix inside the rule of ADR-0323 (the painted block
cursor and the hardware cursor walk visual widths): no new ADR.
