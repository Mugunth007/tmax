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

   An entry inside the folder that is neither a file, a folder nor a
   link (a pipe, a socket, a device) makes the copy FAIL, with that
   entry named: a copy cannot make it (rule 6, item 5).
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
6. **How the copy is made.** One procedure decides every call the copy
   makes (`copySteps`); two drivers perform the calls, one with the
   synchronous functions of `fs` and one with the promise functions, and
   neither decides anything — so the two ways of the primitive make the
   same calls in the same order, byte for byte.
   1. *No entry is written over.* Every entry of the copy is made by a
      call that refuses a taken name in the kernel: `mkdir` for a folder,
      `open` with `wx` for a file, `symlink` for a link. The copy has no
      call that moves anything onto a name and none that copies onto a
      name. So there is no look before a write that another process
      could slip an entry into.
   2. *Every entry made is written down first*, before the call that
      identifies it — with its name. When its identity cannot be read,
      the copy fails; the undo does not remove what it cannot tell from
      another's, and names it. The undo removes an entry only while the
      entry AT ITS RECORDED NAME is still the one the copy made (same
      device, inode and time of birth). An entry somebody else put at
      the name is left alone. An entry somebody put INTO a folder of the
      copy stays with its folder. Every recorded name at which an entry
      of the copy stayed, or could not be told from another's, is
      named — and no other: see "What is left to the name of a path".
   3. *The mode of a made folder goes through a descriptor of that
      folder*: it is opened, identified through the descriptor, and
      changed through the same descriptor — so the folder changed is the
      folder identified, whatever sits at the name afterwards. A file is
      identified and given its mode through the descriptor its own
      `open` gave.
   4. *A source entry is found to be the entry it was seen to be* before
      anything is made from it. It is looked at (`lstat`, which follows
      no link and never waits), opened as what it was seen to be — a
      link not followed — and identified through the descriptor. Is it
      another entry, or another kind of entry, the copy fails before
      anything is made from it. A file is read through that same
      descriptor, and closed on every way out. A link inside the source
      is looked at, read, and looked at again: another link there is not
      copied.
   5. *An entry of the source that is neither a file, a folder nor a
      link* — a pipe, a socket, a device, anything else the platform
      knows — makes the copy FAIL, with the entry's path named. Bun has
      no call that makes such an entry, so a copy cannot bring it
      along; the copy does not say "Copied" without it. The entry is
      never opened. This holds inside a folder and for the source
      itself.
   6. *Every byte read is written.* The loop that reads and writes a
      file, one block at a time, lives in the procedure; a driver only
      answers how many bytes it read or wrote. A write that makes no
      progress, or claims more than was asked, fails the copy.
   7. *A failure is said.* A copy that failed and left nothing at its
      recorded names answers `false`. One that left something of its own
      behind at a recorded name answers an error that names it; the
      command shows it. One that was refused (an entry it cannot make)
      answers an error that says why and names the entry. One that was
      both answers ONE error that says both: nothing the copy knows is
      left out of the message.

   The modes are the source's. A folder is made with the owner's
   permissions on (so that it can be filled) and gets the mode of its
   source when its content is in, the deepest folders first, through a
   descriptor of that folder. A file gets the mode of its source through
   its own descriptor (the umask takes nothing). A mode bit the disk of
   the destination does not keep is dropped there, as `chmod` drops it,
   and the copy succeeds with the mode the disk keeps (measured on macOS:
   under `/tmp` a folder's set-id bit is dropped; under the user's own
   temp folder and home folder it is kept). This last is a rule for the
   user, named in the report.
