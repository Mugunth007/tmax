import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalSocketPath,
  defaultSocketPath,
  isInDefaultSocketFolder,
  resolveUid,
} from "../../src/core/socket-path.ts";
import { DefaultSocketStandIn } from "../helpers/default-socket-standin.ts";

describe("socket-path (BUG-30)", () => {
  const origSocket = process.env.TMAX_SOCKET;
  const origSudo = process.env.SUDO_UID;

  afterEach(() => {
    if (origSocket === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = origSocket;
    if (origSudo === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = origSudo;
  });

  test("TMAX_SOCKET overrides everything", () => {
    process.env.TMAX_SOCKET = "/custom/sock";
    process.env.SUDO_UID = "999";
    expect(defaultSocketPath()).toBe("/custom/sock");
  });

  test("SUDO_UID is honored when set", () => {
    delete process.env.TMAX_SOCKET;
    process.env.SUDO_UID = "1000";
    expect(resolveUid()).toBe("1000");
    expect(defaultSocketPath()).toBe("/tmp/tmax-1000/server");
  });

  // #380: the canonical path is the socket of the user's running editor,
  // whatever TMAX_SOCKET says — the test guards read it, and only it.
  test("canonicalSocketPath ignores TMAX_SOCKET and follows SUDO_UID", () => {
    process.env.TMAX_SOCKET = "/custom/sock";
    process.env.SUDO_UID = "1000";
    expect(canonicalSocketPath()).toBe("/tmp/tmax-1000/server");
    delete process.env.TMAX_SOCKET;
    expect(defaultSocketPath()).toBe(canonicalSocketPath());
  });

  // #380: the folder of the default socket is the one place a test tool must
  // never write. Another spelling of it (a link, the real name of /tmp)
  // must be seen too. The folder here is a reserved stand-in's.
  test("isInDefaultSocketFolder sees the folder and what is inside it, also through a link", () => {
    const standIn = DefaultSocketStandIn.reserve();
    const own = mkdtempSync(join(tmpdir(), "tmax-380-folder-"));
    try {
      process.env.TMAX_SOCKET = "/custom/sock";
      process.env.SUDO_UID = standIn.uid;
      mkdirSync(`${standIn.dir}/sub`);
      const alias = join(own, "alias");
      symlinkSync(standIn.dir, alias);
      expect(isInDefaultSocketFolder(standIn.dir)).toBe(true);
      expect(isInDefaultSocketFolder(`${standIn.dir}/sub`)).toBe(true);
      expect(isInDefaultSocketFolder(`${standIn.dir}/sub/deeper`)).toBe(true);
      expect(isInDefaultSocketFolder(alias)).toBe(true);
      expect(isInDefaultSocketFolder(join(alias, "sub"))).toBe(true);
      expect(isInDefaultSocketFolder(own)).toBe(false);
      // A name that only starts like it is another folder.
      expect(isInDefaultSocketFolder(`${standIn.dir}x`)).toBe(false);
      expect(isInDefaultSocketFolder(`${standIn.dir}x/sub`)).toBe(false);
    } finally {
      rmSync(own, { recursive: true, force: true });
      standIn.release();
    }
  });

  test("falls back to userInfo().uid when SUDO_UID unset", () => {
    delete process.env.TMAX_SOCKET;
    delete process.env.SUDO_UID;
    const uid = resolveUid();
    expect(uid).toMatch(/^\d+$/);
    expect(defaultSocketPath()).toBe(`/tmp/tmax-${uid}/server`);
  });
});
