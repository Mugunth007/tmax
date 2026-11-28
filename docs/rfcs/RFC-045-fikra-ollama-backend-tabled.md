# RFC-045: The fikra ollama backend is tabled

**Status:** Tabled by the user on 2026-11-28. Not under development. Nothing in this document is a promise.

**Related:** [RFC-013](RFC-013-fikra-ai-harness.md) (the fikra harness), [RFC-027](RFC-027-fikra-agent-completion.md) (agent completion — the arc this backend landed under), [RFC-029](RFC-029-fikra-native-harness.html) / [RFC-029-fikra-ui-verification-codex.md] (UI verification), the fikra-p0..fikra-p5 issue labels. RFC-032, which the tabling order also named, does not exist as a file in docs/rfcs/ at the time of writing.

---

## 1. Why (the user's words, 2026-11-28)

> "the ollama portion of fikra is not important at the moment; it and its test can be tabled in an rfc for development at a later time"

## 2. What exists today (read from the code)

The source is `src/tlisp/core/fikra/backend-ollama.tlisp` — **3,632 lines**, module `fikra/backend-ollama`, 170 defuns (plus 38 defvars), 34 exported names. It is NOT loaded at startup: a grep of src/ finds exactly one reference outside the file itself — the key binding `src/tlisp/core/fikra/mode.tlisp:148`:

```lisp
(key-bind "SPC a C-r" "(progn (require-module fikra/backend-ollama) (fikra/backend-ollama/fikra-ollama-revert-latest-action))" "normal")
```

so the module loads on purpose, when that binding is first pressed. No other test under test/unit loads the module (fikra-primitives.test.ts names it in a comment only — that test keeps working untouched).

What the backend can do, as built, with its test coverage:

| Capability (functions named from the source) | Covered by its test? |
|---|---|
| Chat lifecycle: `fikra-backend-ollama-start-turn`, `fikra-ollama-chat`, abort (`fikra-backend-ollama-abort`), capability/model negotiation (`fikra-backend-ollama-available-p`, `-capabilities`, `set-url`, `set-model`) | Yes — `ollama chat lifecycle (r109)` |
| Streaming + events: `fikra-ollama-merge-deltas`, `fikra-ollama-completed-events`, stale-ending detection (`fikra-ollama-stale-ending-p`), history budgeting (`fikra-ollama-history-start`, `fikra-ollama-turn-costs`) | Yes — `ollama stream OWNERSHIP (r154)` |
| The tool-using loop: `fikra-ollama-tool-round`, `fikra-ollama-run-calls`, `run-read`/`run-bash`/`run-edit`, parking (`fikra-ollama-park`), resume (`fikra-ollama-resume-from`) | Yes — `ollama tool-using loop (r112)`, `replacement turns (r110)` |
| Approvals / the L2 gate: `fikra-backend-ollama-decide`, gate hardening and pattern-gap suites | Yes — `ollama L2 gate + per-action checkpoints (r116)`, `gate hardening (r117)`, `gate pattern gaps (r133)` |
| Checkpoints + revert: `fikra-ollama-action-checkpoint`, the scan machinery (`scan-paths`, `outside-scan`, mode-table, ignored-diff, inode caps), action pairs on disk (`record-action-pair`, `load-action-pairs`, tombstones), and the REVERT the key binding invokes (`fikra-ollama-revert-latest-action`, `restore-paths`, state-divergence checks) | Yes — `per-action checkpoint refs (r134)`, `ordinary-bash checkpoints (r155)`, plus transcript evidence (r135) |
| Evidence honesty, thread-switch routing, object-shaped tool arguments | Yes — `evidence honesty (r113)`, `thread-switch routing (r111)`, `object-shaped arguments (r114)` |

The test (`test/unit/fikra-backend-ollama.test.ts`, **4,865 lines**, 25 describe blocks) drives all of this against a loopback stub it writes and spawns itself (`beforeAll`: a `Bun.listen` script in a mkdtemp dir; `/api/tags` answers instantly, `/api/chat` records request bodies to a file and streams scripted completions; a hold-probe records socket closes). No installed Ollama service is needed.

## 3. What is not finished or not verified

I did not verify each of the 170 defuns against its describe block one by one; the table above maps capability AREAS, from the export list and the describe titles. Whether the revert action (`SPC a C-r`) works live against a real editing session was not tested here. The interaction between this backend and the claude backend (fikra/backend-claude, which remains in the default run) beyond the shared thread/adapter modules was not audited.

## 4. What it costs today

- Source: 3,632 lines (unchanged, still on main).
- Test: 4,865 lines.
- Timing (measured 2026-11-28, this worktree): the file alone exceeds the timing sweep's 300 s per-file cap without completing (the only file that does). In the full parallel run (BEFORE: 899 s, 4,715 tests) it does not trip the per-test timeout or the inactivity timer, but it is the single largest file in the suite. After the tabling change it is no longer in that run.

## 5. How to run its test on purpose

```
H=$(mktemp -d); cp ~/.gitconfig "$H"/.gitconfig
TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$H bun run test:tabled
```

(The private environment — socket, TMPDIR, and a HOME with ~/.gitconfig copied in — is the suite's standing rule: a run without a private TMAX_SOCKET removes the live editor's socket.) What happens today, measured 2026-11-28 on this machine: the wrapper runs only this file through its force-exit harness and it **completes — 187 tests, 551 s, 0 fail, exit 0**. The "exceeds 300 s" figure in §4 is the TIMING sweep's own per-file cap (a sweep artifact), not a property of the file; it remains the suite's heaviest single file either way.

## 6. What has to be decided before work resumes — questions for the user

1. **Does the backend come back at all, or is deletion the eventual answer?**
   - (a) Resume development later as-is.
   - (b) Delete the source and the test when main is next cleaned.
   - (c) Keep the source, delete the test (the key binding still works, untested).
2. **If it resumes, does the test come back into the default run?**
   - (a) Whole file back into `test:unit`.
   - (b) Split: fast deterministic parts in the default run, long integration parts behind `test:tabled`.
   - (c) Stay behind `test:tabled` permanently.
3. **The 300 s + size problem:** if any part returns to the default run, should it be subdivided by describe block first (the file is 25 describes in one unit)?
4. **The `SPC a C-r` revert binding:** keep (an untested live path into a tabled module), or unbind until the backend resumes?
5. **The recorded-transcript replay backend** (RFC-027's testing design): adopt it for this backend on resume, or keep the loopback stub?

These questions are not answered here.

## 7. A sketch of what later phases could be — options only

Not a plan; nothing below was approved. Options if work resumes: (i) minimal revival — fix what rots, re-run the existing suite; (ii) the RFC-027 shape — recorded-transcript replay replacing the live stub; (iii) consolidation — fold the ollama backend into a shared backend core with claude (both already share thread/adapter/event modules); (iv) removal — if the claude backend covers the need, retire this one.

## 8. Where the rest of fikra's state is recorded

Facts only: the fikra harness is RFC-013; its agent-completion arc (FAEP events, approvals, checkpoints, worktrees — the arc this backend landed under, issues #206–#225, all closed) is RFC-027; UI verification is RFC-029 (two files). The issue labels fikra-p0 through fikra-p5 carry the priority tiers. The claude backend (`fikra/backend-claude`) and its tests remain in the default run and are unaffected by this tabling.
