/**
 * @file instance.test.ts
 * @description Unit tests for TmaxInstance.launch/connect/close. Uses mocked
 *   InstanceDeps so no real daemon is spawned.
 */
import { afterEach, describe, test, expect } from 'bun:test';
import { existsSync, mkdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { readSocketFileState } from '../../fixtures/default-socket-guard.ts';
import { TmaxInstance, InstanceOptions } from '../../../tmax-use/src/instance.ts';
import { Frame } from '../../../tmax-use/src/frame.ts';
import { TmaxUseError } from '../../../tmax-use/src/errors.ts';
import { TaskEither, Either } from '../../../src/utils/task-either.ts';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { resolve } from 'node:path';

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
// use a STAND-IN: the default path of a uid that has no account (SUDO_UID is
// the one hook resolveUid offers), never the user's path.
describe('#380 — TmaxInstance never works on the default socket unless TMAX_SOCKET says so', () => {
  const STANDIN_UID = '4294967294';
  const STANDIN_DIR = `/tmp/tmax-${STANDIN_UID}`;
  const STANDIN = `${STANDIN_DIR}/server`;
  const saved = { socket: process.env.TMAX_SOCKET, sudo: process.env.SUDO_UID };

  /** Put a stand-in file at the default path of STANDIN_UID and return its identity. */
  const plantStandIn = (): string => {
    mkdirSync(STANDIN_DIR, { recursive: true });
    writeFileSync(STANDIN, 'stand-in for the socket of the user\'s editor\n');
    return (readSocketFileState(STANDIN) as { identity: string }).identity;
  };

  afterEach(() => {
    if (saved.socket === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = saved.socket;
    if (saved.sudo === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = saved.sudo;
    rmSync(STANDIN_DIR, { recursive: true, force: true });
  });

  test('launch() with no socket path and no TMAX_SOCKET refuses: nothing is asked to quit, nothing removed', async () => {
    delete process.env.TMAX_SOCKET;
    process.env.SUDO_UID = STANDIN_UID;
    const before = plantStandIn();
    let stopCalls = 0;
    let spawnCalls = 0;
    let clientCalls = 0;
    const r = await TmaxInstance.launch(
      {},
      {
        spawnDaemon: () => { spawnCalls++; return TaskEither.right(fakeChild()); },
        stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
        makeClient: () => { clientCalls++; return fakeClient().client; },
      },
    ).run();
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) {
      expect(r.left._tag).toBe('DaemonNotResponsive');
      if (r.left._tag === 'DaemonNotResponsive') expect(r.left.socketPath).toBe(STANDIN);
      expect(r.left.message).toContain('#380');
    }
    // The old launch asked whatever answered on the socket to quit, waited,
    // then removed the file and the lock beside it.
    expect(stopCalls).toBe(0);
    expect(spawnCalls).toBe(0);
    expect(clientCalls).toBe(0);
    expect(readSocketFileState(STANDIN)).toEqual({ kind: 'present', identity: before });
  });

  // The same file can be named in many ways: `/./`, `..`, a symbolic link to
  // its folder, and `/tmp` itself, which is a link to `/private/tmp` on macOS.
  // A refusal that compares strings would let every other spelling through.
  describe('another spelling of the default socket is refused too', () => {
    let link: string | undefined;

    afterEach(() => {
      if (link) rmSync(link, { force: true });
      link = undefined;
    });

    const spellings = (): Array<[string, string]> => {
      const uid = STANDIN_UID;
      const real = realpathSync('/tmp');
      const out: Array<[string, string]> = [
        ['a dot in the path', `${STANDIN_DIR}/./server`],
        ['a dot-dot in the path', `${STANDIN_DIR}/../tmax-${uid}/server`],
        ['a link, then dot-dot (the link is resolved before the ..)', `${STANDIN_DIR}-link/../server`],
      ];
      if (real !== '/tmp') out.push(['the real name of /tmp', `${real}/tmax-${uid}/server`]);
      return out;
    };

    /** Make the links the spellings use: `-link` goes to a folder INSIDE the stand-in folder, so that `-link/..` lands on the stand-in folder only when the link is resolved BEFORE the `..`. */
    const plantLinks = (): void => {
      mkdirSync(`${STANDIN_DIR}/inner`, { recursive: true });
      link = `${STANDIN_DIR}-link`;
      symlinkSync(`${STANDIN_DIR}/inner`, link);
    };

    test('the link of the spellings is in place: -link/../server is the stand-in file, although its written characters say /tmp/server', () => {
      plantStandIn();
      plantLinks();
      const spelled = `${STANDIN_DIR}-link/../server`;
      // Written characters only: the `..` folds the link away, and the path is not the default socket.
      expect(resolve(spelled)).not.toBe(STANDIN);
      // The kernel reads it the other way: the link first, so this IS the stand-in file.
      expect(statSync(spelled).ino).toBe(statSync(STANDIN).ino);
    });

    test.each(spellings())('launch() refuses the default socket through %s', async (_name, socketPath) => {
      delete process.env.TMAX_SOCKET;
      process.env.SUDO_UID = STANDIN_UID;
      plantStandIn();
      plantLinks();
      let stopCalls = 0;
      const r = await TmaxInstance.launch(
        { socketPath },
        {
          spawnDaemon: () => TaskEither.right(fakeChild()),
          stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
          makeClient: () => fakeClient().client,
        },
      ).run();
      expect(Either.isLeft(r)).toBe(true);
      if (Either.isLeft(r)) expect(r.left.message).toContain('#380');
      expect(stopCalls).toBe(0);
    });

    // The usual case: no editor is running, so there is no default socket file.
    // Then the two files cannot be compared, and only the resolved names tell
    // that the path names the default socket.
    test('without a default socket file: the link, then dot-dot, is refused too, and no file is made', async () => {
      delete process.env.TMAX_SOCKET;
      process.env.SUDO_UID = STANDIN_UID;
      rmSync(STANDIN_DIR, { recursive: true, force: true });
      mkdirSync(STANDIN_DIR, { recursive: true });
      plantLinks();
      expect(existsSync(STANDIN)).toBe(false);
      let stopCalls = 0;
      const r = await TmaxInstance.launch(
        { socketPath: `${STANDIN_DIR}-link/../server` },
        {
          spawnDaemon: () => TaskEither.right(fakeChild()),
          stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
          makeClient: () => fakeClient().client,
        },
      ).run();
      expect(Either.isLeft(r)).toBe(true);
      if (Either.isLeft(r)) expect(r.left.message).toContain('#380');
      expect(stopCalls).toBe(0);
      expect(existsSync(STANDIN)).toBe(false);
    });

    test('launch() and connect() refuse the default socket through a symbolic link to its folder', async () => {
      delete process.env.TMAX_SOCKET;
      process.env.SUDO_UID = STANDIN_UID;
      const before = plantStandIn();
      link = `${STANDIN_DIR}-link`;
      symlinkSync(STANDIN_DIR, link);
      let stopCalls = 0;
      const launched = await TmaxInstance.launch(
        { socketPath: `${link}/server` },
        {
          spawnDaemon: () => TaskEither.right(fakeChild()),
          stopDaemon: () => { stopCalls++; return TaskEither.right(undefined); },
          makeClient: () => fakeClient().client,
        },
      ).run();
      expect(Either.isLeft(launched)).toBe(true);
      if (Either.isLeft(launched)) expect(launched.left.message).toContain('#380');
      expect(stopCalls).toBe(0);

      const { calls, client } = fakeClient();
      const connected = await TmaxInstance.connect({ socketPath: `${link}/server` }, { makeClient: () => client }).run();
      expect(Either.isLeft(connected)).toBe(true);
      if (Either.isLeft(connected)) expect(connected.left.message).toContain('#380');
      expect(calls).toEqual([]);
      expect(readSocketFileState(STANDIN)).toEqual({ kind: 'present', identity: before });
    });
  });

  test('connect() with no socket path and no TMAX_SOCKET refuses before any evaluation', async () => {
    delete process.env.TMAX_SOCKET;
    process.env.SUDO_UID = STANDIN_UID;
    plantStandIn();
    const { calls, client } = fakeClient();
    const r = await TmaxInstance.connect({}, { makeClient: () => client }).run();
    expect(Either.isLeft(r)).toBe(true);
    if (Either.isLeft(r)) expect(r.left.message).toContain('#380');
    // On the default socket every evaluation is a key press in the user's editor.
    expect(calls).toEqual([]);
  });

  test('an explicit socket path elsewhere is not the default socket: launch() goes on as before', async () => {
    delete process.env.TMAX_SOCKET;
    process.env.SUDO_UID = STANDIN_UID;
    let stopCalls = 0;
    const r = await TmaxInstance.launch(
      { socketPath: '/tmp/test-launch-not-default.socket' },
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
  });
});
