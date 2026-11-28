import { describe, expect, test, beforeEach, afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";

// Thread state is repo-tree-scoped (.tmax/ under the git toplevel) — each
// test runs in its OWN temp git repo so logs never accumulate across runs
// and the real repo tree stays clean (gate catch: the real-subprocess
// abort test asserted exactly-1 turn-end in a SHARED log).
let repoDir = "";
const repoDirs: string[] = [];
const originalCwd = process.cwd();
beforeEach(() => {
  repoDir = mkdtempSync(join(tmpdir(), "fikra-bc-"));
  repoDirs.push(repoDir);
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  process.chdir(repoDir);
});
afterAll(() => {
  process.chdir(originalCwd);
  for (const dir of repoDirs) rmSync(dir, { recursive: true, force: true });
});

// #214 (RFC-027 §D3/§D4) — adapter contract v2 + the Claude agent backend.
// Normalization is fixture-tested WITHOUT spawning claude: the pure
// line→events pipeline is exercised with recorded stream-json shapes.

type Editor = Awaited<ReturnType<typeof createStartedEditor>>;
type Event = [string, string][];
type EventList = Event[];

const e = (editor: Editor, expr: string) => executeTlisp(editor, expr);

/** Unwrap a T-Lisp list-of-alists value into JS [[k, v], ...] events. */
function toEvents(tlispValue: { value: unknown }): EventList {
  const raw = tlispValue.value as { value: { value: unknown }[] }[] | null;
  if (!raw) return [];
  return raw.map((ev) =>
    (ev.value as { value: { value: string }[] }[]).map((pair) => {
      const items = pair.value;
      return [String(items[0]!.value), String(items[1]!.value)] as [string, string];
    }),
  );
}

function normalize(editor: Editor, line: string): EventList {
  const escaped = JSON.stringify(line);
  const r = e(editor, `(fikra/backend-claude/fikra-backend-claude-normalize ${escaped})`);
  return toEvents(r as { value: unknown });
}

function field(ev: Event, key: string): string {
  const hit = ev.find((p) => p[0] === key);
  return hit ? String(hit[1]) : "";
}

describe("#214 adapter contract v2", () => {
  test("capabilities: session-resume t; interactive-approvals probes the LIVE CLI", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    expect(String(e(editor, '(fikra/adapter/fikra-backend-capable-p "claude" "session-resume")').type)).toBe("boolean");
    expect(String(e(editor, '(fikra/adapter/fikra-backend-capable-p "claude" "session-resume")').value)).toBe("true");
    // Round-34: claude 2.1.329 HAS --permission-prompt-tool — the probe now
    // answers the LIVE capability (true on this machine). The contract is
    // the PROBE wiring, not a pinned absence.
    const cap = e(editor, '(fikra/adapter/fikra-backend-capable-p "claude" "interactive-approvals")');
    expect(["true", "null"]).toContain(String(cap.value));
  });

  test("register/set/current/list round-trip; unavailable backend refused", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/adapter)");
    e(editor, '(fikra/adapter/fikra-register-backend "nope")');
    // unavailable → set refuses, stays none
    expect(String(e(editor, '(fikra/adapter/fikra-set-backend "nope")').value)).toBe("null");
    expect(String(e(editor, "(fikra/adapter/fikra-current-backend)").value)).toBe("none");
    expect(String(e(editor, '(fikra/adapter/fikra-backend-available-p "nope")').value)).toBe("null");
  });
});

describe("#214 claude args (fixture)", () => {
  test("first turn: no --resume; resume turn carries the session id", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const first = e(editor, '(fikra/backend-claude/fikra-backend-claude-args "do it" nil)');
    const argv1 = (first.value as { value: string }[]).map((v) => String(v.value));
    expect(argv1).toContain("--print");
    expect(argv1).toContain("stream-json");
    expect(argv1).toContain("--verbose");
    expect(argv1).toContain("default");
    expect(argv1).not.toContain("--resume");
    expect(argv1[argv1.length - 1]).toBe("do it");

    const resumed = e(editor, '(fikra/backend-claude/fikra-backend-claude-args "more" "sess-9")');
    const argv2 = (resumed.value as { value: string }[]).map((v) => String(v.value));
    const ri = argv2.indexOf("--resume");
    expect(ri).toBeGreaterThan(-1);
    expect(argv2[ri + 1]).toBe("sess-9");
  });
});