7. **A path names what the kernel names** (the rule of #376): a link is
   read before a later `..`, so `a/link/..` is the parent of the folder
   the link leads to. The source is read that way (`realpathSync.native`
   on the whole, existing source) and the destination as rule 5 says.
8. **A protected folder as a source asks first** (`/`, `$HOME`, the
   working folder): a warning is shown and only `yes` copies it —
   ADR-0332 (#387). This ADR first said the three are refused as a
   source; #387 landed before it, and the later decision of the user
   governs. The question is `copy-file-do`'s and the copy that `yes`
   carries out is `copy-file-run`'s, where a failure of the primitive
   (a destination inside the source) is answered, not thrown.

## What is left to the name of a path

Rule 6 is closed as far as the calls of `fs` allow. Three things are
reached through a name alone, where another process can come between two
calls. All three are written down here, and each is pinned by a test that
says what it is (the last blocks of `test/unit/copy-file-classes.test.ts`
and `test/unit/copy-file-calls.test.ts`):

- **Between the call that makes a folder or a link and the call that
  identifies it.** Bun's `mkdir` and `symlink` return no descriptor; the
  identity is read by the next call. A folder removed and replaced in
  that instant is taken for the copy's, and filled. (A file has no such
  instant: it is identified through the descriptor its own `open`
  gave.)
- **A child is reached through the name of its parent.** A folder of the
  copy replaced while it is filled: what is made after goes into the
  folder that has the name then.
- **Between the look and the removal.** `unlink` and `rmdir` work by name
  only. An entry of the copy removed and replaced between the look that
  says "still mine" and the removal is removed. A folder that is not
  empty is not removed in any case (`rmdir` refuses it), so whatever was
  put into it stays.

What a descriptor closes, for the copy: the mode of a folder is put on
the folder that was identified, never on whatever has the name later.

**Of the copy, its recorded names are all the undo can look at.** A look
at a recorded name says what is at that name then — the copy's entry,
somebody else's, or nothing — and not where the copy's entry is. When
somebody else moves an entry the copy made to another name, the copy
can neither find nor remove it, and does not name it: an empty residue
list says that nothing of the copy stays at its recorded names; it does
not say that no entry of the copy remains elsewhere.

**Of the source**, the same three reach it too, and four more are its own
(each is pinned by a row that says what it is):

- **Its root is resolved by name before the first look.** The primitive
  resolves the source (`realpath`) and the procedure looks at that name
  later: an entry put there before the first look is the source the copy
  sees, and it is copied.
- **The children of a folder of the source are listed through its name**
  (`readdir` works by name only in Bun), and each child is looked at
  through that name. A folder of the source replaced between its
  identification and the listing: its children, as listed then, are what
  is copied. Each child is then opened and identified as the entry it
  was seen to be — so a child replaced after its own look fails the
  copy.
- **A link of the source is read by name.** It is looked at, read, and
  looked at again; the two looks tell a replacement, not an exchange and
  a restoration between the calls.
- **A file of the source changed in place while it is read** is copied
  as it changes. The copy is not a snapshot of the source.
- **A device put in place of a file before its open is opened** before
  the descriptor says it is not a file. (A pipe does not hold the copy:
  the open does not wait. A socket makes the open fail.)

Between the look at a source file or folder and its open, nothing can
come that is not told: the entry opened is identified through its
descriptor and compared with the look.

## Consequences

- A link cannot smuggle a destination into the source (rule 4 sees it),
  and a link cannot make a destination look inside the source when it
  leads to a different tree: that copy is allowed.
- The missing parent folders of a folder destination are made, one by
  one; each one the copy made is removed again when the copy fails. A
  plain file still needs its folder.
- A copy of a folder can be seen half-way by another process, as with
  `cp -R`. When the copy fails, what it made is removed at its recorded
  names; when something of it stays there, the primitive answers an
  error that names it, and the command shows it after its own words.
- A source that holds a pipe, a socket or a device is not copied: the
  copy fails and names the entry. (`cp -R` can make a pipe with
  `mkfifo`; Bun gives no call for it, and a socket's name belongs to a
  live listener.) Whether a copy may instead succeed and say what it
  left out is a rule for the user (the report names it).
- A copy keeps the special bits of the modes of its source (set-id,
  sticky).
- `copyHooks` in `src/editor/api/file-ops.ts` is the one place where a
  test makes the primitive answer a copy that left something behind;
  nothing sets it outside a test.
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
  could). Whether a copy of the home folder should be allowed was a
  rule for the user: #387 decided it (a warning and a confirmation).
