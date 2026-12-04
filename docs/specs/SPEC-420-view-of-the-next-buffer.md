# SPEC-420: a buffer that comes into a window by a switch is shown from its first line — the scroll of the buffer left is not its scroll

**Status:** Proposed 2026-12-04. A bug, found by the user in the demo editor on 2026-12-04; the reproduction is the one of the issue. Issue: #420.

Every file and line of section 2 is from `main` at `711a41bf`.

## 1. Goal

After a capture is filed from a long buffer, `j` in the next buffer moves the cursor and the view stays: the first line of that buffer stays on the first row of the window. And the same for every other way a buffer comes into a window: the scroll of the buffer that was there before (its first line, its first column) is never the scroll of the buffer shown next.

## 2. What happens today

### 2.1 The reproduction, measured

A daemon and a real client in a pseudo-terminal of 93 by 41, on a private socket, a private temp folder and a private home: the binary of `711a41bf`, the script `GRADE/420/evidence/live-repro.ts`, the record `GRADE/420/evidence/before/report.txt` (the state is read through the daemon after each step; the screen is the last frame the client drew). `a.md` has 60 lines, each a wide row of a table. A window of the client has 39 rows for the buffer.

| Step | Buffer | Line of the cursor | Top of the view, as the daemon holds it | The screen of the client: its first row and what it holds |
|---|---|---|---|---|
| `a.md` opened | `a.md` | 1 | 0 | line 1, and the text of lines 1 to 39 |
| The cursor is moved to the last line through the socket | `a.md` | 61 | 0 | line 22, and the text of lines 22 to 60 |
| `SPC r d` | `*Capture*` | 2 | 0 | the two panes of the popup, with no text in either (section 3.2) |
| a text, `C-c C-c` | `a.md` | 61 | 50 | line 51, and the text of lines 51 to 60 |
| `SPC r t` | `daily/…md` | 1 | 50 | line 1, and NO text: the numbers of lines 1 to 39 and nothing else |
| `j` | `daily/…md` | 2 | 50 | line 2 and no text: the numbers of lines 2 to 39 |
| `j` | `daily/…md` | 3 | 50 | line 3 and no text: the numbers of lines 3 to 39 |
| `k` | `daily/…md` | 2 | 50 | line 2 and no text: the numbers of lines 2 to 39 |

A picture through the daemon (`tmax --capture`, `GRADE/420/evidence/before/*.ansi.txt`) shows the note with its text, but from its line 2 after `j`, its line 3 after the second `j`: the first line of the note is gone. The same keys in an editor of 80 by 24, the state after each step: `GRADE/420/probe-1c.log` (the code of `main`).

### 2.2 The cause: two facts

**Fact 1 — the top of the view outlives the pane it was made for.** When the capture popup opens, the focus goes to the new pane. On the way out, the window of origin receives as its top the top clamped by the height of its pane in the NEW layout: `getVisibleViewportTop(model, paneHeight)`, where `paneHeight` is the cell of the window after the split (`src/editor/editor.ts:2991-3008`). The height is read from the terminal of the editor (`this.terminal.getSize()`): the editor of a daemon reports a terminal of 24 by 80 (`GRADE/420/daemon-size.log`), whatever the size of the client, so the two panes are 11 rows high although the screen shows 19. The cursor is on line 60 and the pane is 11 rows high: the record of the window receives 59 − 11 + 1 = 50. The view of that window had never shown 50: its first line was line 1. When the popup closes, the record gives 50 back to the model (`src/editor/editor.ts:3042`).

