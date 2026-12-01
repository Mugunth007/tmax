# SPEC-411: `tmax --capture-html` as the way to make a visual artifact of tmax

**Status:** Proposed 2026-12-02. The three pieces are decided by the user; every name, flag and detail of the design is a proposal. Nothing is built at the time of writing. Issue: #411.

Every file and line is from `main` at `e3a2db6f`.

## The words of the user (the only decisions here)

1. "do a sanity check for the --capture-html. The purpose of capture-html is specifically for creating visual artifacts of the tmax. - This task is also a trial for that workflow" (2026-11-30).
2. "why can't our daemon be used for p1? That's part of the purposes of the daemon, to give visibility to agents" (2026-11-30).
3. "put --capture-html to task in the 'help-rfc-052' tab." (2026-12-02).
4. "why is it 80x24?" (2026-12-02).
5. Four decisions of 2026-12-02, through questions with options: a long page: "One window is enough"; the tab bar: "Draw it, with a flag"; the look: "Keep one look"; a structured form: "Out of #411".

## 1. Goal

`tmax --capture-html` gives one standalone web page of a frame, rendered by the daemon: no terminal client, no resource from outside, the colours kept. It becomes the way every picture of tmax is taken. Three pieces close the gap: a size can be asked for; the page says what it is; the tab bar can be asked for.

## 2. Who uses it, and for what

- **A person who reads an RFC on a phone.** The RFC shows a picture of the editor. The picture must be whole at the size it was taken and must say what it shows.
- **An agent that takes a picture for a document.** It starts a private editor, opens what is to be shown with `tmax -e`, and captures. The daemon gives the visibility: the agent builds no driver of the screen of its own.

## 3. What exists today

| What | Where |
|---|---|
| `tmax --capture` and `tmax --capture-html` are diagnostic flags: the launcher hands the command line to the client and starts no editor | `src/cli/launcher.ts:240-243`, `:297-302` |
| The client sends `capture` with the format only | `src/client/cli.ts:604-616` |
| The server takes a format, a width and a height; a given size wins; with no size and no terminal client it renders 80 by 24; a size must be a positive whole number, with no upper bound | `src/server/rpc/handlers/frames.ts:95-141` |
| The frame is rendered by `captureFrame`; it draws a tab bar on row 0 when its state has more than one tab | `src/render/capture-frame.ts:24-110`, the bar at `:32`, `:64-66` |
| The terminal client draws the tab bar with the same function, under the same condition | `src/client/tui-client.ts:89`, `:134-136`; `src/frontend/render/tab-bar.ts:5-35` |
| The page: a title "tmax frame capture", one theme, 13 pixels, one list of fonts, one division a row | `src/render/ansi-to-html.ts:133-169` |
| The version of tmax is read from `package.json`; no code knows the commit | `src/main.ts:22-25` |

Measured on a private editor of `e3a2db6f` (`GRADE/411/evidence/probe-before.log`, `probe-tabs.log`, `probe-tabbar.log`):

- The command line sends only the format: `tmax --capture` gives 24 lines, with or without a `--size` on the command line.
- The server takes a size when a program asks: the same buffer at 80x50 gives 50 lines and at 160x24 shows more of each long line.
- Time of one capture on this machine: 200x100 in 4 ms, 500x200 in 20 ms, 1000x500 in 200 ms, 1000x1000 in 710 ms. At 999999x999999 the daemon did not answer that call, nor the next one within 30 s.
- With several tabs made on the editor and no terminal client, the capture draws the bar on row 0.

## 4. Piece 1: a size from the command line (DECIDED: a size can be asked for)

### 4.1 The design (PROPOSED)

A flag, `--size WIDTHxHEIGHT`, used with `--capture` or with `--capture-html`. It gives the width and the height of the capture. The order of the flags does not matter.

The limits: WIDTH from 10 to 1000, HEIGHT from 2 to 500, both whole numbers. Why these: below 10 columns and 2 rows there is no row of text next to the status line; above, one capture blocks the editor for the whole render (710 ms at 1000x1000) and a very large size stops the daemon. The same limits hold at the two doors, in one function: the command line refuses a wrong size before any request is sent, and the server refuses a size beyond the limits, so that no call can stop the daemon.

### 4.2 What a capture of another size is

A capture is a rendering of the state at the size asked. It moves no cursor and changes no buffer.

