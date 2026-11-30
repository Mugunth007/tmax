# SPEC-341 — `copy-file` copies a folder as a tree (#369)

## Goal

In dired, `C` on a folder made no copy, and so did `M-x copy-file` on
one: the primitive `file-copy` used `copyFileSync`, which fails on a
folder. Now the folder arrives at the destination with everything inside
it.

## What the issue asks, and the rule taken

| The issue asks | The rule |
|---|---|
| A recursive folder copy: the folder and everything inside arrives | `file-copy` copies a folder as a tree, entry by entry. |
| The destination rules stay: refuse a destination entry of that name, link or not; refuse a source changed after the prompt opened | Unchanged (`copy-file-do` and `dired-copy-accept`). |
| Say what happens with a link inside the folder, and test it | A link INSIDE the folder is copied as a link and is not followed: no loop, and nothing outside the folder is pulled in. Its target text is copied as it is (as `cp -R` does). A link written with a relative target that stays inside the folder leads to the COPY; one written with an absolute target keeps naming the file it named (the original). |
| Say what happens with a folder inside its own destination, and refuse it | A destination that is the source or inside it is refused: "the destination is inside the source". It is judged on the real paths, so a link on the way is seen. |
| Tests for each case | `test/unit/copy-file-folder.test.ts`, the tables of `test/unit/copy-file-classes.test.ts` and `test/unit/copy-file-calls.test.ts` (their harness is `test/helpers/copy-file-sandbox.ts`), and two primitive tests in `test/unit/file-primitives.test.ts`. |

More rules of the copy, taken because the issue left them open:

- A source that is a link to a folder is copied as the folder it leads to
  (dired already says "copying follows the link").
- The destination is read as the kernel reads it (ADR-0331, rule 5):
  every component in order, a link followed before what comes after it,
  `.` and `..` needing a folder, a missing, dead or unreadable component
  told apart, and the last name not followed.
- No entry is written over: every entry of the copy is made by a call
  that refuses a taken name (ADR-0331, rule 6). Every entry made is
  written down before the call that identifies it. The mode of a made
  folder goes through a descriptor of that folder. A copy that fails
  removes what it made and only that, at the names it recorded; what
  stays there is named in an error.
- The copy has the mode of its source (the root folder of a copied tree
  too). A destination written with a trailing slash asks for a folder: a
  plain file is not copied there. The missing parent folders of a
  folder destination are made; a plain file still needs its folder.
- The inside-test is made on where the two paths really lead, never on
  the written characters (`src/link/../copy` is another folder when the
  link leads out of the source).
- What a path NAMES follows the kernel, the rule of #376: a link is read
  before a later `..`, so `a/link/..` is the parent of the folder the
  link leads to.
- A protected folder (`/`, `$HOME`, the working folder) as the SOURCE
  asks first and is copied only on `yes` — the rule of #387, which
  landed before this issue. This issue first refused such a source
  (a folder could not be copied before it); the later decision of the
  user asked instead, and it governs.

## Completion criteria

- [x] A folder is copied with a file, an inner folder and its file; the
      original stays. An empty folder is copied as an empty folder.
- [x] A destination whose parent folders do not exist yet is made with
      them.
- [x] A link inside the folder is copied as a link (relative and
      absolute) with its target text as it was; a link written with a
      relative target to something inside the folder leads to the copy,
      and one written with an absolute target keeps naming the original.
- [x] A source that is a link to a folder is copied as the folder.
- [x] A plain file is still copied (the test that existed, and one more).
- [x] A destination whose name is taken is refused for a folder, a file,
      a link and a dangling link; nothing is overwritten.
- [x] A destination inside the source is refused when written plainly,
      through `..`, deep inside, and through a link on the way; nothing
      is made there. A source that merely leads into the tree through a
      link is not refused.
- [x] A source written as a link and then `..` names the folder behind
      the link; a destination written that way is written where the
      kernel puts it — for a plain file and for a folder, also when an
      unrelated folder sits where the written characters point.
