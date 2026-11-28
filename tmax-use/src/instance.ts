/**
 * @file instance.ts
 * @description TmaxInstance — daemon lifecycle management.
 *
 * Two ways to obtain an instance:
 *   - `TmaxInstance.launch(opts)` — spawn a fresh daemon from a clean slate,
 *     poll readiness, hand back a connected instance. Mirrors the proven
 *     spawn+poll pattern from `adws/adw-run-e2e.ts:startDaemon`.
 *   - `TmaxInstance.connect(opts)` — attach to a daemon already running on
 *     `socketPath`, verifying it responds to `(+ 1 1)`.
 *
 * Both are TaskEither chains so failures compose with the rest of the
 * control library. `close()` is idempotent and swallows teardown errors.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { existsSync, promises as fs, realpathSync, unlinkSync } from 'fs';
import { join } from 'path';
import { TaskEither, Either, TaskEitherUtils } from '../../src/utils/task-either.ts';
import { TmaxUseError, leftT, rightT, rightE, leftE } from './errors.ts';
import { Frame } from './frame.ts';
import { createRealClient, TmaxClient, ClientOptions } from './client.ts';

const PROJECT_ROOT = realpathSync(join(new URL('..', import.meta.url).pathname, '..'));

/** Path to `src/server/server.ts` resolved from the project root. */
export const DEFAULT_SERVER_PATH = join(PROJECT_ROOT, 'src', 'server', 'server.ts');

export interface InstanceOptions {
  /** Socket path the daemon will listen on. Defaults to `TMAX_SOCKET`;
   *  without it the default socket is refused (#380). */
  readonly socketPath?: string;
  /** Override the daemon script (defaults to src/server/server.ts). */
  readonly serverPath?: string;
  /** Override the cwd for the daemon subprocess (defaults to project root). */
  readonly cwd?: string;
  /** Extra env vars passed to the daemon. TMAX_SOCKET is always set. */
  readonly env?: Record<string, string>;
}

/**
 * Injectable subprocess hooks so unit tests don't actually spawn a daemon.
 * Real callers use the defaults; tests pass stubs.
 */
export interface InstanceDeps {
  /** Spawn the daemon subprocess. Return the child handle (do not await exit). */
  readonly spawnDaemon: (spec: SpawnSpec) => TaskEither<TmaxUseError, ChildProcessWithoutNullStreams>;
  /** Stop a previously spawned daemon: best-effort `(editor-quit)`, poll, SIGKILL. */
  readonly stopDaemon: (child: ChildProcessWithoutNullStreams | null, socketPath: string) => TaskEither<TmaxUseError, void>;
  /** Construct a client bound to this socket (real or stub). */
  readonly makeClient: (opts: ClientOptions) => TmaxClient;
}

export interface SpawnSpec {
  readonly socketPath: string;
  readonly serverPath: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
}

