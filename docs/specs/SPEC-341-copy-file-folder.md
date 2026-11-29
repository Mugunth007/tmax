# SPEC-341 — `copy-file` copies a folder as a tree (#369)

## Goal

In dired, `C` on a folder made no copy, and so did `M-x copy-file` on
one: the primitive `file-copy` used `copyFileSync`, which fails on a
folder. Now the folder arrives at the destination with everything inside
it.

## What the issue asks, and the rule taken

| The issue asks | The rule |
|---|---|
| A recursive folder copy: the folder and everything inside arrives | `file-copy` copies a folder as a tree (`fs.cpSync`, recursive). |
| The destination rules stay: refuse a destination entry of that name, link or not; refuse a source changed after the prompt opened | Unchanged (`copy-file-do` and `dired-copy-accept`). |
| Say what happens with a link inside the folder, and test it | A link INSIDE the folder is copied as a link and is not followed: no loop, and nothing outside the folder is pulled in. Its target text is copied as it is (as `cp -R` does). A link written with a relative target to something inside the folder leads to the COPY; a link written with an absolute target keeps naming the file it named (the original). |
| Say what happens with a folder inside its own destination, and refuse it | A destination that is the source or inside it is refused: "the destination is inside the source". It is judged on the real paths, so a link on the way is seen. |
| Tests for each case | `test/unit/copy-file-folder.test.ts`, and two primitive tests in `test/unit/file-primitives.test.ts`. |

More rules of the copy, taken because the issue left them open:

- A source that is a link to a folder is copied as the folder it leads to
  (dired already says "copying follows the link").
- A copy that fails half-way removes what it made, and only that (a link
  of the user's that leads nowhere is not removed). The missing parent
  folders of a FOLDER destination are made (a plain file still needs its
  folder). The destination is written where its path really leads, read
  component by component as the kernel reads it (a link is read before a
  later `..`; its own last name is kept as written). A `..` after a
  missing component or a link that leads nowhere is a path the kernel
  answers with ENOENT: the copy fails and nothing is made.
- The copy is made under a name of its own next to the destination and
  published under the destination's name at the end, in a step that
  fails when the name is taken (a file with `link`; a folder by claiming
  the name with `mkdir`, then moving the copy over that claim). So a
  failed copy removes only what it made, the primitive writes over no
  existing destination — a plain file neither — and there is no moment
  between a look and a move. The asynchronous path does the same.
- The copy has the mode of its source (the root folder of a copied tree
  too). A destination written with a trailing slash asks for a folder: a
  plain file is not copied there.
- The inside-test is made on where the two paths really lead, never on
  the written characters (`src/link/../copy` is another folder when the
  link leads out of the source).
- What a path NAMES follows the kernel, the rule of #376: a link is read
  before a later `..`, so `a/link/..` is the parent of the folder the
  link leads to. The source is read that way; the destination is written
  as it was given.
- The three protected folders (`/`, `$HOME`, the working folder — by
  what the path names, as `delete-directory` judges it) are refused as a
  SOURCE: "a protected folder is not copied". They could not be copied
  before (a folder could not be copied at all); they still cannot.

## Completion criteria

- [ ] A folder is copied with a file, an inner folder and its file; the
      original stays. An empty folder is copied as an empty folder.
- [ ] A destination whose parent folders do not exist yet is made with
      them.
- [ ] A link inside the folder is copied as a link (relative and
      absolute) with its target text as it was; a link written with a
      relative target to something inside the folder leads to the copy,
      and one written with an absolute target keeps naming the original.
- [ ] A source that is a link to a folder is copied as the folder.
- [ ] A plain file is still copied (the test that existed, and one more).
- [ ] A destination whose name is taken is refused for a folder, a file,
      a link and a dangling link; nothing is overwritten.
- [ ] A destination inside the source is refused when written plainly,
      through `..`, deep inside, and through a link on the way; nothing
      is made there. A source that merely leads into the tree through a
      link is not refused.
- [ ] A source written as a link and then `..` names the folder behind
      the link; a destination written that way is written where the
      kernel puts it — for a plain file and for a folder, also when an
      unrelated folder sits where the written characters point.
- [ ] A protected folder as the source is refused and not copied.
- [ ] A destination inside a folder whose name merely starts with two
      dots (`..hidden`) is seen as inside; on a case-insensitive disk a
      destination spelled with another case is seen as inside too.
- [ ] `file-copy` does not remove a destination link that leads nowhere
      when it refuses.
- [ ] A destination whose path goes up through a missing or a dead
      component (`missing/../copy`, `dangling/../copy`) fails and makes
      nothing.
- [ ] No staging name is left next to the destination; a copy that fails
      half-way removes the parent folders it made; the primitive writes
      over no existing destination (a file, a link to a folder); the
      asynchronous path copies a folder and refuses a taken destination.
- [ ] A destination that looks inside the source on paper only
      (`src/link/../copy`, the link leading out of the source) is copied.
- [ ] A copied folder keeps the mode of its root; a copied file its mode.
- [ ] A destination with a trailing slash takes a folder and refuses a
      plain file.
- [ ] `file-copy` itself answers the refusal as an error (the message
      says "inside the source") and still answers a plain `false` for a
      missing source.
- [ ] In dired, `C` on a folder copies it and the listing shows the copy.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).
