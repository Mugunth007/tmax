# ADR-0333 — `unwind-protect`: a cleanup that runs on every exit

**Issue:** #387 (round 4) · **Spec:** [SPEC-343](../specs/SPEC-343-protected-source-asks.md)
**Status:** accepted · **Date:** 2026-11-30

## Context

T-Lisp had no way to make something happen when a form ends abnormally.
`condition-case` catches an error, but a handler is given the MESSAGE of
the error alone: to let it go on, the handler must build a new error from
that string, and the error's variant, details and diagnostic are lost —
for the editor's quit signal that was enough to stop `M-x editor-quit`
from quitting (BUG-83 again; found by the neighbouring tests in round 2
of #387, before any grade).

#387 needs exactly that: the minibuffer keeps "the opening whose answer
is being dispatched" for the length of the accept function's call. When
the accept function failed before a confirm's handler took that number,
the number stayed, and a handler called by hand afterwards could act on
it (round 3 of #387, the grader's probe). No design without a cleanup
closed the class: every fact that could prove "this call is still going
on" could be forged from T-Lisp or outlived the call the same way
([COACH-3](../../GRADE/387/COACH-3.md)).

RFC-016 lists `catch`/`throw`/`unwind-protect` as tier 3, "until concrete
editor code asks for it". This is that case.

## Decision

**T-Lisp has `unwind-protect`.**

```
(unwind-protect BODY CLEANUP...)
```

1. After any exit of BODY — a return, an error, a `return-from` through
   it — the CLEANUP forms run in order, until all have run or one throws.
   A cleanup that answers an error does not stop the ones after it; a
   cleanup that throws does.
2. ONE precedence rule when more than one thing fails (an error and a
   throw are both failures):
   1. BODY threw: that exception is thrown on, the same object;
   2. BODY answered an error: that error object is the answer, with its
      variant, details and diagnostic — and, since the debugger
      (RFC-043), with the failure snapshot the evaluator attaches when
      an error first leaves the expression that failed: the form
      rebuilds nothing;
   3. else the FIRST failure of a CLEANUP: its error is the answer, or its
      exception is thrown on, as it is;
   4. else the value of BODY.
3. A failure that loses this precedence is suppressed silently: a
   cleanup's error when BODY failed, a cleanup's `return-from` when BODY
   failed or an earlier cleanup answered an error. That is the price of
   the rule: losing BODY's failure — the editor's quit signal among them —
   would be worse than losing a cleanup's exit. (Common Lisp lets a
   non-local exit from a cleanup form take control instead; here an error
   is a value, not an unwinding in progress.)
4. BODY is not in tail position in the form (a cleanup must run after
   it); tail calls inside BODY are still tail calls.
5. No cleanup form is allowed (`(unwind-protect BODY)` answers BODY). No
   body is a syntax error.

It is a special form of the evaluator
(`src/tlisp/evaluator/special-form-dispatch.ts`, `evalUnwindProtect` in
`src/tlisp/evaluator.ts`). Both entry points (`execute`, `executeAsync`)
reach it; its subforms are evaluated synchronously. Its `try`/`catch` is
what makes the cleanups run on a throw; a winning exception is thrown on
as the same object.

## Consequences

- `minibuffer-accept` keeps the number of the opening being dispatched
  under an `unwind-protect` whose cleanup clears it. The authority of an
  answer exists for the length of its accept call and no longer, on
  every exit (ADR-0332).
- A rule for T-Lisp that wants the same: do not clear state after a call
  that can fail — put the call and the clearing under `unwind-protect`.
- `condition-case` stays what it was: recovery from an error one chooses
  to handle. It is not the tool for state that must be cleared on every
  exit.
- `catch`/`throw` (RFC-016's other tier-3 item) are not added.
- The tests: `test/unit/unwind-protect.test.ts` (both evaluation paths).

