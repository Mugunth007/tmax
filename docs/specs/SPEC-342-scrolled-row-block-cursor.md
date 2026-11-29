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

## Completion criteria

- [ ] The block sits on the cursor's character in a scrolled row: for a
      cursor at the first scrolled column, in the middle, and on the last
      character; with and without a gutter; with and without the `»`
      marker.
- [ ] The same with a highlight: the block is on the cursor's character,
      and no colour code is printed as text.
- [ ] The hardware cursor (`getCursorScreenOffset`) is on the same cell
      as the block.
- [ ] An unscrolled row is as before (no marker, the block on the
      cursor's cell).
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

## Tests

`test/unit/scrolled-row-block-cursor.test.ts` (10 tests). On main 9 fail,
each by one cell.

This is a plain bug fix inside the rule of ADR-0323 (the painted block
cursor and the hardware cursor walk visual widths): no new ADR.
