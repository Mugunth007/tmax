/**
 * @file command-line-args-433.test.ts
 * @description SPEC-433: (command-line-args) gives the arguments of the program as a list of
 * strings. The rows of S-1 to S-7 and the first row of S-9 run the real entry point
 * (src/tlisp/cli.ts) in a child process, with a private TMPDIR, a private HOME and a private
 * socket. The rows of S-8 and the second row of S-9 read an interpreter and the manual in process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Either } from "../../src/utils/task-either.ts";
import { createList, createString } from "../../src/tlisp/values.ts";
import { TLispInterpreterImpl } from "../../src/tlisp/interpreter.ts";
import { createStandaloneInterpreter } from "../../src/tlisp/profiles/standalone.ts";

const ROOT = join(import.meta.dir, "../..");
const CLI = join(ROOT, "src/tlisp/cli.ts");

let privateTmp: string;
let privateHome: string;

beforeAll(() => {
  privateTmp = mkdtempSync(join(tmpdir(), "claude-433-tmp-"));
  privateHome = mkdtempSync(join(tmpdir(), "claude-433-home-"));
});

afterAll(() => {
  rmSync(privateTmp, { recursive: true, force: true });
  rmSync(privateHome, { recursive: true, force: true });
});

interface Run {
  code: number | null;
  out: string;
  err: string;
}

/** The entry point, as bin/tlisp runs it (`exec bun src/tlisp/cli.ts <args>`). Its working folder is the private TMPDIR. */
function cli(args: string[], stdin?: string): Run {
  const result = Bun.spawnSync({
    cmd: [process.execPath, CLI, ...args],
    cwd: privateTmp,
    env: {
      ...process.env,
      HOME: privateHome,
      TMPDIR: privateTmp,
      TMAX_SOCKET: join(privateTmp, "s"),
      TLISP_PATH: privateTmp,
    },
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20000,
  });
  const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
  return { code: result.exitCode, out: text(result.stdout), err: text(result.stderr) };
}

/** Write a script into the private TMPDIR and give its path. */
function script(name: string, body: string): string {
  const path = join(privateTmp, name);
  writeFileSync(path, `${body}\n`);
  return path;
}

const words = (run: Run): string => run.out.trim();