- **With no terminal client attached**, the state is the editor's. Its viewport top is not kept between two captures, so the renderer places the window where the cursor is visible. With the cursor on line 1, every size starts at line 1 and a taller capture shows more rows below: 80x24 shows lines 1 to 23, 80x50 lines 1 to 49. With the cursor on line 600 of `describe.tlisp`, the row of the cursor is the last row of text at every size: 80x24 shows lines 578 to 600, 80x50 lines 552 to 600.
- **With a frame**, the state is the frame's, with its viewport top as the frame keeps it. After `zz`, `zt` or `zb` that top is not 0, and a taller capture keeps the first row of the frame and shows more rows below. After `j` presses alone the top stays 0, and the renderer places the window where the cursor is visible, as with no client: the first row of the frame is not kept. P1-6 (d) proves the `zz` case and the `j` case; `zt` and `zb` were not tried.
- **Width**: a wider capture shows more of each line. At 160 columns line 5 of `describe.tlisp` (108 characters) is shown whole: 36 more characters than at 80.
- **The message row**: when the editor has a message, it is drawn on the last row of text, over the text of that row. A taller capture shows more text rows above it.
- **The rows of a capture**: a capture has HEIGHT rows when the frame has no tab bar and no prompt. A tab bar takes a row and a prompt takes its rows; one row of text at least stays. So a frame with a tab bar, captured at HEIGHT 2, gives 3 rows.
- **Every row has at most WIDTH cells.** The status line is cut to the width. Today, at a width under about 45, the status line is longer than the width.
- **A frame named with `--frame ID`** is the frame captured, active or not; without `--frame` it is the active frame.
- **The size at the limits** is accepted at the two doors: `--size 10x2` and `--size 1000x500` give a capture of that size from the command line, as from a call.
- **The word of the flag**: `--size=160x50` is the same flag. Leading zeros are read as a number (`0160x050` is 160x50). `--size` given twice, `--size` with no word, and any other argument that begins with `--` on a capture command line are refused as in P1-3: nothing is captured at a size that was not asked for. `--frame ID` with `--size`: the size wins.

### 4.3 Completion Criteria

- **P1-1.** `tmax --capture --size 160x50` gives 50 lines of 160 cells. `tmax --capture-html --size 160x50` gives a page of 50 divisions. Today both give 24 lines or divisions of 80.
- **P1-2.** The order of the flags does not matter: `tmax --size 160x50 --capture` is the same capture.
- **P1-3.** A wrong size is refused before any request is sent: the exit status is 1, one line on the error output names the flag and what is wrong, nothing is on the standard output. These are wrong: `160`, `160x50x1`, `x50`, `160x`, `0x24`, `9x24`, `1001x24`, `80x1`, `80x501`, `1.5x24`, `-80x24`, `160X50`, ` 160x50`.
- **P1-4.** `--size` without `--capture` or `--capture-html` is refused the same way, and nothing is started.
- **P1-5.** Without `--size` nothing changes: the capture is 80 by 24 with no terminal client, and the size of the frame with one.
- **P1-6.** What a size does to the rows, on a live editor: (a) the cursor on line 1, no message: the first 23 rows of text of the 80x50 capture are the 23 rows of text of the 80x24 capture, and the 80x50 capture has 49 rows of text; (b) the cursor on line 600: the row of the cursor is the last row of text at 80x24, at 80x50 and at 80x200; (c) at 160 columns every row has 160 cells and shows more of a long line; (d) on a frame of a terminal client after `zz`, a capture taller than the frame keeps the first row of the frame and shows more rows below; after `j` presses alone it does not, as 4.2 says.
- **P1-7.** The server refuses a width or a height beyond the limits with an error that names the limit; a capture at the limits answers, from a call and from the command line.
- **P1-8.** The usage text of `tmax` and of `tmaxclient` names the flag and its limits.
- **P1-9.** At every size within the limits, every row of the text form has at most WIDTH cells, with a tab bar and without one. The status line is cut to the width.
- **P1-10.** The word of the flag, as 4.2 says: `--size=160x50` is accepted; `0160x050` gives 160x50; `--size` given twice, `--size` with no word, and an unknown argument that begins with `--` are refused as in P1-3; `--frame ID --size 160x50` gives 50 lines of 160 cells.

## 5. Piece 2: the page says what it is (DECIDED: an artifact must say what it is)

### 5.1 The design (PROPOSED)

The page carries five things: the name of the buffer shown and its file when it has one; the version of tmax; the commit of tmax; the width and the height; the time of the capture.

Where:

- **A comment in the source of the page**, before the page: one line for each thing, in the form `key: value`. A program can read it; a reader does not see it.
- **One visible line above the frame**: the header. It says the same five things in one line. It uses the font and the colour of the page: the look stays as it is.

The `<title>` of the page names the buffer.

The text form, `tmax --capture`, is not touched: it gives the rows of the frame and nothing else.

How the commit is known:

- In the binary, the commit is put in at the build.
- In a source tree, the daemon asks git once, from the root of the tree, and keeps the answer.
- When neither works, the page says `commit: unknown`. It never says a commit it did not read.

The time is the clock of the daemon at the capture, in UTC, to the second.

### 5.2 Completion Criteria