describe("#214 claude normalization (recorded stream-json fixtures)", () => {
  test("system/init → session event", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const evs = normalize(editor, '{"type":"system","subtype":"init","session_id":"abc-123","model":"claude-x"}');
    expect(evs).toHaveLength(1);
    expect(field(evs[0]!, "kind")).toBe("session");
    expect(field(evs[0]!, "id")).toBe("abc-123");
  });

  test("assistant text block → text-delta", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const evs = normalize(editor, '{"type":"assistant","message":{"content":[{"type":"text","text":"The gap buffer is O(1)."}]}}');
    expect(evs).toHaveLength(1);
    expect(field(evs[0]!, "kind")).toBe("text-delta");
    expect(field(evs[0]!, "text")).toBe("The gap buffer is O(1).");
  });

  test("assistant tool_use → tool-call with per-tool summary (Bash → command, Edit → path)", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const bash = normalize(editor, '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"bun test buffer"}}]}}');
    expect(field(bash[0]!, "kind")).toBe("tool-call");
    expect(field(bash[0]!, "tool")).toBe("Bash");
    expect(field(bash[0]!, "summary")).toBe("bun test buffer");

    const edit = normalize(editor, '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Edit","input":{"file_path":"src/x.ts"}}]}}');
    expect(field(edit[0]!, "summary")).toBe("src/x.ts");
  });

  test("mixed content blocks normalize in order", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const evs = normalize(editor, '{"type":"assistant","message":{"content":[{"type":"text","text":"running"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]}}');
    expect(evs).toHaveLength(2);
    expect(field(evs[0]!, "kind")).toBe("text-delta");
    expect(field(evs[1]!, "kind")).toBe("tool-call");
  });

  test("user tool_result → tool-result ok/fail", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const ok = normalize(editor, '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"92 pass","is_error":false}]}}');
    expect(field(ok[0]!, "kind")).toBe("tool-result");
    expect(field(ok[0]!, "summary")).toBe("92 pass");
    expect(field(ok[0]!, "ok")).toBe("true");

    const bad = normalize(editor, '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"boom","is_error":true}]}}');
    // nil (JSON false → T-Lisp nil) stringifies as "null" on the bridge.
    expect(field(bad[0]!, "ok")).toBe("null");
  });

  test("result line → no events (sentinel owns turn-end); unparseable → nil", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    expect(normalize(editor, '{"type":"result","subtype":"success","duration_ms":1200}')).toHaveLength(0);
    const r = e(editor, '(fikra/backend-claude/fikra-backend-claude-normalize "not json")');
    expect(String(r.value)).toBe("null");
  });

  test("non-tool_result blocks in user messages are ignored", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const evs = normalize(editor, '{"type":"user","message":{"content":[{"type":"text","text":"stray"},{"type":"tool_result","tool_use_id":"t1","content":"real","is_error":false}]}}');
    expect(evs).toHaveLength(1);
    expect(field(evs[0]!, "summary")).toBe("real");
  });

  test("REAL subprocess abort: SIGTERM fires the sentinel; guard prevents double turn-end", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    e(editor, "(require-module fikra/thread)");
    e(editor, "(fikra/thread/fikra-thread-init)");
    e(editor, "(fikra/thread/fikra-thread-turn-begin)");
    // Spawn a REAL long-running process through the module's own process
    // plumbing (make-process + sentinel), then abort it.
    // Instrument the sentinel's DISPATCH COMPLETION (grade r2 F1): the
    // test passes a wrapper as :sentinel — the machinery calls it with
    // (pid exit-code) exactly when the real sentinel would run; the wrapper
    // calls the MODULE's own sentinel first, then writes a marker file. The
    // marker therefore proves the module sentinel RAN TO COMPLETION — no
    // timer inference at all.
    const marker = join(tmpdir(), `claude-sentinel-${process.pid}-${Date.now()}.marker`);
    e(editor, `(defun test-claude-sentinel-wrapper (pid exit-code)
                 (progn
                   (fikra-backend-claude-sentinel pid exit-code)
                   (write-file-content "${marker}" (concat (number-to-string pid) ":" (number-to-string exit-code)))))`);
    const pid = e(editor, `(make-process :command '("/bin/sleep" "30")
                             :cwd "/tmp"
                             :filter "fikra-backend-claude-filter"
                             :sentinel "test-claude-sentinel-wrapper")`);
    expect(Number(pid.value)).toBeGreaterThan(0);
    // Wire the module's abort to this pid: set its process handle, abort.
    e(editor, `(fikra/backend-claude/fikra-backend-claude-adopt-process ${Number(pid.value)})`);
    expect(String(e(editor, "(fikra/backend-claude/fikra-backend-claude-abort)").value)).toBe("true");
    // Wait for the marker (the sentinel's dispatch COMPLETED — the wrapper
    // wrote it after the module sentinel returned), then assert. The poll
    // FAILS the test if the sentinel never dispatches within the deadline.
    const { readFileSync, existsSync, rmSync } = await import("node:fs");
    const turnEnds = () => {
      const logPath = String(e(editor, "(fikra/thread/fikra-thread-log-path)").value);
      return readFileSync(logPath, "utf8").trimEnd().split("\n")
        .map((l) => JSON.parse(l).kind).filter((k) => k === "turn-end").length;
    };
    {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !existsSync(marker)) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(existsSync(marker)).toBe(true); // sentinel dispatched, or FAIL
      rmSync(marker, { force: true });
    }
    expect(String(e(editor, "(fikra/thread/fikra-thread-status)").value)).toBe("interrupted");
    expect(turnEnds()).toBe(1);
    for (let i = 0; i < 20; i++) { // 500 ms stability window, re-asserted
      await new Promise((r) => setTimeout(r, 25));
      expect(turnEnds()).toBe(1);
    }
  });

  // r154c (codex gate P1): a send while a turn runs interrupts it and
  // starts a replacement at once — and the killed process's exit lands
  // AFTER the replacement began. That stale exit must not end the
  // replacement (it used to clear its slot and end its turn).
  test("the KILLED process's late exit never ends its REPLACEMENT turn", async () => {
    const stubBin = mkdtempSync(join(tmpdir(), "fikra-claude-stub-"));
    // A harmless stand-in for the CLI: it answers the probes, then idles.
    writeFileSync(join(stubBin, "claude"), "#!/bin/sh\ncase \"$1\" in --version|--help|-h) echo '0.0.0-stub'; exit 0;; esac\nexec sleep 30\n", { mode: 0o755 });
    try {
      const editor = await createStartedEditor("");
      e(editor, "(require-module fikra/backend-claude)");
      // By absolute path: a PATH change after the runtime started does
      // not reach every spawn path (it spawned the real CLI elsewhere).
      e(editor, `(fikra/backend-claude/fikra-backend-claude-set-cli ${JSON.stringify(join(stubBin, "claude"))})`);
      e(editor, "(require-module fikra/adapter)");
      e(editor, "(require-module fikra/chat)");
      e(editor, "(require-module fikra/thread)");
      e(editor, "(fikra/thread/fikra-thread-init)");
      e(editor, '(fikra/adapter/fikra-set-backend-forced "claude")');
      const status = () => String(e(editor, "(fikra/thread/fikra-thread-status)").value);
      const endings = async () => {
        const logPath = String(e(editor, "(fikra/thread/fikra-thread-log-path)").value);
        return readFileSync(logPath, "utf8").trimEnd().split("\n")
          .map((l) => JSON.parse(l)).filter((l) => l.kind === "turn-end").map((l) => l.status as string);
      };
      e(editor, '(fikra/chat/fikra-turn-send "first question")');
      expect(status()).toBe("running");
      // The replacement — interrupt and a new send, back to back.
      e(editor, '(fikra/chat/fikra-turn-send "the replacement")');
      expect(status()).toBe("running");
      // The killed process's exit lands now.
      await new Promise((r) => setTimeout(r, 900));
      expect(status()).toBe("running");
      expect(await endings()).toEqual(["interrupted"]);
      // The replacement ends by its own interrupt — once.
      e(editor, "(fikra/chat/fikra-turn-interrupt)");
      expect(status()).toBe("interrupted");
      await new Promise((r) => setTimeout(r, 900));
      expect(await endings()).toEqual(["interrupted", "interrupted"]);
    } finally {
      rmSync(stubBin, { recursive: true, force: true });
    }
  }, 60000);

  // r154e (codex gate round 4): the old process's exit can also land
  // AFTER its replacement completed — with the slot then empty, a
  // lenient guard accepted it again and appended a second ending to a
  // finished turn (replay then showed the replacement as failed).
  // The sentinels are invoked by BARE name — exactly how make-process
  // invokes them (`(fikra-backend-<x>-sentinel <pid> <code>)`). A
  // module-qualified top-level call of this sentinel reports "Undefined
  // symbol" in some test editors (with the pre-change sources too; the
  // bare name and a zero-arity lookup resolve) — a pre-existing
  // interpreter quirk, named in the ledger, not pursued here.
  test("a stale exit after the replacement COMPLETED appends no second ending", async () => {
    const stubBin = mkdtempSync(join(tmpdir(), "fikra-claude-stub-"));
    writeFileSync(join(stubBin, "claude"), "#!/bin/sh\ncase \"$1\" in --version|--help|-h) echo '0.0.0-stub'; exit 0;; esac\nexec sleep 30\n", { mode: 0o755 });
    try {
      const editor = await createStartedEditor("");
      e(editor, "(require-module fikra/backend-claude)");
      e(editor, "(require-module fikra/thread)");
      e(editor, "(fikra/thread/fikra-thread-init)");
      e(editor, `(fikra/backend-claude/fikra-backend-claude-set-cli ${JSON.stringify(join(stubBin, "claude"))})`);
      const status = () => String(e(editor, "(fikra/thread/fikra-thread-status)").value);
      const endings = async () => {
        const logPath = String(e(editor, "(fikra/thread/fikra-thread-log-path)").value);
        return readFileSync(logPath, "utf8").trimEnd().split("\n")
          .map((l) => JSON.parse(l)).filter((l) => l.kind === "turn-end").map((l) => l.status as string);
      };
      const first = Number(e(editor, '(fikra/backend-claude/fikra-backend-claude-start-turn "first")').value);
      expect(first).toBeGreaterThan(0);
      expect(String(e(editor, "(fikra/backend-claude/fikra-backend-claude-abort)").value)).toBe("true");
      expect(status()).toBe("interrupted");
      const second = Number(e(editor, '(fikra/backend-claude/fikra-backend-claude-start-turn "second")').value);
      expect(status()).toBe("running");
      // The replacement completes first…
      e(editor, `(fikra-backend-claude-sentinel ${second} 0)`);
      expect(status()).toBe("idle");
      // …then the old process's exit lands.
      expect(String(e(editor, `(fikra-backend-claude-sentinel ${first} 1)`).value)).toBe("superseded");
      expect(status()).toBe("idle");
      // (So do both REAL exits.)
      e(editor, `(signal ${second} "SIGKILL")`);
      await new Promise((r) => setTimeout(r, 900));
      expect(status()).toBe("idle");
      expect(await endings()).toEqual(["interrupted", "completed"]);
    } finally {
      rmSync(stubBin, { recursive: true, force: true });
    }
  }, 60000);

  test("abort ends the turn interrupted; the SIGTERM'd sentinel does NOT end it again", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    e(editor, "(fikra/thread/fikra-thread-init)");
    e(editor, "(fikra/thread/fikra-thread-turn-begin)");
    // Simulate abort: mark-aborted + turn-end(interrupted), then the
    // sentinel fires with a non-zero exit — it must SKIP (no double end).
    e(editor, "(fikra/backend-claude/fikra-backend-claude-abort-sim)");
    expect(String(e(editor, "(fikra/thread/fikra-thread-status)").value)).toBe("interrupted");
  });

  test("empty text blocks are dropped (no empty text-deltas)", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    expect(normalize(editor, '{"type":"assistant","message":{"content":[{"type":"text","text":""}]}}')).toHaveLength(0);
  });
});

