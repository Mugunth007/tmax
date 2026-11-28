/**
 * @file saturated-listener.ts
 * @description #380 — a Unix listener whose accept queue is full, made with
 *   bun alone. A child listens with backlog 1 and then blocks its event loop
 *   in a busy loop, so it never accepts. This process holds the connections
 *   open until the kernel's queue is full (128 on macOS); from then on the
 *   listener is alive but REFUSES every connection.
 *
 *   That is the state in which "the connection was refused" says nothing
 *   about a socket file: it belongs to a running daemon.
 *
 *   Only macOS is known to refuse the next connection. A test that needs
 *   the state asserts `outcome === "refused"`: a timeout or another error
 *   is NOT that state.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import Net, { type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** How one attempt to connect ended. Only `ECONNREFUSED` is "refused". */
export type ConnectionOutcome = "connected" | "refused" | "timeout" | "error";

/** Classify a failed attempt by the error code the socket gave (`undefined`: the attempt timed out). */
export const classifyFailure = (code: string | undefined): ConnectionOutcome => {
  if (code === undefined) return "timeout";
  return code === "ECONNREFUSED" ? "refused" : "error";
};

export type SaturatedListener = {
  child: ChildProcess;
  /** The connections that fill the queue. */
  held: Socket[];
  /**
   * How the filling ended: "refused" is the state the tests need. "timeout"
   * and "error" are other failures; `null` means the queue was never full
   * (2000 connections were accepted).
   */
  outcome: Exclude<ConnectionOutcome, "connected"> | null;
  /** The error code of the last failed attempt. */
  errorCode: string | undefined;
  folder: string;
};

/**
 * Start a listener with a full accept queue at `path`. `scriptName` is the
 * file the child runs, under a private folder.
 */
export async function saturatedListener(path: string, scriptName = "listener.ts"): Promise<SaturatedListener> {
  const folder = mkdtempSync(join(tmpdir(), "tmax-380-full-"));
  const script = join(folder, scriptName);
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(
    script,
    [
      'import Net from "node:net";',
      "const server = Net.createServer(() => {});",
      'server.listen({ path: process.argv[2], backlog: 1 }, () => {',
      '  console.log("ready");',
      "  const end = Date.now() + 60000;",
      "  while (Date.now() < end) {}",
      "});",
      "",
    ].join("\n"),
  );
  const child = spawn(process.execPath, [script, path], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (chunk: Buffer) => {
      if (String(chunk).includes("ready")) resolve();
    });
    child.once("exit", () => reject(new Error("the full-queue listener exited before it listened")));
    child.once("error", reject);
  });
  const held: Socket[] = [];
  let outcome: SaturatedListener["outcome"] = null;
  let errorCode: string | undefined;
  for (let i = 0; i < 2000 && outcome === null; i++) {
    const attempt = await new Promise<{ outcome: ConnectionOutcome; code?: string }>((resolve) => {
      const socket = new Net.Socket();
      const timer = setTimeout(() => {
        socket.destroy();
        resolve({ outcome: classifyFailure(undefined) });
      }, 2000);
      socket.once("connect", () => {
        clearTimeout(timer);
        held.push(socket);
        resolve({ outcome: "connected" });
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        socket.destroy();
        resolve({ outcome: classifyFailure((error as NodeJS.ErrnoException).code), code: (error as NodeJS.ErrnoException).code });
      });
      socket.connect(path);
    });
    if (attempt.outcome !== "connected") {
      outcome = attempt.outcome;
      errorCode = attempt.code;
    }
  }
  return { child, held, outcome, errorCode, folder };
}

/** Stop the listener and remove its script. */
export function closeSaturated(full: SaturatedListener): void {
  for (const socket of full.held) socket.destroy();
  full.child.kill("SIGKILL");
  rmSync(full.folder, { recursive: true, force: true });
}
