# RFC-050: The open parts of the adw mode in tmax

**Status:** Proposed 2026-11-30. Not approved. Nothing here is decided. Every part waits for [RFC-049](RFC-049-adw-mode-in-tmax.md).

**Related:** [RFC-049](RFC-049-adw-mode-in-tmax.md) (the mode: what it shows, its keys, and how it updates), RFC-048 (the pipeline as a program: proposed and not approved), [RFC-047](RFC-047-daemon-as-agent-control-surface.md), [RFC-042](RFC-042-agent-aware-workspaces.md) (the herdr-style layer, which phase 5 of RFC-049 would use: decided in its §3, not built), #329

## Why this document exists

RFC-049 was reviewed by codex in ten rounds on 2026-11-29. It reached 10 in round 4. The text then grew, and the grade fell: from round 5 on, every finding was one design statement that disagreed with another. On 2026-11-30 the user decided to cut RFC-049 back to the text of round 4. The parts that the rounds 5 to 10 had added were taken out of it. They are listed here, so that the work is not lost and nothing of it is read as decided.

The record of the ten rounds is in §9 of RFC-049.

## The parts that were taken out

Each part would decide one thing. Each waits for RFC-049: it is built on what that RFC says, and it is not needed for the mode to be useful as RFC-049 describes it.

| # | The part | What it would decide | It came from |
|---|---|---|---|
| 1 | The keys by buffer | what `g`, `Enter`, `n`, `p` and `o` do in each kind of buffer: the list, a run, a coach buffer, the output buffer | rounds 5 to 7 |
| 2 | What a refresh reads | which files a refresh reads whole, and which it reads from its end. The log of steps of a run read whole, in place of a block of its last events | rounds 6 to 9 |
| 3 | What the tick watches | which files the poll compares: one rule, and the files it leaves out on purpose | rounds 6 to 9 |
| 4 | What the mode keeps in memory | the small tables kept between two refreshes, and that no text of a file is kept | round 6 |
| 5 | What stops when the last buffer closes | one rule for every process the mode starts: it stops, and what it was going to deliver is dropped. The table of the processes a refresh starts | rounds 7 to 9 |
| 6 | The state of a run of RFC-048 | one question to the program for every run of a root, and what a row shows while the answer has not arrived | round 8 |
| 7 | The mark of a row | a state shown by its name as the file or the answer gives it, and one lookup printed whole for the mark: run, next, wait, done | rounds 6 to 9 |
| 8 | From which phase, and what is shown when a source is absent | a phase and a fallback for each of the ten things to see. The diff under grade in phase 3. The load and the record of the door in phase 4. The swap not shown. An approval of fikra only under one answer to Question 7 | rounds 7 and 8 |
| 9 | The buffer of a diff | a buffer for the `git diff` of the commit a round graded | rounds 8 and 9 |
| 10 | The example of the list | the title of a row before its number, and the reference at the end of each row | rounds 6 and 7 |
| 11 | The measures M10 and M11 in their longer form | where the cursor goes when its row is gone, and what a refresh that had begun may still do after follow is turned off | round 7 |
| 12 | Three more needs for RFC-048 | the commit a run started from; a question that answers for every run at once; a way to see a change in the result files its answer depends on | rounds 8 and 9 |

## What is not in this document

- No design. Each part is a subject to decide, not a proposal.
- No review by codex. This list was written on 2026-11-30 and nobody graded it.
- The nine corrections that were kept in RFC-049 are not here: they are in the record of RFC-049, under "The decision of the user, 2026-11-30".
