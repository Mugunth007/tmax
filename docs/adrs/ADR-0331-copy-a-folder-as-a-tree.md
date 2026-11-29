# ADR-0331 — A folder is copied as a tree; links inside are not followed; a destination inside the source is refused

**Issue:** #369 · **Spec:** [SPEC-341](../specs/SPEC-341-copy-file-folder.md)
**Status:** accepted · **Date:** 2026-11-29

## Context

`file-copy` called `copyFileSync`, which fails on a folder. `C` in dired
and `M-x copy-file` on a folder said "failed to copy" and made nothing.
The issue asks for a recursive copy and for two rules to be written down
(links inside the folder; a folder inside its own destination).

## Decision

1. **A folder is copied as a tree** by the primitive (`fs.cpSync`,
   recursive). T-Lisp keeps the command: the prompts, the refusal of a
   taken destination, the report.
2. **A link inside the folder is copied as a link, not followed.** No
   loop can arise, and nothing outside the folder is pulled in. The
   target text of the link is copied as it is (`verbatimSymlinks`, as
   `cp -R` does). A link written with a RELATIVE target to something
   inside the folder leads to the copy. A link written with an absolute
   target keeps naming the file it named: the original. A relative link
   to something outside may lead elsewhere from a copy at another depth.
3. **A source that is a link to a folder is copied as the folder it
   leads to.** The source is read through its links; dired already
   treats a copy as following the link.
4. **A destination that is the source or inside it is refused**, with
   the message "the destination is inside the source". It is judged on
   the real paths (the links of the existing part resolved), so a link on
   the way cannot hide it.
5. **The destination is written where its path really leads**, read
   component by component as the kernel reads it: a link is resolved as
   soon as the path reaches it, a later `..` is the parent of what the
   path has reached (after anything but a folder it is ENOTDIR: no
   path), and the last name is kept as written. (Bun's
   folder copy reads `link/..` on the written characters and wrote into
   another folder; `path.resolve` folds `..` and named another folder.)
   A `..` after a missing or dead component is ENOENT: the copy fails.
6. **The copy is made under a name of its own and published in a step
   that cannot replace anything.** A folder `mkdtemp` makes next to the
   destination holds the copy. A file is published with `link` (it
   fails when the name is taken); a folder by claiming the name with
   `mkdir` and moving the copy over that claim. So a copy that fails
   half-way can remove only what it made itself, the primitive writes
   over no existing destination. For a file there is no moment between a
   look and a move (`link` is one call). For a folder one window stays,
   and no call Node gives closes it: an empty folder put at the name by
   somebody else in the instant between the check and the move (one
   system call) would be replaced by the move. The copy keeps the mode
   of its source. The asynchronous path does the same. The inside-test
   (rule 4) is made on where the two paths really lead, never on the
   written characters.
7. **A path names what the kernel names** (the rule of #376): a link is
   read before a later `..`, so `a/link/..` is the parent of the folder
   the link leads to. The source is read that way (`realpathSync.native`
   on the whole, existing source) and the destination as rule 5 says.
8. **The three protected folders are refused as a source.** `/`,
   `$HOME` and the working folder, judged by what the path names as
   `delete-directory` judges it (`file-ops-destructive-p`), are not
   copied: "a protected folder is not copied".

## Consequences

- A link cannot smuggle a destination into the source (rule 4 sees it),
   and a link cannot make a destination look inside the source when it
   leads to a different tree: that copy is allowed.
- A link inside the folder that points outside the folder with a
  relative target can lead elsewhere from a copy at another depth (the
  behaviour of `cp -R`). An absolute link into the source still names
  the original after the copy.
- The missing parent folders of a folder destination are made.
- `file-copy` returns `false` for a copy it could not make (as before,
   #361) and an error for the refusal of rule 4; `copy-file-do` turns the
   error into a message.
- The copy of a large tree is synchronous in the sync path of the
  primitive, like every other file primitive.
- Rule 7 keeps things as they were: those folders could not be copied
  before (no folder could). Whether a copy of the home folder should be
  allowed is a rule for the user (the report names it).
- The inside-test of rule 4 and the write use the same reading of the
  destination, so a destination that passes the test is the one written.
- `file-copy` no longer writes over an existing destination when it is
  called directly (before, `copyFileSync` replaced a file). The command
  already refused such a destination.
- A destination written with a trailing slash asks for a folder: a
  plain file is not copied there (the kernel would refuse it too).
