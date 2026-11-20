/**
 * @file reconnect.ts
 * @description #301 — the client's reconnect ladder for transient daemon
 * socket loss. Retry connect at 250ms, 500ms, 1s, 2s, 2s… (backoff, cap
 * 2s) for 30 seconds total; each second updates a one-line banner
 * `reconnecting… (Ns/30)`; q/Esc cancels immediately. ECONNREFUSED is
 * NEVER an immediate failure — a restarting daemon briefly has no
 * listener, so a refused connect simply takes the next ladder step.
 *
 * Pure scheduling core (injectable timers) so the ladder is
 * deterministically testable; the TUI supplies the attempt callback.
 */

export interface ReconnectLadderEvents {
  /** Called each elapsed second while retrying (banner tick). */
  onTick: (elapsedSeconds: number, totalSeconds: number) => void;
  /** A connect attempt — resolve = reconnected; any reject = next step. */
  attempt: () => Promise<void>;
  /** Success: ladder stops, banner clears. */
  onSuccess: () => void;
  /** Permanent failure: the 30s ladder elapsed. */
  onExhausted: () => void;
}

export const RECONNECT_TOTAL_MS = 30_000;
const STEP_SCHEDULE = [250, 500, 1000, 2000];
const STEP_CAP = 2000;

/** The delay before attempt N (0-based): 250, 500, 1s, then 2s flat. */
export function reconnectDelayMs(attemptIndex: number): number {
  return STEP_SCHEDULE[attemptIndex] ?? STEP_CAP;
}

export interface LadderHandle {
  /** q/Esc: cancel immediately (no further attempts or terminal events). */
  cancel(): void;
  /** True while the ladder is running. */
  readonly running: boolean;
}

/**
 * Run the ladder. Exactly one terminal callback fires (onSuccess or
 * onExhausted) unless cancelled first.
 */
export function runReconnectLadder(
  events: ReconnectLadderEvents,
  opts: { setTimeoutFn?: (fn: () => void, ms: number) => void; now?: () => number } = {},
): LadderHandle {
  const setT = opts.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const now = opts.now ?? (() => Date.now());
  const start = now();
  let attempt = 0;
  let lastTickSecond = 0;
  let active = true;

  const stop = () => { active = false; };

  const schedule = (): void => {
    if (!active) return;
    const elapsed = now() - start;
    if (elapsed >= RECONNECT_TOTAL_MS) {
      stop();
      events.onExhausted();
      return;
    }
    // Emit EVERY crossed second — schedule() runs at backoff granularity
    // (up to 2s), but the banner promise is per-second (verify-gate r2:
    // half the seconds never rendered).
    const elapsedSeconds = Math.floor(elapsed / 1000);
    while (lastTickSecond < elapsedSeconds) {
      lastTickSecond++;
      events.onTick(lastTickSecond, RECONNECT_TOTAL_MS / 1000);
    }
    setT(runAttempt, reconnectDelayMs(attempt));
  };

  const runAttempt = (): void => {
    if (!active) return;
    // ECONNREFUSED and every other failure takes the NEXT step — never an
    // immediate permanent failure (a restarting daemon has no listener).
    void events.attempt().then(
      () => { if (active) { stop(); events.onSuccess(); } },
      () => { if (active) { attempt++; schedule(); } },
    );
  };

  schedule();
  return {
    cancel: stop,
    get running() { return active; },
  };
}
