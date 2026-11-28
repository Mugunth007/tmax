/**
 * @file instance.test.ts
 * @description Unit tests for TmaxInstance.launch/connect/close. Uses mocked
 *   InstanceDeps so no real daemon is spawned.
 */
import { afterEach, afterAll, describe, test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DefaultSocketStandIn, withDefaultSocket } from '../../helpers/default-socket-standin.ts';
import { TmaxInstance, InstanceOptions } from '../../../tmax-use/src/instance.ts';
import { Frame } from '../../../tmax-use/src/frame.ts';
import { TmaxUseError } from '../../../tmax-use/src/errors.ts';
import { TaskEither, Either } from '../../../src/utils/task-either.ts';
import type { ChildProcessWithoutNullStreams } from 'child_process';

/** Minimal fake child handle — only used as a sentinel for deps bookkeeping. */
function fakeChild(): ChildProcessWithoutNullStreams {
  return { killed: false, kill: () => true } as unknown as ChildProcessWithoutNullStreams;
}

/** Fake client that responds to `(+ 1 1)` with "2" and records eval calls. */
function fakeClient(responses: Record<string, string> = { '(+ 1 1)': '2' }): { calls: string[]; client: any } {
  const calls: string[] = [];
  const client = {
    eval: (expr: string) => {
      calls.push(expr);
      const v = responses[expr];
      if (v === undefined) return TaskEither.left<TmaxUseError, string>(TmaxUseError.evalError('unknown', expr));
      return TaskEither.right<string, TmaxUseError>(v);
    },
    open: (_p: string) => TaskEither.right<void, TmaxUseError>(undefined),
    keys: (_v: readonly string[]) => TaskEither.right<void, TmaxUseError>(undefined),
  };
  return { calls, client: client as any };
}

describe('TmaxInstance.launch', () => {
  // The fake spawnDaemon never creates the socket, so launch's socket-readiness
  // poll runs its full budget (~3s of 30×100ms retries) before concluding the
  // daemon is unresponsive and returning Left. Under full-suite CPU load the
  // setTimeout-driven polling slips past bun's default 5s test timeout, so give
  // this deliberately-slow unit test explicit headroom.
  test('launch returns instance and calls spawn+makeClient', async () => {
    let spawned = false;
    let madeClient = false;
    const { client, calls } = fakeClient();
    const r = await TmaxInstance.launch(
      { socketPath: '/tmp/test-launch.socket' },
      {
        spawnDaemon: () => { spawned = true; return TaskEither.right(fakeChild()); },
        stopDaemon: () => TaskEither.right(undefined),
        makeClient: () => { madeClient = true; return client; },
      },
    ).run();
    expect(Either.isLeft(r)).toBe(true);
    expect(spawned).toBe(true);
    expect(madeClient).toBe(true);
    expect(calls.length).toBe(0);
  }, 15000);

  test('launch isolates the workspace via TMAX_WORKSPACE_DIR (BUG-61/#110)', async () => {
    // The daemon must be spawned with an isolated workspace dir (derived from
    // the socket path) so it does NOT restore the real ~/.config/tmax workspace.
    let capturedEnv: Record<string, string> | undefined;
    const { client } = fakeClient();
    await TmaxInstance.launch(
      { socketPath: '/tmp/test-launch-ws.socket' },
      {
        spawnDaemon: (spec) => { capturedEnv = spec.env; return TaskEither.right(fakeChild()); },
        stopDaemon: () => TaskEither.right(undefined),
        makeClient: () => client,
      },
    ).run();
    expect(capturedEnv).toBeDefined();
    expect(capturedEnv!.TMAX_WORKSPACE_DIR).toBe('/tmp/test-launch-ws.socket-ws');
  }, 15000);

  test('opts.env.TMAX_WORKSPACE_DIR overrides the derived default (BUG-61/#110)', async () => {
    let capturedEnv: Record<string, string> | undefined;
    const { client } = fakeClient();
    await TmaxInstance.launch(
      { socketPath: '/tmp/test-launch-ws2.socket', env: { TMAX_WORKSPACE_DIR: '/custom/ws' } },
      {
        spawnDaemon: (spec) => { capturedEnv = spec.env; return TaskEither.right(fakeChild()); },
        stopDaemon: () => TaskEither.right(undefined),
        makeClient: () => client,
      },
    ).run();
    expect(capturedEnv!.TMAX_WORKSPACE_DIR).toBe('/custom/ws');
  }, 15000);
});

