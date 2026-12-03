# RFC-053: Scripts for private test runs

**Status:** Proposed 2026-12-02. Written by codex at the word of the user. Not approved beyond the two decisions quoted under "Decisions of the user". Nothing is implemented.

**Related:** [RFC-039](RFC-039-test-temp-dir-leak.md), [RFC-048](RFC-048-the-pipeline-as-a-program.md) (opening and section titles), [RFC index](index.md), [learnings](../learnings.md), [testing rules](../../rules/testing.md), [project workflow](../../CLAUDE.md), the order of the lead of 2026-12-02 (`ORDER-416.md`, a working file of the tab; not in the repository), [unit wrapper](../../scripts/run-unit-tests.ts), [package commands](../../package.json), [sweep launcher](../../bin/tmax-use), [socket stand-in](../../test/helpers/default-socket-standin.ts), [saturated listener](../../test/helpers/saturated-listener.ts), [CI](../../.github/workflows/ci.yml), the tab's gate script (`GRADE/416/gate.sh`; not in the repository), the first suite log of the tab (`GRADE/416/evidence/suite-unit-run-1-narrow-PATH.log`; not in the repository), the second suite log of the tab (`GRADE/416/evidence/suite-unit.log`; not in the repository).

## Decisions of the user

1. "would it benefit this project to create scripts for thest test run in this project?" (2026-12-02)
2. "have codex create an rfc for the test update. perhaps there should be an option for quite machine stuff but be default it doesn't wait" (2026-12-02)

These decide that an RFC is written for scripts that run the project's tests.
The quiet-machine check is an option.
By default a run starts at once and does not wait for the machine.
Nothing else is attributed to the user as a decision.
Every design name, flag, threshold and file path below is a proposal.
Existing names and paths in evidence describe the files read, not new decisions.
The questions below remain unanswered.

## 0. Summary

Propose a unit entry script and a sweep entry script.
Each supplies a private socket, temp folder and home folder to an existing command.
Each inherits the rest of the environment, including the whole `PATH`.
Each records its folders and removes them after its children stop.
The quiet-machine option waits for load and other heavy runs to clear.
Without that option, neither condition delays launch.

The earlier agent proposal was also for these entry scripts and private values.
It was a proposal before the user spoke, not a user decision.
This RFC retains that shape and adds lifecycle and reporting details for review.

## 1. The problem, with its evidence

The standing order requires every test command, full suite, tmax-use run and editor launch to carry private `TMAX_SOCKET`, `TMPDIR` and `HOME` values on the same command line.
It requires copying `~/.gitconfig` into that home first (the order of the lead, 2026-12-02; not in the repository).
An agent must currently supply that rule at the call site.
The command definitions do not supply that home (`package.json:14-20,35`; `scripts/run-unit-tests.ts:281-284`).

On 2026-11-30 an unquoted here-document delimiter ran tests and a sweep without a private socket or home.
It overwrote a file of the user's configuration.
The date is supplied fact 1 in this RFC request.
The incident and quoted-delimiter rule are recorded in the same order (its rule on the here-document).
A launcher reduces repeated environment setup; it cannot prevent unintended shell execution.

Test runs removed the live editor's default socket twice on 2026-11-28 (`docs/learnings.md:307-309`).
The learning requires private values and a stand-in for default-socket tests (`docs/learnings.md:312-314`).
It also records a real sweep using the real uid and scan root.
Private environment values did not protect that path (`docs/learnings.md:319`).
These scripts are containment for inherited defaults, not a sandbox for arbitrary test code.