- **P2-1.** The page of `tmax --capture-html` carries the five things, in the comment and in the header, and the title names the buffer.
- **P2-2.** The comment and the header say the same values.
- **P2-3.** The text form is as today: the same rows, with no header and no comment.
- **P2-4.** The rows of the frame in the page are as today: the same divisions with the same content for the same state.
- **P2-5.** The page loads nothing from outside: no script, no font, no image, no link.
- **P2-6.** The commit is the one the editor runs from: in a source tree it equals `git rev-parse --short HEAD` of that tree; when git cannot answer, the page says `commit: unknown`.
- **P2-7.** A buffer with a file names both; a buffer with no file names the buffer only.
- **P2-8.** The size in the page is the size of the capture; after piece 1 it is the size asked for.

## 6. Piece 3: the tab bar with a flag (DECIDED: "Draw it, with a flag")

### 6.1 What exists today

The capture draws the tab bar on row 0 when the state it renders has more than one tab, and it draws it with the function the terminal client uses (`src/render/capture-frame.ts:64-66`, `src/frontend/render/tab-bar.ts:5-35`). So, when the capture and the screen are given the same state with several tabs, they already draw the same row. The issue says the capture has no bar: that was read from the code of the client, not seen on a frame with several tabs.

### 6.2 The design (PROPOSED)

A flag, `--tab-bar`, used with `--capture` or with `--capture-html`. With it, the capture is the screen of the frame of the terminal client when one is attached, and the tab bar is drawn on row 0 as the client draws it: by the client's rule (more than one tab), with the client's own function, taking its row from the rows of the buffer. There is one function that draws the bar and it has the callers it has today; no second drawing is written.

Without the flag the capture is as today.

Measured on a private editor of `e3a2db6f` (`GRADE/411/evidence/p3-measure-bar.log`): with a terminal client attached there is no state where the screen has a bar the capture lacks, or the reverse, or where the two rows differ. So the flag closes no difference in the rows of the text form: it is the explicit ask, carried by the request. The tests of the bar hold on the code of yesterday for that reason; the tests of the flag's doors do not.

**The page.** The page maker ignores inverse video today (`src/render/ansi-to-html.ts:85-113`: the code 7 and 27 are not read). In the page the active tab of the bar is plain text and only an inactive tab is dimmed, where a terminal shows the active tab in inverse video. On the row this piece is about, the picture did not equal the screen. The page learns to draw inverse video with the colours it already has: no new colour, font or size.

### 6.3 Completion Criteria

- **P3-1.** Without the flag the capture is as today: the same rows for the same state.
- **P3-2.** On a frame of a terminal client with several tabs, the capture with the flag and the screen read from the client show the same row 0, escape sequences included; the rows of the buffer start on row 1 and the status line is the last row. The row is also compared with a literal written from the rule: the inactive tabs dimmed, the active tab in inverse video, the row as wide as the capture.
- **P3-3.** With the flag and one tab, the capture draws no bar, as the client draws none, and the capture and the screen show the same row 0.
- **P3-4.** One function draws the bar. The capture with the flag calls it; no second drawing exists.
- **P3-5.** `--tab-bar` without `--capture` or `--capture-html` is refused as in P1-4, and nothing is started.
- **P3-6.** The usage text of `tmax` and of `tmaxclient` names the flag.
- **P3-7.** In the page, the active tab of the bar is drawn in inverse video and an inactive tab dimmed, as the terminal draws that row. Every code of a list is read: the status row keeps its colours and its background, and the line numbers their dim grey. Today the page reads a code only when it comes alone, so the status row of every page has no blue background and its mode name no green (`src/render/ansi-to-html.ts:82-113`). The style of the page is as it was.

## 7. The flags, as they are proposed

| Flag | Takes | Used with | Piece | Status |
|---|---|---|---|---|
| `--size WIDTHxHEIGHT` | WIDTH 10 to 1000, HEIGHT 2 to 500 | `--capture`, `--capture-html` | 1 | The size is decided; the shape and the limits are proposed |
| `--tab-bar` | nothing | `--capture`, `--capture-html` | 3 | The bar is decided; the name is proposed |
| (no flag) | | | 2 | The metadata is decided; its place is proposed |

## 8. Out of this issue, by the decisions of the user

| Gap | Decision | What it means |
|---|---|---|
| 2. One window per capture | "One window is enough" | No whole-buffer mode. A long page is shown with the size flag or with several captures. |
| 5. A fixed look | "Keep one look" | One theme, one font size, one list of fonts. Nothing is changed. |
| 6. No structure for a program | "Out of #411" | Programs keep using `tmax --capture`. |

## 9. How each piece is proven and graded

- The test of each criterion is written first and fails before the code.
- The proof of each piece is an artifact, taken on a private editor behind the guard, with the build of the tab's worktree: a capture at a size other than 80 by 24 of a T-Lisp file and of a help page, seen in a headless browser. The HTML, the PNG and the script are under `GRADE/411/evidence/`.
- Codex grades each piece against this spec, with recorded live evidence: the tab runs every test and every try that needs an editor and gives codex the logs and the script that made them.
