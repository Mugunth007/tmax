import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Socket } from "net";
import { createStartedEditor, executeTlisp } from "../helpers/editor-fixture.ts";
import { connectWithTimeout, forceShutdown, testSocketPath } from "../fixtures/server-test-helpers.ts";
import type { Editor } from "../../src/editor/editor.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { confirmationService } from "../../src/editor/api/confirmation-service.ts";

/**
 * RFC-043, Phase 1, item 9, at the places that call the reporting function:
 * the handler of an `eval` request and the handler of a key press of the
 * daemon, and each callback that starts T-Lisp on its own (a process filter,
 * a sentinel, the callbacks of an HTTP request, a confirmation handler).
 * The checks are 19, 20, 21 and 23 of RFC-043 section 6.4.
 */

const SERVER_TIMEOUT = 60_000;
/** A hook that records: the report of each call, in a global of T-Lisp. */
const RECORDING_HOOK = `
  (defvar dbg-site-reports (list))
  (defun debugger-on-error (report)
    (setq dbg-site-reports (cons report dbg-site-reports)))`;

/** One JSON-RPC request over its own connection. It answers the whole message. */
const rpc = (socketPath: string, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let socket: Socket | undefined;
    const timer = setTimeout(() => {
      socket?.destroy();
      reject(new Error(`${method} timed out`));
    }, 15_000);
    const finish = (message: Record<string, unknown>): void => {
      clearTimeout(timer);
      socket?.destroy();
      resolve(message);
    };
    connectWithTimeout(socketPath).then((connection) => {
      socket = connection;
      let text = "";
      connection.on("data", (chunk) => {
        text += chunk.toString();
        const line = text.split("\n").find((candidate) => candidate.includes('"id":1'));
        if (line) finish(JSON.parse(line) as Record<string, unknown>);
      });
      connection.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
    }, (error: unknown) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });

type ServerFixture = { server: TmaxServer; editor: Editor; socketPath: string };

/** A daemon in a private process, on a private socket, with its own editor. */
const startServer = async (): Promise<ServerFixture> => {
  const editor = await createStartedEditor("");
  const socketPath = testSocketPath("dbg-sites");
  const server = new TmaxServer(socketPath, true, editor, undefined, true);
  await server.start();
  return { server, editor, socketPath };
};

/** Evaluate T-Lisp through the `eval` request. The error message of the daemon for a failure. */
const requestEval = async (socketPath: string, code: string, frameId?: string): Promise<{ value: unknown; error: string | undefined }> => {
  const message = await rpc(socketPath, "eval", { code, ...(frameId ? { frameId } : {}) });
  const error = message.error as { message?: string; data?: { message?: string } } | undefined;
  return { value: message.result, error: error ? error.data?.message ?? error.message : undefined };
};

/** The `*Messages*` entries that hold a text. */
const messagesWith = (editor: Editor, needle: string): string[] =>
  editor.getMessageLog().getEntries().map((entry) => String(entry.text ?? "")).filter((message) => message.includes(needle));

/** Wait until a condition holds, for at most two seconds. */
const until = async (condition: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 80 && !condition(); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(condition()).toBe(true);
};