On 2026-12-02 a local suite script shortened `PATH` and omitted `herdr`.
One test could not start: `Executable not found in $PATH: "herdr"`, in `test/unit/ledger-scrape.test.ts`.
Supplied fact 3 attributes 16 failures to #345 and 8 outside it.
It says all six affected files passed alone with the shell's whole `PATH`.
Those diagnoses and isolated runs are supplied evidence; not checked here.
The first log confirms 24 failures and 1096.29 seconds (the tab's `suite-unit-run-1-narrow-PATH.log`, lines 1776-1787; not in the repository).
The reported duration of 1096 seconds is the rounding in supplied fact 3.
That run had to be made again, according to that fact.
The scripts must not reconstruct `PATH`.

The local gate requires one-minute load below 10 and no other heavy run (the tab's `GRADE/416/gate.sh`, lines 2-7 and 22-30; not in the repository).
Supplied fact 4 records refusals at loads 26.83, 20.45 and 37.40.
It records starts at 19:24:24 with load 9.42 and 19:50:13 with load 8.74.
It says no other heavy run was present at any check.
These session observations were not checked here.
They explain why load waiting must be optional.

The second log reports 7107 pass, 20 fail and 7128 tests in 1015.94 seconds (the tab's `suite-unit.log`, lines 1766-1777; not in the repository).
Supplied fact 5 rounds that duration to 1016 seconds.
It attributes 16 failures to #345.
It describes the other 4 as two 30-second timeouts and two `lsof` answers.
It records five-minute load 41.61 before the run.
It says clean-main proofs are in progress.
Those classifications and proofs were not checked here.
No failure is treated as a result of this RFC.

The order also requires one heavy run at a time and a load gate (the order of the lead, 2026-12-02).
The later user instruction quoted above makes the check optional in this design.
This proposal does not silently amend that order for current agent work.

## 2. What exists today

### Unit wrapper

`test:unit` invokes `scripts/run-unit-tests.ts` (`package.json:15`).
The wrapper refuses a supplied path naming the default socket (`scripts/run-unit-tests.ts:122-131,355`).
If no socket is supplied, it creates a private socket path and removes its folder on exit (`scripts/run-unit-tests.ts:133-140,353-359`).
It records the default socket's state and fails a guarded exit if that state changed (`scripts/run-unit-tests.ts:119-120,142-152`).
That is detection after the event, not prevention of every unsafe test.

Each test child gets a private `TMPDIR` and inherits the other environment values (`scripts/run-unit-tests.ts:154-158,279-284`).
The wrapper does not create a private `HOME` in that child environment (`scripts/run-unit-tests.ts:281-284`).
It counts leftover temp entries and attempts folder removal (`scripts/run-unit-tests.ts:160-180`).
It handles catchable signals and process exit for the active run folder (`scripts/run-unit-tests.ts:197-207`).
Its stale-folder sweep reads the wrapper's temp root and removes matching abandoned folders (`scripts/run-unit-tests.ts:81-107,195`).
The proposed outer private `TMPDIR` confines that scan to an owned folder.
It must not invoke the wrapper first and isolate it afterwards.

The wrapper has summary-based termination and an inactivity kill (`scripts/run-unit-tests.ts:291-329`).
It derives the result of a forced post-summary exit from the reported failures (`scripts/run-unit-tests.ts:334-344`).
It selects unit files, supports explicit targets and passes flags to Bun (`scripts/run-unit-tests.ts:209-273`).
It handles continuation and final batch reporting (`scripts/run-unit-tests.ts:349-376`).
The proposal keeps these responsibilities there.

### Commands and sweep entry

| Existing command | Definition read |
|---|---|
| `test` | Unit, then adw, then integration, joined by `&&` (`package.json:14`) |
| `test:unit` | Unit wrapper (`package.json:15`) |
| `test:adw` | Wrapper with `--adw` (`package.json:16`) |
| `test:tabled` | Wrapper with `--tabled` (`package.json:17`) |
| `test:bench` | Wrapper targeting `bench/tests/` (`package.json:18`) |
| `test:integration` | Direct Bun test of `test/integration/` with its timeout (`package.json:19`) |
| `test:tmax-use` | `bin/tmax-use test` (`package.json:20`) |
| `test:trt` | `bin/trt` (`package.json:35`) |

`bin/tmax-use` resolves its project folder and execs Bun on `tmax-use/test/cli.ts`, forwarding arguments (`bin/tmax-use:5-13`).
It does not set the private environment (`bin/tmax-use:1-13`).
Sweep internals and `bin/trt` internals: not checked.

### Default-socket test helpers

`DefaultSocketStandIn.reserve()` reserves a folder with exclusive `mkdir` and retries existing names (`test/helpers/default-socket-standin.ts:45-62`).
Its environment supplies `SUDO_UID` (`test/helpers/default-socket-standin.ts:64-67`).
`withDefaultSocket` temporarily clears `TMAX_SOCKET`, sets that uid, and restores both values (`test/helpers/default-socket-standin.ts:129-145`).
The helper can plant a file and release its own folders (`test/helpers/default-socket-standin.ts:86-90,122-126`).
This fixture behavior must remain possible inside the proposed launchers.

The saturated-listener helper makes a private script folder and starts a child at a caller-supplied socket path (`test/helpers/saturated-listener.ts:51-68`).
It fills the accept queue and distinguishes refused connections from timeouts (`test/helpers/saturated-listener.ts:26-30,79-103`).
Its cleanup closes held connections, kills its child and removes its folder (`test/helpers/saturated-listener.ts:106-111`).
It does not itself select a default-socket stand-in (`test/helpers/saturated-listener.ts:51,60,68`).

### RFC-039, testing matrix and CI

RFC-039 marks its fixture work implemented and its wrapper follow-up as separately decided (`docs/rfcs/RFC-039-test-temp-dir-leak.md:3,63`).
Its fixture design owns a folder per test file and keeps a separate log per editor (`docs/rfcs/RFC-039-test-temp-dir-leak.md:65-95`).
Its follow-up proposes private child temp roots, cleanup and stale-root removal (`docs/rfcs/RFC-039-test-temp-dir-leak.md:187-203`).
The current wrapper code above shows that containment exists today.
The fixture implementation itself was not checked.
RFC-039 also records writes under a private home and the corresponding risk to a real configuration (`docs/rfcs/RFC-039-test-temp-dir-leak.md:231-232`).
Temp containment does not replace home isolation.

The testing matrix requires type safety, Bun behavior tests and tmax-use e2e (`rules/testing.md:9-20`).
It prohibits suppressing errors or ignoring exit codes (`rules/testing.md:34-39`).
A launcher is not a replacement for any of these gates.

CI runs `bun run test:unit --timings=.unit-test-timings.json --update-timings` as written (`.github/workflows/ci.yml:64-75`).
CI runs `bun run test:tmax-use` as written (`.github/workflows/ci.yml:76-86`).
Those steps add no private environment or quiet-machine gate (`.github/workflows/ci.yml:70,86`).
The workflow also runs the typecheck commands (`.github/workflows/ci.yml:12-41`).
No CI execution was checked.

## 3. The proposed entry scripts

Proposed files: `scripts/test-unit.ts` and `scripts/test-sweep.ts`.
The unit script wraps `bun run test:unit`.
The sweep script wraps `bun run test:tmax-use`.
Neither replaces or extends the unit wrapper's test selection or timeout logic.
Proposed package aliases: `test:unit:private` and `test:tmax-use:private`.
Keep the existing command definitions to avoid recursion and preserve direct entry points.

Both scripts follow this proposed sequence:

- Parse launcher flags before `--`; pass arguments after it unchanged to the existing command.
- Reject unknown launcher flags and invalid option values before starting a test child.
- If requested, perform the quiet-machine check described below.
- Create an exclusive record at `GRADE/test-runs/<run-id>.json` in the current checkout.
- Create separate private socket, temp and home folders with exclusive temporary names.
- Record each absolute folder name immediately, before creating the next folder or starting a child.
- Use short socket-folder names with proposed prefix `tr-` under the platform temp root; append `/s` for the socket.
- Never enumerate that root or discover folders by prefix.
- Copy the invoking home’s `.gitconfig` into the private home before launch if it exists.
- If it is absent, record that fact; if a present file cannot be copied, fail setup.
- Start the existing command with the inherited environment plus only `TMAX_SOCKET`, `TMPDIR` and `HOME` replaced.
- Stream the command's output without filtering and record its result.
- Wait for owned child processes to stop, remove only the recorded private folders, and report cleanup.

Preserve `PATH` byte for byte, including order and empty components.
Do not set a replacement tool list or add a Bun directory to it.
Preserve the working directory and all other environment variables.
Do not source shell profiles or copy the user's tmax configuration.
Copy `.gitconfig` as a file, not a symlink back to the original.
Its includes and inherited variables may still name external files; this is not filesystem isolation.

The record contains the command and arguments, launcher and child identities, folder names, timestamps, result and cleanup status.
It does not contain the inherited environment or copied config contents.
Print its path and the private paths before child launch.
If recording fails, do not launch; attempt cleanup of every folder already made.
Keep the record outside the private folders so it remains after cleanup.
A killed launcher leaves names available for later manual recovery by exact path.
No automatic scan of older runs is proposed.

For success or test failure, preserve the child's exit status after cleanup.
A spawn or setup failure returns failure and says that no test result was obtained.
A cleanup failure returns failure even if tests passed and names every remaining folder.
On `SIGINT` or `SIGTERM`, stop only the process group created for this run and await its exit before removal.
Propose a 60-second grace period, then termination of that owned group if needed.
This reuses the duration of the wrapper's per-test budget as a proposal, not a measured shutdown requirement (`scripts/run-unit-tests.ts:31-34`).
Report the interrupt rather than a pass.
A child that escapes that process group is a lifecycle limit to prove or report during implementation.
`SIGKILL` cannot promise cleanup; RFC-039 records the same limit (`docs/rfcs/RFC-039-test-temp-dir-leak.md:121`).

At the end print: command, elapsed time, child exit or signal, record path, and cleanup result for each folder.
Keep the existing test summary visible; do not invent a test count or hide known failures.
If no child started, print `not started` and the reason.

## 4. The quiet-machine option

Proposed flag: `--wait-for-quiet`.
Default: absent, no load check, no process gate, no wait for quiet.
Setup still runs before the command; it is not a machine-idle delay.
A quiet laptop and CI incur no waiting gate.

With the option, quiet means both conditions hold:

- The one-minute load average is strictly below the threshold.
- No other heavy run is active on the machine.

Propose threshold 10, taken from the order of the lead and from line 28 of the tab's `GRADE/416/gate.sh`.
Propose `--max-load=<value>` to supply a positive finite threshold.
Propose `--quiet-timeout=<seconds>` to supply a positive finite wait limit.
Both value flags require `--wait-for-quiet`; they never enable waiting implicitly.
Propose a default wait limit of 120 seconds and polling every 10 seconds.
Those durations reuse numbers in the wrapper inactivity budget and the order's load threshold (`scripts/run-unit-tests.ts:35-39`; the order of the lead); they are design choices, not measured optima.
Check immediately and once more at the deadline.
On expiry, print the last load and blockers, return failure, and start no tests.
If load or process inspection fails, print that failure and stop; do not call an unknown machine quiet.

Use the order's heavy-run definitions (the order of the lead, 2026-12-02):

- The executable is the Bun binary and its next argument is exactly `test`.
- The command runs the sweep: `run test:tmax-use`, `tmax-use/test/cli.ts`, or `dist/tmax-use`.

Inspect executable and argument positions, not words embedded in a shell's document text.
The tab's gate already makes that distinction (`GRADE/416/gate.sh`, lines 9-21; not in the repository).
Exclude this launcher's own ancestry from blockers; do not exclude another tab's run.
At each check print elapsed and remaining wait, observed load, threshold, and blocker pids with commands, or their absence.

This is a sampled check, not a machine-wide lock.
Another run can begin after the check or bypass the scripts.
No lock, scheduler or process killing of another tab is proposed.
The existing one-heavy-run discipline remains a rule where these scripts cannot enforce it.

## 5. Migration and alternatives

Propose CI adopt the new private aliases without the waiting option.
Preserve its unit timing arguments from `.github/workflows/ci.yml:70`.
This RFC changes no workflow or package file.

Leave `test:integration`, `test:adw`, `test:tabled`, `test:bench` and `test:trt` unchanged in this proposal.
Leave the aggregate `test` unchanged too.
They still require the explicit private environment at their call sites under the order of the lead.
The proposed unit alias does not claim to run them.
Whether to expand the launchers to cover them is an open question.
The matrix's typecheck gates remain separate (`rules/testing.md:15-20`).

| Alternative | Tradeoff |
|---|---|
| A shell function in each agent profile | Removes typing in that shell; distributes behavior across profiles and leaves CI with a different entry. |
| Keep only the order rule | Requires remembering the environment on every call; the incidents above show missed calls. |
| Put isolation inside the unit runner | Could protect its callers' homes, but does not cover the sweep entry; mixes suite mechanics with launch policy. |
| Replace existing package commands with private launchers | Makes existing names opt into isolation; requires avoiding recursion and checking all callers before migration. |

## 6. Measures of done, questions and scope

### Measures of done

These are proposed implementation checks, not runs performed for this RFC.

- Probe each launcher with a child that reports environment and arguments: only the private values differ; `PATH` and argument boundaries match exactly.
- Put a sentinel executable only on the inherited `PATH`; the child must find it.
- Verify `.gitconfig` copy, absent-file handling, and refusal on a copy or record failure.
- Verify unit delegation preserves explicit targets and timing flags; sweep delegation preserves arguments.
- Verify the default path launches under simulated high load and another heavy run without polling or sleeping.
- Inject quiet, busy, deadline and inspection-error answers; assert start or refusal and printed reasons for both heavy-run kinds.
- Interrupt an owned child and descendant; prove they stop before folder removal and another process is untouched.
- Exercise child success, test failure, spawn failure and cleanup failure; assert status and exact recorded residue names.
- Prove private folders disappear after normal failure and catchable interruption; prove the durable record remains.
- Ensure all wrapper temp scans occur inside the outer private temp folder; never inspect the system temp root for this check.
- Use stand-ins to prove socket protections; never exercise the user's live default socket.
- Then run the required project validation under private values and record actual results without allowing known failures to become passes.

### Questions for the user

None is answered by this RFC. The design above supplies proposals for review.

1. Entry names: add the proposed private aliases, or route the existing unit and sweep names through isolation?
2. Coverage: begin with unit and sweep, or include integration, adw, tabled, bench and trt in the implementation?
3. Quiet policy: use the proposed load threshold and wait durations, or supply different values?
4. Records: keep the proposed `GRADE/test-runs/<run-id>.json` record, or choose another checkout-local location?
5. CI migration: adopt the private aliases with implementation, or keep CI commands unchanged pending separate review?

### Out of scope and not checked

The failures of #345, sweep flakiness and the tmax-use tests themselves are out of scope.
No test selection, retry policy, timeout inside a suite, or expected-failure list is changed.
A machine-wide lock and isolation of every direct editor launch are out of scope.
The RFC index has File, Title, Description and Related columns under Proposed (`docs/rfcs/index.md:23-26`); it is not edited here.
The document follows RFC-048's separation of user decisions, summary, evidence, current state, design, migration and open questions (`docs/rfcs/RFC-048-the-pipeline-as-a-program.md:9-33`; section-title list read).
No scripts were implemented and no tests were run.
Runtime behavior of the proposed launchers, signal handling across platforms, CI results and clean-main failure proofs: not checked.

## 7. Review record

Written from the cited file reads and the supplied session facts on 2026-12-02.
Review of an implementation: not checked; nothing is implemented.
The working agent read the whole document on 2026-12-02 and checked six of its citations against the files (`scripts/run-unit-tests.ts` lines 122-139 and 279-285, `.github/workflows/ci.yml` lines 64-86, RFC-039 lines 231-232, `docs/learnings.md` lines 307-309: all true). It changed one thing: links to the order of the lead and to the files under `GRADE/` are plain names now, because neither is in the repository and a link would be dead on `main`.
