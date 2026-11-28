#!/usr/bin/env bun
/**
 * @file cli.ts
 * @description `tmax-use` CLI entry point. Discovers playbooks + test files,
 *   executes them under fresh daemons, prints the terminal summary, and
 *   writes HTML + JUnit reports to the output directory.
 *
 * Usage:
 *   tmax-use [patterns...] [options]
 *
 * Options:
 *   --headed                Force headed (tmux) mode for steps that opt in.
 *   --headless              Force headless mode (default; CI-friendly).
 *   --update-baselines      Overwrite baselines instead of comparing.
 *   --output <dir>          Where to write reports + artifacts (default: ./tmax-use-out).
 *   --baselines <dir>       Where to read/write baselines (default: ./tmax-use/baselines).
 *   --socket <path>         Reuse a specific daemon socket.
 *   --session <name>        Create headed window in existing tmux session.
 *   --reporter <term|html|junit|all>  Reporter to enable (default: all).
 *   --no-term               Suppress terminal output.
 *   --help, -h              Show help.
 *
 * Exit codes:
 *   0 — all tests passed (or no targets discovered).
 *   1 — one or more tests failed.
 *   2 — CLI usage error.
 */

import { resolve, isAbsolute } from 'path';
import { runAll, RunnerOptions, SuiteResult } from './runner.ts';
import { canonicalSocketPath } from '../../src/core/socket-path.ts';
import { describeSocketFileChange, readSocketFileState } from '../../test/fixtures/default-socket-guard.ts';
import { printTermReporter } from './reporter-term.ts';
import { writeHtmlReport } from './reporter-html.ts';
import { writeJUnitReport } from './reporter-junit.ts';
import { TaskEither, Either } from '../../src/utils/task-either.ts';

interface CliArgs {
  patterns: string[];
  headed: boolean | 'strict';
  headless: boolean;
  updateBaselines: boolean;
  outputDir: string;
  baselinesDir: string;
  socketPath?: string;
  session?: string;
  width?: number;
  height?: number;
  reporters: Set<'term' | 'html' | 'junit'>;
  showTerm: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs | { error: string } {
  const patterns: string[] = [];
  const reporters = new Set<'term' | 'html' | 'junit'>(['term', 'html', 'junit']);
  let headed: boolean | 'strict' = false;
  let headless = false;
  let updateBaselines = false;
  let outputDir = './tmax-use-out';
  let baselinesDir = './tmax-use/baselines';
  let socketPath: string | undefined;
  let session: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let showTerm = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case '-h':
      case '--help':
        return { error: '__help__' };
      case 'test':
        // Subcommand: `tmax-use test [patterns...]`. Recognized but no-op here;
        // remaining args are patterns/options. Allows both `tmax-use test` and
        // `tmax-use <patterns>` styles.
        break;
      case '--headed':
        headed = true;
        break;
      case '--headed=strict':
        headed = 'strict';
        break;
      case '--headless':
        headless = true;
        break;
      case '--update-baselines':
      case '--update':
        updateBaselines = true;
        break;
      case '--output':
      case '-o':
        outputDir = argv[++i] ?? '';
        if (!outputDir) return { error: '--output requires a value' };
        break;
      case '--baselines':
        baselinesDir = argv[++i] ?? '';
        if (!baselinesDir) return { error: '--baselines requires a value' };
        break;
      case '--socket':
        socketPath = argv[++i] ?? '';
        if (!socketPath) return { error: '--socket requires a value' };
        break;
      case '--session':
        session = argv[++i] ?? '';
        if (!session) return { error: '--session requires a value' };
        break;
      case '--width': {
        const v = argv[++i];
        if (v === undefined) return { error: '--width requires a value' };
        const n = Number.parseInt(v, 10);
        if (!Number.isInteger(n) || n <= 0) return { error: `--width must be a positive integer (got ${v})` };
        width = n;
        break;
      }
      case '--height': {
        const v = argv[++i];
        if (v === undefined) return { error: '--height requires a value' };
        const n = Number.parseInt(v, 10);
        if (!Number.isInteger(n) || n <= 0) return { error: `--height must be a positive integer (got ${v})` };
        height = n;
        break;
      }
      case '--no-term':
        showTerm = false;
        break;
      case '--reporter':
      case '--report': {
        const v = argv[++i];
        if (!v) return { error: `${arg} requires a value` };
        if (v === 'all') {
          reporters.add('term'); reporters.add('html'); reporters.add('junit');
        } else if (v === 'term' || v === 'html' || v === 'junit') {
          reporters.clear();
          reporters.add(v);
        } else {
          return { error: `--reporter value must be one of: term, html, junit, all (got ${v})` };
        }
        break;
      }
      default:
        if (arg.startsWith('--')) return { error: `unknown option: ${arg}` };
        patterns.push(arg);
    }
  }

  if (patterns.length === 0) {
    patterns.push('./tmax-use/playbooks', './tmax-use/tests');
  }

  return {
    patterns, headed, headless, updateBaselines,
    outputDir, baselinesDir, socketPath, session, width, height, reporters, showTerm,
  };
}

