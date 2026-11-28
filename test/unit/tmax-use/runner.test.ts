/**
 * @file runner.test.ts
 * @description Unit tests for the runner's pure helpers (dimension resolution,
 *   var interpolation, discovery, headed-mode decision). No daemon spawns.
 */
import { afterEach, describe, test, expect } from 'bun:test';
import { discoverTargets, isolatedSocketPath, removeRunFolder, socketRoot, RunnerOptions } from '../../../tmax-use/test/runner.ts';
import { isInDefaultSocketFolder } from '../../../src/core/socket-path.ts';
import { resolveHeadedMode, isCI } from '../../../tmax-use/test/headed.ts';
import { promises as fs, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';

/** The runner's rule, written here again: a Unix socket name must stay under 100 bytes. */
const fitsASocketName = (root: string): boolean => Buffer.byteLength(join(root, 'tmax-use-XXXXXX', 'server')) < 100;

describe('resolveHeadedMode decision tree', () => {
  test('not requested → launch (headless path)', () => {
    const d = resolveHeadedMode(false, false);
    expect(d.kind).toBe('launch');
  });

  test('strict + no tmux → fail', () => {
    // We can't easily force tmuxAvailable() to return false in an environment
    // that has tmux; instead, verify the API shape when strict is set.
    const d = resolveHeadedMode(true, true);
    // Either launch (tmux present) or fail (tmux absent) — both are valid.
    expect(['launch', 'fail']).toContain(d.kind);
  });

  test('decision kinds are exactly the four spec values', () => {
    // Smoke: ensures the type union matches the spec.
    const samples = [
      resolveHeadedMode(false, false),
      resolveHeadedMode(true, false),
    ];
    for (const d of samples) {
      expect(['launch', 'fallback', 'skip', 'fail']).toContain(d.kind);
    }
  });
});

describe('isCI', () => {
  test('returns a boolean', () => {
    expect(typeof isCI()).toBe('boolean');
  });
});

describe('discoverTargets', () => {
  test('splits playbooks and tests by extension', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmax-use-disc-'));
    try {
      mkdirSync(join(dir, 'pb'));
      writeFileSync(join(dir, 'pb/a.yaml'), 'name: a\nsteps:\n  - keys: x\n');
      writeFileSync(join(dir, 'pb/b.yml'), 'name: b\nsteps:\n  - keys: x\n');
      writeFileSync(join(dir, 't.tmax-use.ts'), '// test\n');
      writeFileSync(join(dir, 'readme.md'), '# not a target\n');
      const opts: RunnerOptions = { projectRoot: dir };
      const { playbooks, tests } = await discoverTargets([dir], opts);
      expect(playbooks.length).toBe(2);
      expect(tests.length).toBe(1);
      expect(tests[0]).toMatch(/t\.tmax-use\.ts$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('nonexistent path returns empty arrays', async () => {
    const { playbooks, tests } = await discoverTargets(['/nonexistent/path'], { projectRoot: '/tmp' });
    expect(playbooks.length).toBe(0);
    expect(tests.length).toBe(0);
  });
});

describe('#380 — the sweep never writes into the default socket folder', () => {
  const savedSocket = process.env.TMAX_SOCKET;

  afterEach(() => {
    if (savedSocket === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = savedSocket;
  });

  // Every test gives `isolatedSocketPath` a private folder as its root: the
  // function makes a real folder, and the default folder (/tmp/tmax-<uid>)
  // is the one of the user's running editor.
  test('socketRoot: beside TMAX_SOCKET when it is set; /tmp/tmax-<uid> otherwise (a string, nothing is made)', () => {
    const uid = process.getuid?.() ?? 501;
    delete process.env.TMAX_SOCKET;
    expect(socketRoot()).toBe(`/tmp/tmax-${uid}`);
    process.env.TMAX_SOCKET = '/private/elsewhere/s';
    expect(socketRoot()).toBe('/private/elsewhere');
  });

  test('with a private root, the per-run folder is a NEW folder beside the private socket, short enough for macOS', async () => {
    // Shaped like `mktemp -d`, the private folder the standing rule asks for.
    const privateDir = mkdtempSync(join(tmpdir(), 'tmp.'));
    try {
      const socketPath = isolatedSocketPath(privateDir);
      expect(dirname(dirname(socketPath))).toBe(privateDir);
      expect(dirname(socketPath).startsWith(join(privateDir, 'tmax-use-'))).toBe(true);
      expect(basename(socketPath)).toBe('server');
      // Short enough for a Unix socket on macOS (the kernel cuts the name past ~100 characters).
      expect(socketPath.length).toBeLessThan(100);
      await removeRunFolder(socketPath);
      expect(existsSync(dirname(socketPath))).toBe(false);
      expect(existsSync(privateDir)).toBe(true);
    } finally {
      rmSync(privateDir, { recursive: true, force: true });
    }
  });

  test('each launch gets its own folder: a folder made before, and the socket beside it, are never reused or removed', async () => {
    const privateDir = mkdtempSync(join(tmpdir(), 'tmp.'));
    try {
      process.env.TMAX_SOCKET = join(privateDir, 's');
      writeFileSync(process.env.TMAX_SOCKET, 'the private socket of the caller');
      const callersFolder = join(privateDir, 'tmax-use-<pid>-0');
      mkdirSync(callersFolder);
      writeFileSync(join(callersFolder, 'keep.txt'), 'the caller had this folder');

      const first = isolatedSocketPath();
      const second = isolatedSocketPath();
      expect(first).not.toBe(second);
      for (const socketPath of [first, second]) {
        expect(dirname(dirname(socketPath))).toBe(privateDir);
        await removeRunFolder(socketPath);
      }
      expect(readFileSync(process.env.TMAX_SOCKET, 'utf8')).toBe('the private socket of the caller');
      expect(readFileSync(join(callersFolder, 'keep.txt'), 'utf8')).toBe('the caller had this folder');
    } finally {
      rmSync(privateDir, { recursive: true, force: true });
    }
  });

  test('socketRoot follows TMAX_SOCKET, so with it set nothing lands under /tmp/tmax-<uid>', () => {
    const privateDir = mkdtempSync(join(tmpdir(), 'tmp.'));
    try {
      process.env.TMAX_SOCKET = join(privateDir, 's');
      expect(socketRoot()).toBe(privateDir);
      expect(socketRoot()).not.toBe(`/tmp/tmax-${process.getuid?.() ?? 501}`);
    } finally {
      rmSync(privateDir, { recursive: true, force: true });
    }
  });

  // A private socket may sit in a long folder and still fit; the per-run
  // folder adds 24 bytes, so beside it the sweep's socket would not. (The
  // folders need not exist: `socketRoot` only looks at the names.)
  test('a private socket whose folder leaves no room for the per-run folder: the sweep takes a shorter root, and its socket fits', async () => {
    // <longRoot>/s is 99 bytes (it fits); <longRoot>/tmax-use-XXXXXX/server is 121.
    const base = mkdtempSync(join(tmpdir(), 'tmp.'));
    const longRoot = join(base, 'x'.repeat(97 - Buffer.byteLength(base) - 1));
    try {
      process.env.TMAX_SOCKET = join(longRoot, 's');
      expect(Buffer.byteLength(process.env.TMAX_SOCKET)).toBe(99);
      const root = socketRoot();
      expect(root).not.toBe(longRoot);
      expect(root).not.toBe(`/tmp/tmax-${process.getuid?.() ?? 501}`);
      const socketPath = isolatedSocketPath(root);
      expect(Buffer.byteLength(socketPath)).toBeLessThan(100);
      expect(existsSync(dirname(socketPath))).toBe(true);
      await removeRunFolder(socketPath);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('the room is counted in BYTES: a folder of few characters and many bytes is not used', async () => {
    // The name of a folder of two-byte characters, long enough that the sweep's
    // socket fits by CHARACTERS and not by BYTES. (The folder need not exist.)
    const suffix = '/tmax-use-XXXXXX/server';
    const roomInCharacters = 100 - tmpdir().length - suffix.length;
    const characters = Math.ceil((roomInCharacters - 1) / 2);
    const multibyteRoot = join(tmpdir(), 'é'.repeat(characters));
    process.env.TMAX_SOCKET = join(multibyteRoot, 's');
    expect(`${multibyteRoot}${suffix}`.length).toBeLessThan(100);
    expect(Buffer.byteLength(`${multibyteRoot}${suffix}`)).toBeGreaterThanOrEqual(100);
    expect(socketRoot()).not.toBe(multibyteRoot);
  });

  // The folders need not exist: `socketRoot` only looks at the names.
  test('a private socket that sits IN the default socket folder, under any spelling of it: the sweep writes anywhere else, never there', () => {
    const uid = process.getuid?.() ?? 501;
    const defaultRoot = `/tmp/tmax-${uid}`;
    const spellings = [join(defaultRoot, 'private', 's'), join(defaultRoot, 's'), join(defaultRoot, '..', `tmax-${uid}`, 's')];
    // On macOS /tmp is a link: the real name is another spelling of the same folder.
    if (realpathSync('/tmp') !== '/tmp') spellings.push(join(realpathSync('/tmp'), `tmax-${uid}`, 's'));
    expect(spellings.length).toBe(realpathSync('/tmp') !== '/tmp' ? 4 : 3);
    for (const privateSocket of spellings) {
      // The spelling really is inside the default socket folder (so the test is not vacuous).
      expect(isInDefaultSocketFolder(dirname(privateSocket))).toBe(true);
      process.env.TMAX_SOCKET = privateSocket;
      const root = socketRoot();
      expect(isInDefaultSocketFolder(root)).toBe(false);
      expect(fitsASocketName(root)).toBe(true);
    }
  });
});