- [x] A protected folder as the source asks first and is copied only on
      `yes` (#387; this issue first refused it — the row was rewritten
      at the rebase, on the main that holds #387).
- [x] A destination inside a folder whose name merely starts with two
      dots (`..hidden`) is seen as inside; on a case-insensitive disk a
      destination spelled with another case is seen as inside too.
- [x] `file-copy` does not remove a destination link that leads nowhere
      when it refuses.
- [x] A destination whose path goes up through a missing or a dead
      component (`missing/../copy`, `dangling/../copy`) fails and makes
      nothing.
- [x] The asynchronous path copies a folder and refuses a taken
      destination.
- [x] A destination that looks inside the source on paper only
      (`src/link/../copy`, the link leading out of the source) is copied.
- [x] A copied folder keeps the mode of its root; a copied file its mode.
- [x] A destination with a trailing slash takes a folder and refuses a
      plain file.
- [x] `file-copy` itself answers the refusal as an error (the message
      says "inside the source") and still answers a plain `false` for a
      missing source.
- [x] In dired, `C` on a folder copies it and the listing shows the copy.
- [x] **The classes, each as one table** (`test/unit/copy-file-classes.test.ts`,
      every row through the synchronous and the asynchronous way):
  - [x] *The path*: a folder, a link to a folder, a plain file, a link to
        a plain file, a component that is not there, a link that leads
        nowhere, a link loop and a folder that cannot be read, each with
        the spellings that can follow it (`name`, `./name`, `../name`,
        `.`, `..`); two slashes in a row; a trailing slash for a folder
        and for a plain file; a name ending in a backslash; the root; the
        source itself through `.`, and its parent through `..`. Nothing
        that was there changes, and nothing is made when the copy is
        refused.
  - [x] *Ownership*: a taken destination of each kind is refused by the
        call that would make the copy, and so is one put there between
        the look and the make; a file put at the name of a file of the
        copy stays; a file put into a folder of the copy stays with its
        folder; a parent folder replaced before the undo looks at it is
        not removed; a final mode is not put on a replacement; the copy
        makes only the calls that cannot write over a name.
  - [x] *Failure and modes*: root modes 0755, 0750, 0555 with 0755 and
        0555 inside; file modes with the umask taking nothing; a folder
        and a file the copy cannot read; a failure while a file is
        written; a failure after a folder got its final read-only mode
        and while the last one gets it; an identity that cannot be read
        in the undo; a removal that fails; a file the copy could not
        identify — each leaves nothing, or names what stayed.
  - [x] *Links*: a relative link to a file of the source from its root
        and from a folder inside; an absolute link; a relative link to a
        file outside; a link that leaves the source and comes back by its
        name — the text is kept, and where it leads from the copy is as
        ADR-0331 says.
  - [x] *The calls of the copy* (`test/unit/copy-file-calls.test.ts`, every
        row through the synchronous and the asynchronous way):
    - [x] a destination written with a trailing slash after a folder, a
          link to a folder, a plain file, a link to a plain file, a link
          that leads nowhere and a missing name: the reader answers as
          the kernel does; and for twelve more spellings the reader's
          code is the kernel's own;
    - [x] every kind of made entry — the root folder, a folder inside,
          a file, a link, the first and a later folder made to hold the
          destination — is written down before the call that identifies
          it: when that call fails, the copy fails, the entry stays and
          its name is given; removed by somebody else before the undo
          looks, it is not given;
    - [x] the mode of a folder put on through a descriptor: a folder
          replaced before the open keeps its mode and the copy fails; a
          folder replaced after the open and before the identification
          keeps its mode, and the copy's folder gets its own; in the undo
          a replaced folder keeps its mode and is not gone into;
    - [x] a file replaced before the undo looks stays; something put at
          the name of a file of the copy stays; a folder replaced while
          it is filled receives what is made after (said, not closed);
    - [x] every byte read is written when a write takes seven bytes, a
          thousand, one byte again and again, half a block; a write that
          answers zero, or more than was asked, or fails after a part,
          fails the copy and leaves nothing; short reads lose nothing;
    - [x] modes with their special bits are kept; a folder inside the
          source that cannot be read makes the copy fail cleanly; the
          mode, the close and the open of a made entry can each fail:
          the copy leaves nothing, or names what stayed;
    - [x] a link inside a source that leads nowhere, and a link loop,
          are copied as their text;
    - [x] the primitive answers a copy that left something behind as an
          error that names it, both ways, and the command shows it;
    - [x] every row that intervenes also asserts that its intervention
          happened: the four short-write rows run once with the
          intervention and once without, and the predicate tells them
          apart;
    - [x] *The source*: a source file replaced by another file, by a link
          and by a folder between the look and the open fails the copy
          before anything is made; the same for a file inside the source,
          with nothing of the copy left; a source folder and a folder
          inside it replaced between the look and the open fail before
          that destination is made; a link inside the source replaced
          between its look and its reading fails the copy; a source whose
          identification fails is closed;
    - [x] *An entry the copy cannot make:* a pipe and a socket inside the
          source, and (by a look given to the copy by the test) an entry
          of any other kind, make the copy fail with the entry named,
          nothing of the copy staying, and the entry never opened; a
          pipe as the source does the same; a device as the source and a
          pipe inside the source do the same through the primitive both
          ways and through the command.
    - [x] *SAID, of the source:* a folder of the source replaced between
          its identification and the listing of its children: the copy
          holds the children of the folder that has the name then; the
          root of the source put at its resolved name before the first
          look is the source the copy sees.
    - [x] *Every way a copy can end*, through the primitive both ways and
          through the command: nothing stayed and no refusal (a plain
          `false`, and the command's own words); something stayed and no
          refusal (every recorded name that stayed); a refusal and
          nothing stayed (the entry and why); a refusal and something
          stayed (the entry, why, and every recorded name that stayed —
          one message says both).
    - [x] *What the undo finds at the recorded name of a made entry*, for
          a made file and for a made empty folder: the same entry (it is
          removed); another entry (it stays, and the folder that holds
          it is named); nothing, the original removed; nothing, the
          original moved by somebody else; another entry, the original
          moved. And SAID, NOT CLOSED: an entry of the copy moved by
          somebody else is not looked for under its new name — also
          while the copy is writing it.
  - [x] *What is left to the name of a path* — of the copy three things
        and its recorded names, of the source four — are pinned by name
        (ADR-0331).
- [x] Typecheck passes for the four projects.
- [ ] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).
      (Ticked with the numbers in the landing comment.)
