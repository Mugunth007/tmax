# ADR-0331 — A folder is copied as a tree; links inside are not followed; a destination inside the source is refused

**Issue:** #369 · **Spec:** [SPEC-341](../specs/SPEC-341-copy-file-folder.md)
**Status:** accepted · **Date:** 2026-11-29

## Context

`file-copy` called `copyFileSync`, which fails on a folder. `C` in dired
and `M-x copy-file` on a folder said "failed to copy" and made nothing.
The issue asks for a recursive copy and for two rules to be written down
(links inside the folder; a folder inside its own destination).

Five grading rounds found one example after another of the same few
kinds of defect: a destination path read differently from the kernel, an
entry that a copy could remove or write over because of when it looked,
a test or a comment that claimed more than it checked. This record
describes the rules that close each kind as a whole.

## Decision

1. **A folder is copied as a tree, entry by entry.** One procedure
   decides every call the copy makes (`copySteps` in
   `src/editor/api/file-ops.ts`); two drivers perform the calls, one with
   the synchronous functions of `fs` and one with the promise functions.
   So the synchronous and the asynchronous way of the primitive make the
   same calls in the same order. T-Lisp keeps the command: the prompts,
   the refusal of a taken destination, the report.
2. **A link inside the folder is copied as a link, not followed.** No
   loop can arise, and nothing outside the folder is pulled in. The
   target text of the link is copied as it is, as `cp -R` does. Where the
   link leads FROM THE COPY follows from its text:
   - a relative text that stays inside the folder leads to the copy of
     what it names;
   - an absolute text keeps naming the file it named: the original;
   - a relative text that leaves the folder — to the outside, or out and
     back in by the folder's name — names what it named before: the
     original, or whatever is at that place beside the copy.

   A pipe, a socket or a device inside the folder is not copied.
3. **A source that is a link to a folder is copied as the folder it
   leads to.** The source is read through its links; dired already
   treats a copy as following the link.
4. **A destination that is the source or inside it is refused**, with
   the message "the destination is inside the source". It is judged on
   the real paths, so a link on the way cannot hide it.
5. **A destination is read as the kernel reads it**, by one reader
   (`readDestination`), before anything is made:
   - every component in order: a link is followed as soon as the path
     reaches it, and a `..` after it is the parent of what the path has
     reached by then;
   - `.` and `..` need a folder before them: after a component that is
     not there they are no path (ENOENT), after a plain file ENOTDIR;
   - from the first component that is not there, the rest is kept as
     written: those are the folders a copy of a folder may make;
   - an entry that leads nowhere (a dead link, a loop) and a folder that
     cannot be read are dead ends, not missing components;
   - the last name is not followed: an entry of that name is a taken
     destination, whatever it is (a file, a folder, a link, a link that
     leads nowhere).

   `path.resolve` and `path.join` on the whole path are not used: both
   fold `..` on the written characters. A destination written with a
   trailing `/` asks for a folder. On POSIX a `\` is a character of a
   name.
6. **How the copy is made — three rules.**
   1. *No entry is written over.* Every entry of the copy is made by a
      call that refuses a taken name in the kernel: `mkdir` for a folder,
      `open` with `wx` for a file, `symlink` for a link. The copy has no
      call that moves anything onto a name and none that copies onto a
      name. So there is no look before a write that another process
      could slip an entry into.
   2. *A failed copy removes what it made, and only that.* Every entry
      the copy makes is written down before anything more is done with
      it, with what identifies it (device, inode, time of birth). The
      undo removes an entry only while it is still that entry. An entry
      somebody else put at the name is left alone. An entry somebody put
      INTO a folder of the copy stays with its folder. An entry whose
      identity could not be read is not removed. Every entry that stayed
      is reported, by name.
   3. *A failure is all or said.* A copy that failed and left nothing
      answers `false`. A copy that failed and left something of its own
      behind answers an error that names what stayed; the command shows
      it.

   The modes are the source's. A folder is made with the owner's
   permissions on (so that it can be filled) and gets the mode of its
   source when its content is in, the deepest folders first. A file gets
   the mode of its source through its own descriptor (the umask takes
   nothing).
7. **A path names what the kernel names** (the rule of #376): a link is
   read before a later `..`, so `a/link/..` is the parent of the folder
   the link leads to. The source is read that way (`realpathSync.native`
   on the whole, existing source) and the destination as rule 5 says.
8. **The three protected folders are refused as a source.** `/`,
   `$HOME` and the working folder, judged by what the path names as
   `delete-directory` judges it (`file-ops-destructive-p`), are not
   copied: "a protected folder is not copied".

## The two instants Bun gives no call for

Rule 6 is closed as far as the calls of `fs` allow. Two instants stay,
and both are pinned by a test that says what they are
(`test/unit/copy-file-classes.test.ts`, the last block):

- **Between the call that makes a folder or a link and the call that
  identifies it.** Bun's `mkdir` and `symlink` return no descriptor; the
  identity is read by the next call. A folder removed and replaced in
  that instant is filled as if it were the copy. (A file has no such
  instant: it is identified through the descriptor its own `open` gave.)
- **Between the look and the removal.** "Is it still my entry" and
  "remove it" are two calls. An empty folder of the copy removed and
  replaced in that instant is removed. A folder that is not empty is
  not removed in any case (`rmdir` refuses it), and so whatever was put
  into it stays.

## Consequences

- A link cannot smuggle a destination into the source (rule 4 sees it),
  and a link cannot make a destination look inside the source when it
  leads to a different tree: that copy is allowed.
- The missing parent folders of a folder destination are made, one by
  one; each one the copy made is removed again when the copy fails. A
  plain file still needs its folder.
- A copy of a folder can be seen half-way by another process, as with
  `cp -R`. When the copy fails, what it made is removed; when something
  of it stays, the primitive answers an error that names it, and the
  command shows it after its own words.
- `file-copy` returns `false` for a copy it could not make and left
  nothing (as before, #361); an error for the refusal of rule 4 and for
  a copy that left something behind. `copy-file-do` turns an error into
  a message.
- `file-copy` does not write over an existing destination when it is
  called directly (before this change, `copyFileSync` replaced a file).
  The command already refused such a destination.
- A copy of a large tree takes the time of its files in the synchronous
  way of the primitive, like every other file primitive; the
  asynchronous way awaits each call.
- The three protected folders could not be copied before (no folder
  could). Whether a copy of the home folder should be allowed is a rule
  for the user (the report names it).