**Fact 2 — the top of the view outlives the buffer.** The buffer of the daily note is opened by `find-file-open` (`src/tlisp/core/commands/find-file.tlisp:29-53`): `buffer-create`, `buffer-switch`, `cursor-move 0 0`. `buffer-switch` puts the cursor on the first line of the new buffer (#127: "the new buffer may have fewer lines than the previous one"), and leaves the top and the left of the view as they were (`src/editor/api/buffer-ops.ts:133-158`). So the daily note is shown with the cursor on line 1 and the top at 50.

Every renderer chooses its first row by one clamp, `getVisibleViewportTop` (`src/core/viewport.ts:21-34`): a cursor above the top puts the cursor's line at the top. The terminal client (`src/client/tui-client.ts:101`), the capture of the daemon (`src/render/capture-frame.ts:42`) and each pane (`src/frontend/render/buffer-lines.ts:1296`) all read it. With the top at 50:

- the cursor is on the first row, and `j` and `k` move the top with it — the page scrolls under the cursor;
- the rows a client receives are counted from the top the daemon holds (`src/server/serialize.ts:165`, `:245-253`): lines 51 and beyond of a note of a few lines — nothing. So the real client draws the note without its text.

`zz` ends it because it sets the top (`src/tlisp/core/commands/motions.tlisp:125-129`). `:e` of the same file does not end it: the same `buffer-switch`, the same top kept. From a buffer of 2 lines the fault does not come: the clamp of fact 1 gives 0.

Fact 1 alone is not the fault: a top of 50 is a valid view of `a.md` (the cursor is on the screen). The fault is fact 2: that top is applied to another buffer.

### 2.3 The other doors of the same class

Fact 2 is not only in `buffer-switch`. Every way another buffer comes into a window keeps the top and the left of the buffer that was there:

| The door | Where | The cursor today | The top and the left today |
|---|---|---|---|
| `buffer-switch` (under `switch-to-buffer`, `:e`, `find-file-open`, the daily note, the help page) | `src/editor/api/buffer-ops.ts:133-158` | first line, first column | kept |
| `buffer-switch-silent` (under `next-buffer`, `previous-buffer`) | `src/editor/editor.ts:4037-4062` | kept | kept |
| `buffer-kill` of the buffer that is in the window: the survivor is shown | `src/editor/editor.ts:3905-3939` | kept | kept |
| A tab: `tab-next`, `tab-prev`, `tab-switch`, `tab-close`, `tab-new` | `src/editor/api/tab-ops.ts`, `src/editor/editor.ts:2214-2227` | kept | kept |
| `createBuffer` while a window exists (a file opened by `openFile`; `tab-new`) | `src/editor/editor.ts:3050-3088` | kept | the record of the window copies the top of the model |
| `observability-buffer` (the five buffers of log lines: `*Messages*`, `*daemon*`, `*Shell Output*`, `*Async Output*`, `*Tests*`) | `src/editor/tlisp-api.ts:1149-1175` | kept | kept: it shows the buffer through the setter of the editor (`src/editor/editor.ts:465-520`), which changes the file context when the buffer changes and not the view |

Measured by the red run of the tests of section 4 on the code of `main` (`GRADE/420/red-on-main.log`: 15 fail, 6 pass), with the cursor on line 5, column 26, and the view left at top 4 and left 20, a buffer of 10 lines shown next: after each door the top is still 4 and the left still 20, and the first row a client receives is line 5 of that buffer, not its first line. Then the first key that moves the cursor up puts it on the first row, and the page follows. `observability-buffer` was not in the list until the second verdict found it (`GRADE/420/round-2/grade.md`); its five rows are red on the code that verdict read (`GRADE/420/red-on-round-2.log`).

One door already has the rule of this spec: the `open` request of the daemon resets the cursor, the top and the left before and after `createBuffer` (`src/server/rpc/handlers/editing.ts:102-123`).

### 2.4 Copies of the record of the focused window give the old scroll back

A window has a record: its buffer, its cursor, its top and its left. The record of the focused window is written when the focus leaves it (`switchWindow`, `src/editor/editor.ts:2991-3008`); between two changes of focus it is older than the model. Two places copy that record:

- a workspace keeps the records as they are (`src/editor/runtime/workspace-runtime.ts:150`), while it takes the cursor of the buffer shown from the model (`:127-130`);
- a split copies the record of the focused pane into the pane that stays and into the new pane (`src/editor/api/window-ops.ts:170-187`).

So after a switch a copy names the new buffer with the top and the left of the old one. And a copy gives them back: when the workspace is loaded and the focus comes back to that pane, or when the focus goes to the new pane, `switchWindow` hands that top to the model (`src/editor/editor.ts:3042`): the fault again.

Measured: on the code of `main`, the row of the workspace in `GRADE/420/red-on-main.log` (the pane keeps top 6 for a buffer that starts at its first line); on the code that was graded 7 in round 1 (the workspace corrected, the split not), the five rows of the doors at their split in `GRADE/420/red-on-round-1.log` (the new pane takes top 4 and left 20).

## 3. The rule

**When another buffer comes into a window, the view of that window starts at the first line and the first column of the buffer shown.** The top and the left of the view belong to the buffer that was shown; they do not follow into the next one.

What each door does with the cursor does not change: `buffer-switch` puts it on the first line and the first column, as today; the other doors keep it, as today. **The rule moves the view and never the cursor.**

**A copy of the record of the focused window reads the view from the model.** The record itself is not written by the doors: it is written when the focus leaves its pane.

The rule does not touch:

- a change of the TEXT of the buffer shown (a swap of the buffer object by an edit): the scroll stays;
- a door asked for the buffer that is already in the window (`buffer-switch-silent` to that buffer, a tab that holds it, a kill whose survivor is the buffer shown): the scroll stays. So `buffer-kill` of a buffer that is not in the window does not scroll the buffer shown when the survivor is that buffer (the capture kills `*Capture*` while `a.md` is shown). A kill whose survivor is another buffer is a switch, and the survivor starts at its first line;
- a scroll asked by a command after the switch: the last word is to the command (`viewport-top-set`, `viewport-left-set`);
- a pane that takes the focus back: it shows the top and the cursor of its own record (`switchWindow`, `src/editor/editor.ts:2972-3044`), as today.

### 3.1 The change

- The setter of the editor (`ctx.setCurrentBuffer`, `src/editor/editor.ts:465-520`): when the buffer that comes is another buffer than the one shown — by name, the test it already makes to swap the file context — the view goes to its origin. `observability-buffer` and `buffer-switch` to another buffer go through it. A change of the TEXT of the buffer shown goes through the same setter under the same name: the scroll stays.
- `buffer-switch` (`src/editor/api/buffer-ops.ts`): with the cursor on the first line and the first column, the top and the left go to 0. For another buffer the setter has done it already; this is for the buffer that stays the same (`:e` of the file already open): the cursor goes to the origin, and the view with it. So it is not guarded by the name.
- `Editor.viewToOrigin()`, private: the top and the left of the MODEL to 0, in one update. It is called
  - by `createBuffer` when a window exists: a buffer made anew is another buffer, under a name already in use too (`tab-new` with the name of the buffer shown). There the record of the window is written after the call and copies the top of the model, as it did before;
  - by `switchBufferSilent`, by the survivor of `killBuffer` and by the switch of a tab, each after it compared by NAME the buffer in the window before and the buffer shown now (compared by name: a record can hold an old instance of a buffer).
- `serializeWorkspace` (`src/editor/runtime/workspace-runtime.ts`): the record of the focused window is written from the model — its top and its left — as the cursor of the buffer shown is; the other records are kept as they are.
- `split-window` (`src/editor/api/window-ops.ts`): the top and the left of the focused pane are read from the model for both copies, the pane that stays and the new pane. Their buffer and their cursor are read from the record, as before.

No T-Lisp changes. Two readers change, the two copies of section 2.4. The three renderers, the wire, `viewport-top-get` and the commands that read it (`H`, `M`, `L`, `C-e`, `C-y`) read a top that is now right for the buffer shown; they do not change.

### 3.2 What this spec does not change

- The view of the buffer of origin after the popup of a capture: fact 1 stays. After `C-c C-c` the long buffer is shown from the top its record received at the split (50 above), with the cursor on the screen. Whether the view should be restored to what it was before the popup is a question for the user; it is not the fault of #420.
- The cursor kept by the four doors of `editor.ts` when the next buffer is shorter: a cursor beyond the last line of that buffer is an old state of things (#127 named it for `buffer-switch`), not of this spec.
- The cursor in the record of the focused window: like the top and the left, it is older than the model after a door, and the two copies of section 2.4 copy it as it is. This spec moves the view; the cursor of a record is not of this spec. Named for the lead.
- The fallback of `buffer-kill` when no editor gives its hook (`src/editor/api/buffer-ops.ts:1097-1114`): it shows the survivor through the setter it is given. With the setter of an editor the view goes to its origin; with the bare setter of a context made for a test it does not. No user reaches it.
- A command that shows a buffer again and puts its cursor back (`bury-buffer-and-switch`, the `q` of the help page: `src/tlisp/core/commands/buffers.tlisp:311-333`) does not put its view back: the view is the one of the rule — from the first line — and the cursor where the command puts it. Before the change the view was the top of the buffer shown just before (the fault, when that top was above the cursor). Whether such a command should remember the view with the cursor is a question for the user; not of #420.
- The popup of a capture in a real client: in the pseudo-terminal of this work the two panes of `SPC r d` show their line numbers and no text, before and after the change (`GRADE/420/evidence/before/report.txt` and `after/report.txt`, the steps `2-SPC-r-d` and `3-the-text`), while the picture through the daemon shows the text (`2-SPC-r-d.ansi.txt`). Only the rows of one buffer are on the wire (`src/server/serialize.ts:257`). Not seen in a terminal by hand, not of #420, and not changed by it: named here for the lead.
- #418 (a command through the daemon changes the state of the daemon's editor and not the frame of the client): the state of step 1 of the reproduction is made that way, as the lead made it.

## 4. Completion Criteria

Each numbered, each with a test in `test/unit/view-of-next-buffer-420.test.ts` unless said.

- **V-1 — the reproduction, on the real path.** A real client in a pseudo-terminal of 93 by 41, on a daemon of this process and a private socket. `a.md` of 60 wide lines; the cursor to its last line through the daemon; `SPC r d`, a text, `C-c C-c` ("Captured to …" on the screen); `SPC r t`. Then `j`: the cursor is on line 2 and the first line of the daily note is on the first row of the window. `j` again: line 3, the first line still on the first row. `k`: line 2, the same.
- **V-2 — the reproduction in an editor, at the state.** The same keys in an editor of 80 by 24. After `SPC r t`: the top the daemon holds (`viewport-top-get`) is 0, the cursor is on line 1, column 1, and the first row a client receives is the first line of the note. After `j`, `j`, `k`: the cursor on line 2, 3, 2 (column 1), the top 0, the same first row. The entry is in the note.
- **V-3 — the rule at every door.** For each door of section 2.3 — the five ways of the table, and one row for each of the five categories of `observability-buffer` — from a buffer of 60 lines with the cursor on line 5, column 26, and the view at top 4 and left 20, with a buffer to be shown next (a buffer of 10 lines; for `observability-buffer` the buffer of log lines, whose first line the row reads as it is):
  - after the door the top and the left are 0, the first row a client receives is the first line of the buffer shown, and the top every renderer shows is 0;
  - the cursor is where the door leaves it: line 1, column 1 for `buffer-switch`; line 5, column 26 for the other doors;
  - what a workspace keeps of the focused window (`exportWorkspace`) is the buffer shown with top 0 and left 0;
  - a pane split off after the door, when it takes the focus, shows the buffer from its first line and its first column.
  
  The record of the pane holds the old scroll when the door opens (it is written by a change of focus in the setup), so that a copy keeping the record instead of the model cannot pass. And one row for the whole path of a workspace (section 2.4): two panes, `buffer-switch` in the pane below, the workspace saved and loaded, the focus back in that pane: its first row is the first line of its buffer.
- **V-4 — `:e` of the same file ends the fault.** `buffer-switch` to the buffer already in the window: the cursor on line 1, the top and the left 0.
- **V-5 — what the rule does not touch.** (a) An insertion in a scrolled buffer keeps its top and its left. (b) `buffer-switch-silent` to the buffer in the window, and a tab that holds the buffer in the window, keep the top, the left and the cursor. (c) `buffer-kill` of a buffer that is not in the window, when its survivor is the buffer shown, keeps the top, the left and the cursor; when its survivor is another buffer, that buffer is shown from its first line and its first column, and the cursor stays. (d) A scroll asked after a switch is kept. (e) A pane that takes the focus back shows the top and the cursor of its own record.
- **V-6 — the live proof, recorded.** The steps of the reproduction with the keys written to the terminal of a real client (93 by 41) on a private daemon, the state read through the daemon after each step, a picture through the daemon after each step (`tmax --capture` and `tmax --capture-html --size 93x41 --tab-bar`) and the screen of the client: before (the binary of `711a41bf`) and after (the binary of `56f985a7`), in `GRADE/420/evidence/before/` and `GRADE/420/evidence/after/` (`report.txt` of each). Before: the top of the note is 50, the screen of the client shows the note without its text, and its first row is its line 2 after `j`; after: the top is 0, the first row of the screen and of the picture is line 1 of the note after `SPC r t`, after `j`, after `j` again and after `k`, with the cursor on lines 1, 2, 3 and 2.
- **V-7 — the gates.** The typecheck of the four projects; the tests of the branch; the full unit suite and the sweep once, on the final code, clean against the known failures.