describe("RFC-043 phase 1: the reporting function at the places of the daemon", () => {
  let fixture: ServerFixture;
  let frameId: string;

  beforeAll(async () => {
    fixture = await startServer();
  }, SERVER_TIMEOUT);

  afterAll(async () => {
    await forceShutdown(fixture.server);
  }, SERVER_TIMEOUT);

  beforeEach(async () => {
    frameId = fixture.server.createFrame("dbg-sites-client");
    executeTlisp(fixture.editor, RECORDING_HOOK);
    executeTlisp(fixture.editor, '(setq dbg-site-reports (list))');
    await requestEval(fixture.socketPath, '(key-bind "Z" "(dbg-site-fail)" "normal")');
  });

  test("check 19: an eval request that fails returns its error, calls no hook, and its stack is the one --backtrace shows", async () => {
    const failed = await requestEval(fixture.socketPath, "(car 1)");
    expect(failed.error).toContain("car requires a list argument");
    expect(String((await requestEval(fixture.socketPath, "(length dbg-site-reports)")).value)).not.toBe("1");

    const stack = await requestEval(fixture.socketPath, "(tlisp-backtrace)");
    expect(JSON.stringify(stack.value)).toContain("car");
  });

  test("check 20: after an error in a key command, the error of a later eval request is the latest one, and the report of the key command is still there", async () => {
    const key = await rpc(fixture.socketPath, "keypress", { key: "Z", frameId });
    expect(key.error).toBeUndefined();
    const reports = String((await requestEval(fixture.socketPath, "(length dbg-site-reports)")).value);
    expect(reports).toBe("1");

    await requestEval(fixture.socketPath, "(cdr 1)");
    const latest = JSON.stringify((await requestEval(fixture.socketPath, "(tlisp-backtrace)")).value);
    expect(latest).toContain("cdr");
    expect(latest).not.toContain("dbg-site-fail");

    // `debugger-last-error` opens the latest report of the frame that runs it.
    const report = await requestEval(fixture.socketPath, `(debugger-last-report "${frameId}")`);
    expect(JSON.stringify(report.value)).toContain("dbg-site-fail");
  });

  test("a key press reports for the frame that made the request, with the count of that owner", async () => {
    const owners = async (): Promise<string> =>
      JSON.stringify((await requestEval(fixture.socketPath, '(mapcar (lambda (report) (hashmap-get report "owner")) dbg-site-reports)')).value);
    const counts = async (): Promise<string> =>
      JSON.stringify((await requestEval(fixture.socketPath, '(mapcar (lambda (report) (hashmap-get report "count")) dbg-site-reports)')).value);

    await rpc(fixture.socketPath, "keypress", { key: "Z", frameId });
    await rpc(fixture.socketPath, "keypress", { key: "Z", frameId });
    // The reports are kept newest first.
    expect(await owners()).toBe(JSON.stringify([frameId, frameId]));
    expect(await counts()).toBe(JSON.stringify([2, 1]));

  });

  test("check 23: when the frame of a client goes away, its report, its buffer and its state go with it, and another frame keeps its own", async () => {
    // The hook of the module, not the recording one: the module keeps a state
    // for each owner, and that state must go too.
    executeTlisp(fixture.editor, '(defun debugger-on-error (report) (editor/commands/debugger/debugger-on-error report))');
    executeTlisp(fixture.editor, '(defun dbg-site-fail-x () (cdr 1))');
    executeTlisp(fixture.editor, '(key-bind "X" "(dbg-site-fail-x)" "normal")');
    const other = fixture.server.createFrame("dbg-sites-other");
    const value = async (code: string): Promise<string> => JSON.stringify((await requestEval(fixture.socketPath, code)).value);

    await rpc(fixture.socketPath, "keypress", { key: "Z", frameId });
    await rpc(fixture.socketPath, "keypress", { key: "X", frameId: other });
    expect(await value(`(member "*Backtrace:${frameId}*" (buffer-list))`)).toContain("Backtrace");
    expect(await value(`(debugger-last-report "${other}")`)).toContain("dbg-site-fail-x");
    expect(await value("(editor/commands/debugger/debugger-owner-count)")).toBe("2");

    (fixture.server as unknown as { deleteFrame: (id: string) => void }).deleteFrame(frameId);

    expect(await value(`(debugger-last-report "${frameId}")`)).toBe("null");
    expect(await value(`(member "*Backtrace:${frameId}*" (buffer-list))`)).toBe("null");
    expect(await value("(editor/commands/debugger/debugger-owner-count)")).toBe("1");
    // The other frame is not changed.
    expect(await value(`(debugger-last-report "${other}")`)).toContain("dbg-site-fail-x");
    expect(await value(`(member "*Backtrace:${other}*" (buffer-list))`)).toContain("Backtrace");
  });
});