describe('TmaxInstance.connect', () => {
  test('connect rejects when socket file is absent', async () => {
    const r = await TmaxInstance.connect(
      { socketPath: '/tmp/definitely-not-here.socket' },
      {
        spawnDaemon: () => TaskEither.right(fakeChild()),
        stopDaemon: () => TaskEither.right(undefined),
        makeClient: () => fakeClient().client,
      },
    ).run();
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) {
      expect(r.left._tag).toBe('DaemonNotResponsive');
    }
  });
});

describe('TmaxInstance.frame + close', () => {
  test('frame() returns a Frame bound to the client', () => {
    const { client } = fakeClient();
    const f = new Frame(client, 'label', { width: 80, height: 24 });
    expect(f.name).toBe('label');
  });

  test('close() on an attached instance is a no-op (Right)', async () => {
    const stopCalls: Array<{ child: unknown; socket: string }> = [];
    const { client } = fakeClient();
    const socketPath = `/tmp/test-instance-${process.pid}-${Date.now()}.socket`;
    const { writeFileSync, unlinkSync, existsSync } = await import('fs');
    writeFileSync(socketPath, '');
    try {
      const r = await TmaxInstance.connect(
        { socketPath },
        {
          spawnDaemon: () => TaskEither.right(fakeChild()),
          stopDaemon: (child, socket) => { stopCalls.push({ child, socket }); return TaskEither.right(undefined); },
          makeClient: () => client,
        },
      ).run();
      expect(Either.isRight(r)).toBe(true);
      if (Either.isRight(r)) {
        const closeR = await r.right.close().run();
        expect(Either.isRight(closeR)).toBe(true);
        expect(stopCalls.length).toBe(0);
      }
    } finally {
      if (existsSync(socketPath)) unlinkSync(socketPath);
    }
  });
});


