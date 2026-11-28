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
 *   Only macOS is known to refuse the next connection. On Linux the queue
 *   holds more (kern.ipc.somaxconn) or the connection waits; tests that
 *   need the refusal check `refused` and are skipped elsewhere.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Net, { type Socket } from "node:net";

export type SaturatedListener = {
  child: ChildProcess;
  /** The connections that fill the queue. */
  held: Socket[];
  /** Did a connection get refused in the end? (The state the tests need.) */
  refused: boolean;
  folder: string;
};

/** Start a listener with a full accept queue at `path`. `scriptName` is the file the child runs, under `folder` (a name that is not a tmax daemon's). */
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
  let refused = false;
  for (let i = 0; i < 2000 && !refused; i++) {
    const outcome = await new Promise<"connected" | "refused">((resolve) => {
      const socket = new Net.Socket();
      const timer = setTimeout(() => {
        socket.destroy();
        resolve("refused");
      }, 2000);
      socket.once("connect", () => {
        clearTimeout(timer);
        held.push(socket);
        resolve("connected");
      });
      socket.once("error", () => {
        clearTimeout(timer);
        resolve("refused");
      });
      socket.connect(path);
    });
    refused = outcome === "refused";
  }
  return { child, held, refused, folder };
}

/** Stop the listener and remove its script. */
export function closeSaturated(full: SaturatedListener): void {
  for (const socket of full.held) socket.destroy();
  full.child.kill("SIGKILL");
  rmSync(full.folder, { recursive: true, force: true });
}