/** Real spawn that starts `bun src/server/server.ts` with `TMAX_SOCKET` set. */
function spawnDaemonReal(spec: SpawnSpec): TaskEither<TmaxUseError, ChildProcessWithoutNullStreams> {
  return TaskEither.from(async () => {
    try {
      const child = spawn('bun', [spec.serverPath], {
        cwd: spec.cwd,
        stdio: 'ignore',
        env: { ...process.env, TMAX_SOCKET: spec.socketPath, ...spec.env },
      }) as ChildProcessWithoutNullStreams;
      child.on('error', () => { /* surfaced via readiness poll */ });
      return rightE<ChildProcessWithoutNullStreams>(child);
    } catch (err) {
      return leftE<ChildProcessWithoutNullStreams>(
        TmaxUseError.daemonNotResponsive(spec.socketPath, `spawn failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  });
}

/** Real teardown: send `(editor-quit)`, poll the socket away, SIGKILL fallback. */
function stopDaemonReal(child: ChildProcessWithoutNullStreams | null, socketPath: string): TaskEither<TmaxUseError, void> {
  return TaskEither.from(async () => {
    if (child) {
      // Best-effort: send editor-quit via the CLI. Swallow all errors.
      try {
        const { runClientReal } = await import('./client.ts');
        await runClientReal({ socketPath, cwd: PROJECT_ROOT })(['--eval', '(editor-quit)']).run();
      } catch { /* daemon may already be down */ }
    }
    // Poll for the socket file to disappear (up to 3s).
    for (let i = 0; i < 30; i++) {
      if (!existsSync(socketPath)) {
        if (child && !child.killed) {
          try { child.kill('SIGKILL'); } catch { /* noop */ }
        }
        return rightE<void>(undefined);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    // Force-kill any orphan we spawned.
    if (child && !child.killed) {
      try { child.kill('SIGKILL'); } catch { /* noop */ }
    }
    try { unlinkSync(socketPath); } catch { /* already gone */ }
    // BUG-61: best-effort remove the isolated workspace dir we created.
    try { await fs.rm(`${socketPath}-ws`, { recursive: true, force: true }); } catch { /* already gone */ }
    return rightE<void>(undefined);
  });
}

/**
 * tmax-use daemon handle. Owns (or attaches to) the daemon subprocess and
 * produces `Frame` instances bound to its socket.
 */
export class TmaxInstance {
  private constructor(
    readonly socketPath: string,
    readonly client: TmaxClient,
    private readonly deps: InstanceDeps,
    private readonly spawnedChild: ChildProcessWithoutNullStreams | null,
    private readonly attached: boolean,
  ) {}

  /** Spawn a fresh daemon and wait for it to be responsive. */
  static launch(opts: InstanceOptions = {}, deps?: Partial<InstanceDeps>): TaskEither<TmaxUseError, TmaxInstance> {
    const guarded = instanceSocketPath(opts);
    if (Either.isLeft(guarded)) return leftT<TmaxInstance>(guarded.left);
    const socketPath = guarded.right;
    const serverPath = opts.serverPath ?? DEFAULT_SERVER_PATH;
    const cwd = opts.cwd ?? PROJECT_ROOT;
    // BUG-61: isolate the daemon's workspace per instance so it does NOT
    //    restore the real ~/.config/tmax/workspaces/default.json (stale test
    //    buffers were polluting playbook runs — e.g. eval-24's 3-buffer cycle
    //    broke when a leftover buffer was restored). core/workspace.ts:42
    //    honors TMAX_WORKSPACE_DIR over the HOME-based default. Derived from
    //    the unique socketPath so it pairs with the socket (+ cleanup).
    const workspaceDir = `${socketPath}-ws`;
    const env = { TMAX_WORKSPACE_DIR: workspaceDir, ...opts.env };
    const fullDeps: InstanceDeps = {
      spawnDaemon: deps?.spawnDaemon ?? spawnDaemonReal,
      stopDaemon: deps?.stopDaemon ?? stopDaemonReal,
      makeClient: deps?.makeClient ?? ((c) => createRealClient(c)),
    };

    const spec: SpawnSpec = { socketPath, serverPath, cwd, env };

    // 1. Tear down any stale daemon squatting on the socket, then 2. remove a
    //    lingering socket file. Both are best-effort cleanup.
    const preCleanup: TaskEither<TmaxUseError, void> = TaskEither.from(async () => {
      try { await fullDeps.stopDaemon(null, socketPath).run(); } catch { /* fine */ }
      try { await fs.unlink(socketPath); } catch { /* fine */ }
      // BUG-61: remove a lingering isolated workspace dir from a prior run.
      try { await fs.rm(`${socketPath}-ws`, { recursive: true, force: true }); } catch { /* fine */ }
      return rightE<void>(undefined);
    });

    // 3. Spawn the daemon.
    return preCleanup
      .flatMap(() => fullDeps.spawnDaemon(spec))
      .flatMap((child) => {
        // 4. Poll the socket file (30 × 100ms = 3s). Matches the proven pattern
        //    in adws/adw-run-e2e.ts and stopDaemonReal below.
        //    #138: raised from 30 to 400 (40s) — daemon takes ~6s under load.
        const socketReady: TaskEither<TmaxUseError, void> = TaskEitherUtils.retry(
          () => TaskEither.from(async () =>
            existsSync(socketPath)
              ? rightE<void>(undefined)
              : leftE<void>(TmaxUseError.daemonNotResponsive(socketPath, 'socket not yet present')),
          ),
          400,
          100,
        );
        // 5. Poll eval responsiveness (20 × 100ms = 2s).
        const evalReady = (client: TmaxClient): TaskEither<TmaxUseError, void> => TaskEitherUtils.retry(
          () => client.eval('(+ 1 1)').flatMap((v) =>
            v.trim() === '2'
              ? rightT<void>(undefined)
              : leftT<void>(TmaxUseError.daemonNotResponsive(socketPath, `(+ 1 1) returned ${JSON.stringify(v)}`)),
          ),
          20,
          100,
        );
        const client = fullDeps.makeClient({ socketPath, cwd, clientPath: undefined });
        return socketReady.flatMap(() =>
          evalReady(client).map(() => new TmaxInstance(socketPath, client, fullDeps, child, false)),
        );
      });
  }

  /** Attach to an already-running daemon. Verifies `(+ 1 1)` responds. */
  static connect(opts: InstanceOptions = {}, deps?: Partial<InstanceDeps>): TaskEither<TmaxUseError, TmaxInstance> {
    const guarded = instanceSocketPath(opts);
    if (Either.isLeft(guarded)) return leftT<TmaxInstance>(guarded.left);
    const socketPath = guarded.right;
    const cwd = opts.cwd ?? PROJECT_ROOT;
    const fullDeps: InstanceDeps = {
      spawnDaemon: deps?.spawnDaemon ?? spawnDaemonReal,
      stopDaemon: deps?.stopDaemon ?? stopDaemonReal,
      makeClient: deps?.makeClient ?? ((c) => createRealClient(c)),
    };
    if (!existsSync(socketPath)) {
      return leftT<TmaxInstance>(TmaxUseError.daemonNotResponsive(socketPath, 'socket not present'));
    }
    const client = fullDeps.makeClient({ socketPath, cwd, clientPath: undefined });
    return client.eval('(+ 1 1)').flatMap((v) =>
      v.trim() === '2'
        ? rightT<TmaxInstance>(new TmaxInstance(socketPath, client, fullDeps, null, true))
        : leftT<TmaxInstance>(TmaxUseError.daemonNotResponsive(socketPath, `(+ 1 1) returned ${JSON.stringify(v)}`)),
    );
  }

  /** Create a `Frame` bound to this instance's daemon socket. */
  frame(name?: string, opts?: { width?: number; height?: number; waitIterations?: number }): Frame {
    return new Frame(this.client, name, opts);
  }

  /** Tear down the daemon (only if we spawned it). Idempotent. */
  close(): TaskEither<TmaxUseError, void> {
    if (this.attached || this.spawnedChild === null) {
      // We attached; do not kill the daemon the caller owns.
      return rightT<void>(undefined);
    }
    return this.deps.stopDaemon(this.spawnedChild, this.socketPath);
  }
}

/** Default socket path — delegates to the shared src/core/socket-path.ts (BUG-30). */
import { defaultSocketPath, namesCanonicalSocket } from "../../src/core/socket-path.ts";
export { defaultSocketPath };

/**
 * #380 — the socket an instance works on, or an error when that is the
 * default socket (`/tmp/tmax-<uid>/server`) and `TMAX_SOCKET` did not say
 * so. The default socket belongs to the editor the user is running:
 * `launch` evaluates `(editor-quit)` on its socket and removes the file,
 * so nothing may point it there by accident. Only `TMAX_SOCKET` names
 * that socket on purpose. The question is asked about the FILE
 * (`namesCanonicalSocket`), so another spelling of its path is refused too.
 */
function instanceSocketPath(opts: InstanceOptions): Either<TmaxUseError, string> {
  const socketPath = opts.socketPath ?? defaultSocketPath();
  if (!namesCanonicalSocket(socketPath) || process.env.TMAX_SOCKET === socketPath) {
    return Either.right<string, TmaxUseError>(socketPath);
  }
  return Either.left<TmaxUseError, string>(
    TmaxUseError.daemonNotResponsive(
      socketPath,
      'refused: that is the socket of the user\'s running editor — pass socketPath or set TMAX_SOCKET (#380)',
    ),
  );
}