function showHelp(): void {
  process.stdout.write(`Usage: tmax-use [patterns...] [options]

Discovers tmax-use playbooks (*.yaml/*.yml) and test files (*.tmax-use.ts) and
runs them under fresh tmax daemons.

Options:
  --headed                Force headed (tmux) mode for opted-in steps.
  --headed=strict         Force headed mode; fail if tmux is unavailable.
  --headless              Force headless mode (default; CI-friendly).
  --update-baselines      Overwrite baselines instead of comparing.
  --output <dir>          Where to write reports + artifacts (default: ./tmax-use-out).
  --baselines <dir>       Where to read/write baselines (default: ./tmax-use/baselines).
  --socket <path>         Reuse a specific daemon socket.
  --session <name>        Create headed window in existing tmux session.
  --width <n>             Default capture width (headless; default 80).
  --height <n>            Default capture height (headless; default 24).
  --reporter <term|html|junit|all>  Reporter to enable (default: all).
  --no-term               Suppress terminal output.
  -h, --help              Show this help.

Default patterns: ./tmax-use/playbooks ./tmax-use/tests
`);
}

/** Write all enabled reports. */
function writeReports(suite: SuiteResult, args: CliArgs): Promise<void[]> {
  const tasks: Promise<void>[] = [];
  if (args.reporters.has('html')) {
    tasks.push(writeHtmlReport(suite, args.outputDir, 'tmax-use report').run().then(() => undefined).catch(() => undefined));
  }
  if (args.reporters.has('junit')) {
    tasks.push(writeJUnitReport(suite, args.outputDir).run().then(() => undefined).catch(() => undefined));
  }
  return Promise.all(tasks);
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if ('error' in parsed) {
    if (parsed.error === '__help__') {
      showHelp();
      return 0;
    }
    process.stderr.write(`tmax-use: ${parsed.error}\n`);
    process.stderr.write(`Run 'tmax-use --help' for usage.\n`);
    return 2;
  }

  const opts: RunnerOptions = {
    headed: parsed.headed === true,
    headedStrict: parsed.headed === 'strict',
    headless: parsed.headless,
    updateBaselines: parsed.updateBaselines,
    outputDir: isAbsolute(parsed.outputDir) ? parsed.outputDir : resolve(process.cwd(), parsed.outputDir),
    baselinesDir: isAbsolute(parsed.baselinesDir) ? parsed.baselinesDir : resolve(process.cwd(), parsed.baselinesDir),
    socketPath: parsed.socketPath,
    session: parsed.session,
    width: parsed.width,
    height: parsed.height,
    abortSignal: abortController.signal, // BUG-28: cooperative abort on interrupt
  };

  // #380: the default socket (`/tmp/tmax-<uid>/server`) belongs to the
  // editor the user is running. Its identity is read here, before the sweep,
  // and again after it; a sweep that removed or replaced the file fails,
  // whatever its tests said. Read-only: nothing here opens the socket.
  const defaultSocketBefore = readSocketFileState(canonicalSocketPath());

  const suite = await runAll(parsed.patterns, opts);

  if (parsed.showTerm && parsed.reporters.has('term')) {
    printTermReporter(suite);
  }

  await writeReports(suite, parsed);

  const defaultSocketChange = describeSocketFileChange(
    canonicalSocketPath(),
    defaultSocketBefore,
    readSocketFileState(canonicalSocketPath()),
  );
  if (defaultSocketChange) {
    process.stderr.write(
      `tmax-use: FAILED — ${defaultSocketChange} while the sweep ran: a playbook, a test or a daemon of the sweep touched the socket of the user's running editor (#380).\n`,
    );
  }

  return suite.failed === 0 && !defaultSocketChange ? 0 : 1;
}

// BUG-28: cooperative-abort on interrupt so the in-flight playbook's cleanup
// drains instead of being skipped by a default-terminate (mirrors ADR-0119).
// First signal aborts after the current playbook; a second force-exits.
const abortController = new AbortController();
let abortSignalCount = 0;
const onAbortSignal = (sig: "SIGINT" | "SIGTERM" | "SIGHUP"): void => {
  abortSignalCount++;
  if (abortSignalCount === 1) {
    process.stderr.write(`\ntmax-use: received ${sig}; aborting after the current playbook (press again to force exit)\n`);
    abortController.abort();
  } else {
    process.stderr.write(`\ntmax-use: forcing immediate exit\n`);
    process.exit(130);
  }
};
process.once("SIGINT", () => onAbortSignal("SIGINT"));
process.once("SIGTERM", () => onAbortSignal("SIGTERM"));
process.once("SIGHUP", () => onAbortSignal("SIGHUP"));

main().then((code) => process.exit(code)).catch((err) => {
  process.stderr.write(`tmax-use: uncaught error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
