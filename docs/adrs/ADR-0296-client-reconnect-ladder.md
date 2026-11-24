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

## Lessons (2026-11-24, replay onto main)

- Three gate rounds read this code and found real defects in it; the
  missing lifecycle was found only by measuring against a real daemon
  (rows served before and after the outage: 48, then 22). A handshake
  that creates a new server-side object needs every piece of client state
  the server cannot know — re-send it, and assert it from the server's
  own view (`frames`, raw `render-state`), not from the client's.
- `private` is a typecheck-only boundary in Bun: a test that calls a
  private method runs green. Typecheck caught what the suite could not.