describe("#214 line accumulation (chunk splitting)", () => {
  test("a JSON object split across chunks reassembles; complete lines flow", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    const feed = (chunk: string) => {
      const r = e(editor, `(fikra/backend-claude/fikra-backend-claude-line-events ${JSON.stringify(chunk)})`);
      return toEvents(r as { value: unknown });
    };
    // Chunk 1: one complete line + a partial second line.
    const evs1 = feed('{"type":"assistant","message":{"content":[{"type":"text","text":"a"}]}}\n{"type":"res');
    expect(evs1).toHaveLength(1);
    expect(field(evs1[0]!, "text")).toBe("a");
    // Chunk 2 completes the partial line (a result → no events).
    const evs2 = feed('ult","subtype":"success"}\n');
    expect(evs2).toHaveLength(0);
    // Chunk 3: two complete lines in one chunk.
    const evs3 = feed('{"type":"assistant","message":{"content":[{"type":"text","text":"b"}]}}\n{"type":"assistant","message":{"content":[{"type":"text","text":"c"}]}}\n');
    expect(evs3).toHaveLength(2);
    expect(field(evs3[0]!, "text")).toBe("b");
    expect(field(evs3[1]!, "text")).toBe("c");
  });
});

describe("#214 filter → FAEP integration (no process)", () => {
  beforeEach(() => {
    // The filter is exercised directly: feed it a chunk and assert the
    // FAEP log received a batch + the session id was recorded.
  });

  test("filter emits a FAEP batch and records the session id", async () => {
    const editor = await createStartedEditor("");
    e(editor, "(require-module fikra/backend-claude)");
    // Init a thread in the tmax repo (cwd) so FAEP has a log. #222: the
    // filter DROPS unknown pids — register the fake pid first.
    e(editor, "(fikra/thread/fikra-thread-init)");
    e(editor, "(fikra/backend-claude/fikra-backend-claude-adopt-pid 0)");
    const chunk = '{"type":"system","subtype":"init","session_id":"fx-1"}\n{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}\n';
    e(editor, `(fikra/backend-claude/fikra-backend-claude-filter 0 ${JSON.stringify(chunk)})`);
    // Session id landed in the thread state.
    expect(String(e(editor, "(fikra/thread/fikra-thread-session-id)").value)).toBe("fx-1");
    // FAEP log has both events (session kind renders as "" — check jsonl).
    const logPath = String(e(editor, "(fikra/thread/fikra-thread-log-path)").value);
    const { readFileSync } = await import("node:fs");
    const lines = readFileSync(logPath, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
    const kinds = lines.map((l) => l.kind);
    expect(kinds).toContain("session");
    expect(kinds).toContain("text-delta");
  });
});