describe("RFC-043 phase 1: the reporting function at the callback sites", () => {
  let editor: Editor;

  beforeEach(async () => {
    editor = await createStartedEditor("");
    executeTlisp(editor, RECORDING_HOOK);
    executeTlisp(editor, '(setq dbg-site-reports (list))');
  });

  test("check 21: a process filter that fails is reported once, to *Messages*, and opens no report", async () => {
    executeTlisp(editor, '(make-process :command (list "sh" "-c" "echo dbg-site-output") :filter "dbg-site-no-such-filter")');
    await until(() => messagesWith(editor, "dbg-site-no-such-filter").length > 0);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(messagesWith(editor, "dbg-site-no-such-filter")).toHaveLength(1);
    expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
  });

  test("check 21: the same failing filter on two processes is written once, and does not fill *Messages*", async () => {
    for (let process = 0; process < 2; process++) {
      executeTlisp(editor, '(make-process :command (list "sh" "-c" "echo dbg-site-output; echo dbg-site-output") :filter "dbg-site-no-such-filter")');
    }
    await until(() => messagesWith(editor, "dbg-site-no-such-filter").length > 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(messagesWith(editor, "dbg-site-no-such-filter")).toHaveLength(1);
  });

  test("check 21: a sentinel that fails is reported once, to *Messages*, and opens no report", async () => {
    executeTlisp(editor, '(make-process :command (list "sh" "-c" "echo dbg-site-output") :sentinel "dbg-site-no-such-sentinel")');
    await until(() => messagesWith(editor, "dbg-site-no-such-sentinel").length > 0);
    expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
  });

  test("check 21: the filter and the completion of an HTTP request that fail are each reported once, to *Messages*", async () => {
    const served = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("dbg-site-chunk"),
    });
    try {
      executeTlisp(editor, `(http-request "http://127.0.0.1:${served.port}/" :method "GET" :filter "dbg-site-no-such-http-filter")`);
      await until(() => messagesWith(editor, "fikra-http-complete").length > 0);
      expect(messagesWith(editor, "dbg-site-no-such-http-filter")).toHaveLength(1);
      expect(messagesWith(editor, "fikra-http-complete")).toHaveLength(1);
      expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
    } finally {
      await served.stop(true);
    }
  });

  const COMINT = "*sh*";
  // The output of a comint command is a callback that starts T-Lisp for each
  // line: it appends the line to the buffer of the command. Every stream and
  // the last line without a newline go through the same append.
  const comint = (editor: Editor, script: string): void => {
    // Two arguments: the buffer of the command is named after it (`*sh*`).
    executeTlisp(editor, `(comint-run "sh" (list "-c" ${JSON.stringify(script)}))`);
  };
  const comintText = (editor: Editor): string => String(executeTlisp(editor, `(progn (buffer-switch "${COMINT}") (buffer-text))`).value);
  const readOnly = (editor: Editor, on: boolean): void => {
    executeTlisp(editor, `(buffer-set-read-only ${on ? "t" : "nil"} "${COMINT}")`);
  };

  test("check 21: the output of a comint command is appended, and no error is reported", async () => {
    comint(editor, "echo out-line; echo err-line 1>&2; printf tail");
    await until(() => comintText(editor).includes("tail"));
    expect(comintText(editor)).toContain("out-line");
    expect(comintText(editor)).toContain("err-line");
    expect(messagesWith(editor, "read-only")).toHaveLength(0);
    expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
  });

  for (const [stream, script] of [
    ["stdout", "echo a; echo b"],
    ["stderr", "echo a 1>&2; echo b 1>&2"],
    ["the last line without a newline", "printf tail"],
  ] as const) {
    test(`check 21: an append of ${stream} that fails is reported once, to *Messages*, and opens no report`, async () => {
      comint(editor, script);
      readOnly(editor, true);
      await until(() => messagesWith(editor, "Buffer is read-only").length > 0);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(messagesWith(editor, "Buffer is read-only")).toHaveLength(1);
      expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
    });
  }

  test("check 21: output that is appended after a failed append is not reported", async () => {
    comint(editor, "echo first; sleep 0.4; echo second");
    readOnly(editor, true);
    await until(() => messagesWith(editor, "Buffer is read-only").length > 0);
    readOnly(editor, false);
    await until(() => comintText(editor).includes("second"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The first line could not be appended; the second was, and it made no report.
    expect(comintText(editor)).not.toContain("first");
    expect(messagesWith(editor, "Buffer is read-only")).toHaveLength(1);
  });

  test("check 21: a confirmation handler that fails is reported once, to *Messages*", async () => {
    confirmationService.reset();
    executeTlisp(editor, '(confirmation-handler-register "dbg-sites" "dbg-site-no-such-handler")');
    // The handler that the confirmation service holds is the one the primitive
    // registered: it evaluates the T-Lisp of the handler, and nothing else.
    // (A token cannot be minted outside a live turn of fikra.)
    const handlers = (confirmationService as unknown as { handlers: Map<string, (id: number, detail: string, kind: string, scope: string) => void> }).handlers;
    const handler = handlers.get("dbg-sites")!;
    expect(handler).toBeDefined();
    handler(1, "x", "write-file", "main/1");
    expect(messagesWith(editor, "dbg-site-no-such-handler")).toHaveLength(1);
    expect(String(executeTlisp(editor, "(length dbg-site-reports)").value)).toBe("0");
  });
});