describe("SPEC-433: a script reads its own arguments with command-line-args", () => {
  test("S-1: a script prints its arguments joined by a space (RFC-018, acceptance 1)", () => {
    const path = script("s.tlisp", '(princ (string-join " " (command-line-args)))');
    const run = cli([path, "a", "b", "c"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe("a b c");
  });

  test("S-1: a word that begins with a dash is an argument and no flag is parsed", () => {
    const path = script("join.tlisp", "(print (command-line-args))");
    const run = cli([path, "--feature", "add foo"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe('("--feature" "add foo")');
  });

  test("S-2: each argument is a string, and the order is that of the command line", () => {
    const path = script("order.tlisp", `
(print (length (command-line-args)))
(print (command-line-args))
(print (stringp (nth 0 (command-line-args))))
`);
    const run = cli([path, "b", "42", "a"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe('3\n("b" "42" "a")\nt');
  });

  test("S-3: a script with no word after it gets the empty list", () => {
    const path = script("none.tlisp", `
(print (null (command-line-args)))
(print (length (command-line-args)))
`);
    const run = cli([path]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe("t\n0");
  });

  test("S-3: an empty word is one argument, and a word with a space is one argument", () => {
    const path = script("as-written.tlisp", "(print (command-line-args))");
    const run = cli([path, "", "two words", "x"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe('("" "two words" "x")');
  });

  test("S-3: a word that names an option of tlisp is an argument after the script", () => {
    const path = script("dashes.tlisp", "(print (command-line-args))");
    const run = cli([path, "-e", "--help", "(+ 1 2)"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe('("-e" "--help" "(+ 1 2)")');
  });

  test("S-4: with -e the words after the expression are its arguments (RFC-018, acceptance 2)", () => {
    const run = cli(["-e", "(length (command-line-args))", "x", "y"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe("2");
  });

  test("S-4: with -e (print (command-line-args)) writes (\"a\" \"b\" \"c\") for a b c, as #433 states", () => {
    const run = cli(["-e", "(print (command-line-args))", "a", "b", "c"]);
    expect(run.code).toBe(0);
    // The first line is what print writes; the second is nil, the value of the expression, which -e prints.
    expect(run.out).toBe('("a" "b" "c")\nnil\n');
  });

  test("S-4: --eval is the same option: the words after its expression are the arguments", () => {
    const run2 = cli(["--eval", "(length (command-line-args))", "x", "y"]);
    expect(run2.code).toBe(0);
    expect(words(run2)).toBe("2");
  });

  test("S-4: with -e and no word after the expression the list is empty", () => {
    const run = cli(["-e", "(length (command-line-args))"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe("0");
  });

  test("S-5: the REPL gives the empty list", () => {
    // One form: on a pipe the REPL reads the first line only (SPEC-433, section 6).
    const run = cli([], "(progn (print (command-line-args)) (exit))\n");
    expect(run.code).toBe(0);
    expect(run.out).toContain("()\n");
  });

  test("S-6: a function of the script and a function of a module it loads read the same words", () => {
    mkdirSync(join(privateTmp, "local"), { recursive: true });
    writeFileSync(join(privateTmp, "local", "tools.tlisp"), `
(defmodule local/tools
  (export first-word count-words)

  (defun first-word ()
    (nth 0 (command-line-args)))

  (defun count-words ()
    (length (command-line-args))))
`);
    const path = script("module.tlisp", `
(require-module local/tools :as tools)
(defun second-word ()
  (nth 1 (command-line-args)))
(print (list (second-word) (tools/first-word) (tools/count-words)))
`);
    const run = cli([path, "a", "b"]);
    expect(run.code).toBe(0);
    expect(words(run)).toBe('("b" "a" 2)');
  });

  test("S-7: one argument is an error that names the function and says 0 arguments", () => {
    const run = cli(["-e", "(command-line-args 1)"]);
    expect(run.code).toBe(1);
    expect(run.err).toContain("command-line-args requires 0 arguments");
  });

  test("S-7: doc prints a docstring of the function, not (no docstring)", () => {
    const run = cli(["-e", "(doc 'command-line-args)"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain("command-line-args");
    expect(run.out).toContain("arguments of the program");
    expect(run.out).not.toContain("(no docstring)");
  });

  test("S-7: apropos gives the name once", () => {
    const run = cli(["-e", '(length (filter (lambda (s) (string= s "command-line-args")) (apropos "command-line-args")))']);
    expect(run.code).toBe(0);
    expect(words(run)).toBe("1");
  });

  test("S-8: an interpreter made with no argv gives the empty list", () => {
    const result = createStandaloneInterpreter().execute("(command-line-args)");
    expect(result).toEqual({ _tag: "Right", right: { type: "list", value: [] } });
  });

  test("S-8: argv gives the words as strings, and the same words on a second call", () => {
    const interpreter = createStandaloneInterpreter({ argv: ["--feature", "add foo"] });
    const expected = { _tag: "Right", right: createList([createString("--feature"), createString("add foo")]) } as const;
    expect(interpreter.execute("(command-line-args)")).toEqual(expected);
    expect(interpreter.execute("(command-line-args)")).toEqual(expected);
  });

  // The one row of this file that passes on the code of main: it states what must stay. The name is made in
  // registerSysPrimitives, which the editor does not call (SPEC-433, 3.4), so the editor does not get it.
  test("S-8: a TLispInterpreterImpl made alone has no such name", () => {
    const result = new TLispInterpreterImpl().execute("(command-line-args)");
    expect(result._tag).toBe("Left");
    if (Either.isLeft(result)) expect(result.left.message).toContain("Undefined symbol: command-line-args");
  });

  test("S-9: --help and -h exit with 0 and name the function and the example", () => {
    for (const flag of ["--help", "-h"]) {
      const run = cli([flag]);
      expect(run.code).toBe(0);
      expect(run.out).toContain("Usage: tlisp [options] [script.tlisp [ARG...]]");
      expect(run.out).toContain("(command-line-args)");
      expect(run.out).toContain('tlisp script.tlisp --feature "add foo"');
    }
  });

  test("S-9: the manual names the function in its chapter of the standalone runtime and in its reference of the functions; its info file names it in that node and in that entry", () => {
    const texinfo = readFileSync(join(ROOT, "docs/tmax/tlisp.texinfo"), "utf8");
    const start = texinfo.indexOf("@node Standalone Runtime");
    const end = texinfo.indexOf("\n@node ", start + 1);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const chapter = texinfo.slice(start, end);
    expect(chapter).toContain("command-line-args");
    expect(texinfo).toContain("@deffn Function command-line-args");

    const info = readFileSync(join(ROOT, "docs/tmax/tlisp.info"), "utf8");
    const infoStart = info.indexOf("Node: Standalone Runtime,");
    const infoEnd = info.indexOf("Node: Module System,", infoStart);
    expect(infoStart).toBeGreaterThan(0);
    expect(infoEnd).toBeGreaterThan(infoStart);
    expect(info.slice(infoStart, infoEnd)).toContain("command-line-args");
    expect(info).toContain("-- Function: command-line-args");
  });
});