// #380: `/tmp/tmax-<uid>/server` is the socket of the user's running editor.
// launch() evaluates `(editor-quit)` on its socket and removes the file, so
// neither launch() nor connect() may fall back to it by accident. The tests
// use a STAND-IN (test/helpers/default-socket-standin.ts): the default path
// of a uid that has no account, in a folder reserved for this process.
describe('#380 — TmaxInstance never works on the default socket unless TMAX_SOCKET says so', () => {
  const standIn = DefaultSocketStandIn.reserve();
  afterAll(() => standIn.release());

  /** Put a stand-in file at the default path and return its identity. The folder is not emptied: the links of the spellings point into it. */
  const plantStandIn = (): string => standIn.plantFile();

  /** launch() with the given options; counts what the cleanup and the spawn were asked to do. */
  const launchWithSpies = async (opts: InstanceOptions) => {
    const calls = { stop: 0, spawn: 0, client: 0 };
    const outcome = await TmaxInstance.launch(opts, {
      spawnDaemon: () => { calls.spawn++; return TaskEither.right(fakeChild()); },
      stopDaemon: () => { calls.stop++; return TaskEither.right(undefined); },
      makeClient: () => { calls.client++; return fakeClient().client; },
    }).run();
    return { calls, outcome };
  };

  /** The error of a refused launch, or a failure when the launch was not refused. */
  const refusalOf = (outcome: Awaited<ReturnType<typeof launchWithSpies>>['outcome']): TmaxUseError => {
    if (!Either.isLeft(outcome)) throw new Error('launch was not refused');
    return outcome.left;
  };

  test('launch() with no socket path and no TMAX_SOCKET refuses: nothing is asked to quit, nothing removed', async () => {
    await withDefaultSocket(standIn, async () => {
      const before = plantStandIn();
      const { calls, outcome } = await launchWithSpies({});
      const error = refusalOf(outcome);
      expect(error._tag).toBe('DaemonNotResponsive');
      if (error._tag === 'DaemonNotResponsive') {
        expect(error.socketPath).toBe(standIn.socket);
        expect(error.message).toContain('#380');
      }
      // The old launch asked whatever answered on the socket to quit, waited, then removed the file.
      expect(calls).toEqual({ stop: 0, spawn: 0, client: 0 });
      expect(existsSync(standIn.socket)).toBe(true);
      expect(readFileSync(standIn.socket, 'utf8')).toContain('stand-in');
      expect(before.length).toBeGreaterThan(0);
    });
  });

  test('connect() with no socket path and no TMAX_SOCKET refuses before any evaluation', async () => {
    await withDefaultSocket(standIn, async () => {
      plantStandIn();
      const { calls, client } = fakeClient();
      const r = await TmaxInstance.connect({}, { makeClient: () => client }).run();
      expect(Either.isLeft(r)).toBe(true);
      if (Either.isLeft(r)) expect(r.left.message).toContain('#380');
      // On the default socket every evaluation is a key press in the user's editor.
      expect(calls).toEqual([]);
    });
  });

  test('an explicit socket path elsewhere (a private folder) is not the default socket: launch() goes on as before', async () => {
    await withDefaultSocket(standIn, async () => {
      plantStandIn();
      // A private folder of this test: launch's cleanup unlinks the socket path it is given and
      // removes the `-ws` folder beside it, so the path must be this test's own.
      const folder = mkdtempSync(join(tmpdir(), 'tmax-380-explicit-'));
      try {
        let stopCalls = 0;
        const r = await TmaxInstance.launch(
          { socketPath: join(folder, 's') },
          {
            // The spawn fails at once: the test is about which socket was chosen.
            spawnDaemon: () => TaskEither.left<TmaxUseError, ChildProcessWithoutNullStreams>(TmaxUseError.subprocessFailed('stop here', 'none')),
            stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
            makeClient: () => fakeClient().client,
          },
        ).run();
        expect(Either.isLeft(r)).toBe(true);
        if (Either.isLeft(r)) expect(r.left.message).not.toContain('#380');
        expect(stopCalls).toBe(1);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
  });

  // The same file can be named in many ways: `/./`, `..`, a symbolic link to
  // its folder or into a folder above it, and `/tmp` itself, which is a link
  // to `/private/tmp` on macOS. A refusal that compares strings would let
  // every other spelling through.
  describe('another spelling of the default socket is refused too', () => {
    // Empty the reserved folder once, before the links are made.
    standIn.clear();
    const spellings = (): Array<[string, string]> => {
      const uid = standIn.uid;
      const real = realpathSync('/tmp');
      const out: Array<[string, string]> = [
        ['a dot in the path', `${standIn.dir}/./server`],
        ['a dot-dot in the path', `${standIn.dir}/../tmax-${uid}/server`],
        ['a link, then dot-dot (the link is resolved before the ..)', `${standIn.linkInto()}/../server`],
      ];
      if (real !== '/tmp') out.push(['the real name of /tmp', `${real}/tmax-${uid}/server`]);
      return out;
    };

    test('the link of the spellings is in place: <link>/../server is the stand-in file, although its written characters say another folder', () => {
      plantStandIn();
      const spelled = `${standIn.linkInto()}/../server`;
      // Written characters only: the `..` folds the link away.
      expect(resolve(spelled)).not.toBe(standIn.socket);
      // The kernel reads it the other way: the link first, so this IS the stand-in file.
      expect(statSync(spelled).ino).toBe(statSync(standIn.socket).ino);
    });

    test.each(spellings())('launch() refuses the default socket through %s (a file is there)', async (_name, socketPath) => {
      await withDefaultSocket(standIn, async () => {
        plantStandIn();
        const { calls, outcome } = await launchWithSpies({ socketPath });
        expect(refusalOf(outcome).message).toContain('#380');
        expect(calls.stop).toBe(0);
        expect(calls.spawn).toBe(0);
      });
    });

    // The usual case: no editor is running, so there is no default socket file.
    // Then the two files cannot be compared, and only the resolved names tell
    // that the path names the default socket.
    test.each(spellings())('launch() refuses the default socket through %s (no file is there, no editor runs), and makes no file', async (_name, socketPath) => {
      await withDefaultSocket(standIn, async () => {
        standIn.removeSocketFile();
        expect(existsSync(standIn.socket)).toBe(false);
        const { calls, outcome } = await launchWithSpies({ socketPath });
        expect(refusalOf(outcome).message).toContain('#380');
        expect(calls).toEqual({ stop: 0, spawn: 0, client: 0 });
        expect(existsSync(standIn.socket)).toBe(false);
        expect(existsSync(`${standIn.socket}.lock`)).toBe(false);
      });
    });

    test('launch() and connect() refuse the default socket through a symbolic link to its folder', async () => {
      await withDefaultSocket(standIn, async () => {
        const before = plantStandIn();
        const throughLink = `${standIn.linkToFolder()}/server`;
        let stopCalls = 0;
        const launched = await TmaxInstance.launch(
          { socketPath: throughLink },
          {
            spawnDaemon: () => TaskEither.right(fakeChild()),
            stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
            makeClient: () => fakeClient().client,
          },
        ).run();
        expect(refusalOf(launched).message).toContain('#380');
        expect(stopCalls).toBe(0);

        const { calls, client } = fakeClient();
        const connected = await TmaxInstance.connect({ socketPath: throughLink }, { makeClient: () => client }).run();
        expect(Either.isLeft(connected)).toBe(true);
        if (Either.isLeft(connected)) expect(connected.left.message).toContain('#380');
        expect(calls).toEqual([]);
        expect(existsSync(standIn.socket)).toBe(true);
        expect(before.length).toBeGreaterThan(0);
      });
    });
  });
});
