/**
 * @file private-env.ts
 * @description The private environment that every benchmark which starts a
 * daemon needs on the development machine (RFC-044 §9).
 *
 * The default socket, `/tmp/tmax-<uid>/server`, belongs to the live editor
 * of the user. A benchmark that spawns a daemon must carry its own
 * `TMAX_SOCKET`, a private `TMPDIR` and a private `HOME`. This helper reads
 * the socket path and refuses the ones that would hit a live editor.
 */

/** The folders of the live editors on the development machine. A socket inside one of them is never a benchmark's. */
function liveSocketFolders(): string[] {
  const uid = process.getuid?.();
  const folders = ["/tmp/tmax-demo"];
  if (uid !== undefined) folders.push(`/tmp/tmax-${uid}`);
  return folders;
}

/**
 * The private socket path, or an error that says why it is not private.
 * Used by the benchmarks that start a daemon or a test suite (`e2e`,
 * `suite-time`).
 */
export function requirePrivateSocket(): string {
  const socket = process.env.TMAX_SOCKET;
  if (!socket) {
    throw new Error(
      "TMAX_SOCKET is not set. A benchmark that starts a daemon needs a private environment: "
      + "TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$(mktemp -d)",
    );
  }
  for (const folder of liveSocketFolders()) {
    if (socket === folder || socket.startsWith(`${folder}/`)) {
      throw new Error(
        `TMAX_SOCKET=${socket} is inside ${folder}, the socket folder of a live editor. Use a private one: TMAX_SOCKET=$(mktemp -d)/s`,
      );
    }
  }
  return socket;
}
