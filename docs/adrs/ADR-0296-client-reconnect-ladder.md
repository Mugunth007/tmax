# ADR-0296 — #301: the client retries transient daemon socket loss

- **Status**: Accepted
- **Date**: 2026-11-20
- **Issue**: #301
- **Spec**: SPEC-270

## Context

Live 2026-11-20: the TUI twice hit "daemon disconnected — press q or Esc"
after transient hiccups while the daemon stayed alive — the client gave
up and required a manual restart (BUG-36/#54 made the give-up FAST but
kept it final).

## Decision

A reconnect ladder owns the gap between socket loss and permanent
failure: backoff retries (250ms→2s cap, 30s total) with a per-second
banner over the stale frame; the client re-attaches as a NEW frame and
rebuilds its view from the daemon's current state. Permanent failure has
exactly two causes — ladder exhaustion and a protocol mismatch on a
successful connect — and ECONNREFUSED is never one (a restarting daemon
briefly refuses; when in doubt, retry). The user is a passenger: q/Esc
cancels; other input is banner-swallowed, nothing queued.

The scheduling core is a pure module with injectable timers (the ladder
is deterministically testable); `RemoteEditor.reconnect` carries the
live re-attach and the typed `PROTOCOL_MISMATCH`.

## Consequences

- The old immediate-banner path survives only as the ladder's two
  permanent outcomes — behavior is otherwise unchanged for clean
  shutdowns.
- Daemon-restart recovery (process gone) and in-flight turn
  continuation remain named follow-ups per the issue's scope.
- **A re-attach is the handshake and the startup lifecycle.** The server
  sizes a frame, and marks it ready, only from lifecycle events
  (`first-render`, `raw-mode-ready`, `render`, `resize`). A frame created
  by `connect-frame` alone is served the 22-row default and stays
  not-ready. `RemoteEditor.reconnect` therefore repeats the two
  size-bearing startup events when it is given a terminal size, before it
  fetches the state; the TUI passes its own dimensions.
- **A loss during startup is a loss too.** The handshake and the three
  startup events complete before the poll loop and the key loop exist.
  A rejection there used to escape `main()` and end the client. Now only
  a daemon that was never reached is fatal (and a failure that leaves the
  socket alive): a handshake that completed once and then lost its socket
  falls through to the loop, and the ladder takes over. The live incident
  was same-second connect/disconnect pairs, which is this window.
- **"No state yet" is a client state.** `RemoteEditor` has no state until
  the handshake's `render-state` reply. The TUI draws through one
  function (`showState`): a state with a status row, or a blank screen
  carrying only that row.
- **While the ladder runs, it owns the screen.** The re-attach re-opens
  the socket before it has re-synced, and a poll landing in that gap
  painted a normal frame while keys were still being swallowed. The poll
  is suspended for the ladder's duration; a resize keeps the banner.
- **No single attempt may eat the ladder's budget.** An attempt has a
  deadline (2s). A daemon that accepts the connection and never answers
  is "in doubt", which the issue already resolves one way: the client
  retries. At the deadline the attempt is abandoned and its socket closed
  (`RemoteEditor.abort`), so the daemon drops the half-made frame and
  nothing arrives late into a ladder that has moved on.
  The deadline belongs to the ladder, so it covers re-attach attempts only:
  at first contact a daemon that accepts and never answers still costs one
  request timeout before "Cannot connect" (the startup path, unchanged).
- **Deaf means deaf.** Under the banner the client drops the start of
  an escape sequence with every other key, and the start typed before
  the loss: nothing typed around an outage is completed into a key
  afterwards. The banner is never cut to nothing (one column shows one
  character), and the banner the client gave up with stays through every
  redraw, a protocol mismatch's included (the review before landing).
- **The banner and the limit each have a clock of their own** (the
  review before landing, 2026-11-29). The banner is ticked once every
  elapsed second whatever the attempts do, and the ladder ends AT 30
  seconds — an attempt still in flight is abandoned, its later success
  is nothing. Before, both hung on the attempts' rhythm: the banner in
  bursts, the limit up to one backoff late.

## Lessons (2026-11-24, replay onto main)

- Three gate rounds read this code and found real defects in it; the
  missing lifecycle was found only by measuring against a real daemon
  (rows served before and after the outage: 48, then 22). A handshake
  that creates a new server-side object needs every piece of client state
  the server cannot know — re-send it, and assert it from the server's
  own view (`frames`, raw `render-state`), not from the client's.
- `private` is a typecheck-only boundary in Bun: a test that calls a
  private method runs green. Typecheck caught what the suite could not.
- **The real client had never been driven.** Every test covered the pure
  ladder or `RemoteEditor`; nothing launched the client. One test in a
  pseudo-terminal (`test/unit/reconnect-tui.test.ts`, the repo's own
  zero-dependency PTY on Bun's terminal API) found three defects in the
  wiring in an afternoon: the startup-window loss, the un-bannered frame,
  and — by measurement just before — the unsized re-attached frame.
- **An intermittent failure is a finding until proven otherwise.** The
  test failed 4 times in 9 runs. Each failure was one of two things: the
  test typing inside the startup window (a real limitation, now named as
  a follow-up), or typing after an un-bannered frame that the poll had
  painted during the ladder (a real defect, now fixed). Adding a sleep
  would have hidden the second.
- **Only shared state is a witness.** A second client attached to the
  same daemon cannot use the cursor to observe the first one's keys:
  frame-scoped state is not a reliable witness between clients. Buffer
  text is.
- **A render counter is not a signal either.** An idle client repaints
  on every poll, because the wire's `bufferRevision` is `Date.now()` per
  response (#347). Prove that a key was processed by something only a key
  can change.
- **Total in type only.** `jsonToEditorState({})` satisfies the
  `EditorState` type and has `undefined` for `mode`, `cursorPosition` and
  `config`. A state object is not a usable state because it typechecks.
- **A scenario that catches its mutation only sometimes is not a test.**
  The first startup scenario froze the client "somewhere in its startup
  window" with SIGSTOP. It caught the fatal-handshake mutation in one run
  and not in the next: the window has two halves and the freeze landed in
  either. A stand-in daemon now withholds a chosen reply, so each half has
  its own scenario and each mutation fails every time.
- **Assert on the one frame that matters.** "The last frame carries the
  banner" passed with the resize handler broken whenever the passenger
  key's frame happened to be drawn after the resize's. The assertion now
  targets the first frame drawn after the resize.
- **The probe quit the client, and the probe was blamed.** A debug run
  typed `ihello<Esc>` while the banner was still up — its "recovered"
  check had matched the frame the client draws right after a cut — and
  concluded that the client had given up two seconds in. Esc under the
  banner cancels the ladder, by design. Before reading a failure as the
  product's, check what the test typed and when.
- **A stand-in answers as the real thing does.** Answering a keypress
  with `{ok: true}` handed the client a state with no cursor: its renderer
  threw and the process ended, with exit status 0. The stand-in replays
  the real daemon's state for keypresses and refuses with the daemon's own
  validator rather than a hand-written error.
- **One guard rests on reasoning, not on a test.** Removing the poll's
  suspension during the ladder is not caught: the un-bannered frame it
  allows is a race. It is recorded here so that no one assumes every line
  has a test behind it.
- **A stand-in can create the input; the product has to survive it.** The
  stand-in daemon was built to place the client in its startup window. Its
  hold mode is also a daemon that accepts a connection and never answers —
  and against the real client that froze the screen for thirty seconds with
  no banner and one attempt. Nothing had tried it, because no real daemon
  misbehaves that way on purpose. When a test double can produce a shape,
  ask what the product does with it before the reviewer does.
