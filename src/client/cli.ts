#!/usr/bin/env bun
/**
 * @file cli.ts
 * @description tmaxclient CLI — argument handling and command dispatch.
 *   Verbatim move from bin/tmaxclient (#250); the TmaxClient library lives in
 *   ./rpc-client.ts. The launcher (src/cli/launcher.ts) routes client verbs
 *   here in-process so the compiled binary needs no bin/ scripts.
 */

import { spawn } from 'child_process';
import { readFileSync } from 'fs';
import { TmaxClient, parseKeySequence, parseSingleKey } from './rpc-client.ts';
import { defaultSocketPath } from '../core/socket-path.ts';
import { captureSizeLimitsText, parseCaptureSize, type CaptureSize } from '../core/capture-size.ts';
import { Either } from '../utils/task-either.ts';
import { tuiSpawnTarget } from '../cli/exec-target.ts';

/**
 * The tmaxclient CLI. Invoked in-process by the tmax launcher (#250) and by
 * the bin/tmaxclient shim. Takes argv explicitly (no process.argv here) so a
 * caller can embed it; exit codes/`process.exit` are preserved verbatim from
 * the standalone-script era — every route through this function is terminal.
 */
export async function runTmaxClient(argv: string[]): Promise<void> {
  const args = argv;

  // Show help if requested
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
tmaxclient - Client for tmax server

Usage: tmaxclient [options] [filename]

Options:
  --tui                  Launch TUI client (full terminal editor)
  --eval CODE            Evaluate T-Lisp code
  --key KEY              Send a keypress to the active frame
  --keys SEQUENCE        Replay a key sequence on the active frame
  --command NAME         Execute an editor command by name
  --save                 Save current buffer to its file
  --save-as FILE         Save current buffer to a specific file
  --diagnostics          List recent T-Lisp diagnostics
  --since-request ID     Filter diagnostics to a specific request ID
  --last-error           Show the last T-Lisp error with full diagnostic
  --backtrace            Show the T-Lisp backtrace from the last error
  --capture              Capture current frame as ANSI (colors preserved)
  --capture-html         Capture current frame as standalone HTML
  --size WIDTHxHEIGHT    Size of the capture (${captureSizeLimitsText()})
  --tab-bar              With --capture or --capture-html: the tab bar on row 0 as the terminal client draws it
  --list-buffers         List all buffers
  --kill-buffer NAME     Kill specific buffer
  --insert TEXT          Insert text at cursor
  --insert-stdin         Insert from stdin
  --script FILE          Execute T-Lisp file
  --server-info          Get server info
  --status               Get daemon/client/frame status
  --clients              List connected clients
  --frames               List connected frames
  --workspace NAME       Target/connect to workspace
  --workspaces           List workspaces
  --workspace-new NAME   Create workspace
  --workspace-kill NAME  Delete workspace
  --frame FRAME_ID       Target a specific frame for key/command operations
  --json                 Print raw JSON for status-like commands
  --messages             Show *Messages* buffer
  --ping                 Check if server running
  --stop                 Stop the running daemon
  -n, --no-wait         Don't wait for buffer to close
  -s, --socket PATH     Custom socket path
  -h, --help            Show this help message

Examples:
  tmaxclient file.txt           # Open file.txt
  tmaxclient --eval '(buffer-list)'  # Evaluate T-Lisp
  tmaxclient --key i            # Send 'i' key to active frame (enter insert)
  tmaxclient --keys 'i hello<Escape>'  # Replay key sequence
  tmaxclient --command save-buffer    # Run M-x command
  tmaxclient --diagnostics --json     # List diagnostics as JSON
  tmaxclient --last-error             # Show last error with code/span/help
  tmaxclient --kill-buffer scratch.tlisp  # Kill specific buffer
  tmaxclient -n file.txt        # Open file without waiting
  tmaxclient -s /tmp/my-socket file.txt  # Use custom socket
  echo 'TODO' | tmaxclient --insert-stdin  # Insert from stdin
  tmaxclient --ping             # Check if server running
    `);
    process.exit(0);
  }

  // Parse arguments
  let socketPath: string | undefined;
  let noWait = args.includes('-n') || args.includes('--no-wait');
  let newFrame = args.includes('-c');  // Open in new frame/buffer
  let noWindow = args.includes('-nw'); // No window mode (for $EDITOR compatibility)
  let evalCode: string | undefined;
  let listBuffers = args.includes('--list-buffers');
  let killBuffer: string | undefined;
  let insertText: string | undefined;
  let scriptFile: string | undefined;
  let serverInfo = args.includes('--server-info');
  let status = args.includes('--status');
  let clients = args.includes('--clients');
  let frames = args.includes('--frames');
  let jsonOutput = args.includes('--json');
  let showMessages = args.includes('--messages');
  let ping = args.includes('--ping');
  let stopDaemon = args.includes('--stop');
  let insertStdin = args.includes('--insert-stdin');
  let tuiMode = args.includes('--tui');
  let showDiagnostics = args.includes('--diagnostics');
  let showLastError = args.includes('--last-error');
  let showBacktrace = args.includes('--backtrace');
  let captureAnsi = args.includes('--capture');
  let captureHtml = args.includes('--capture-html');
  // --size WIDTHxHEIGHT, or --size=WIDTHxHEIGHT: the size of a capture
  // (SPEC-411 piece 1). Refused here, before any connection: a wrong size
  // sends no request. Given twice, it is refused: the first word must not win
  // in silence over the second.
  let captureSize: CaptureSize | undefined;
  const sizeWords = args.flatMap((arg, i) =>
    arg === '--size' ? [args[i + 1]] : arg.startsWith('--size=') ? [arg.slice('--size='.length)] : []);
  if (sizeWords.length > 1) {
    console.error(`Error: --size is given twice (${captureSizeLimitsText()})`);
    process.exit(1);
  }
  if (sizeWords.length === 1 && !captureAnsi && !captureHtml) {
    console.error('Error: --size is used with --capture or --capture-html');
    process.exit(1);
  }
  if (sizeWords.length === 1) {
    const sizeText = sizeWords[0];
    const parsed: Either<string, CaptureSize> = (sizeText === undefined || sizeText === '')
      ? Either.left(`a size is required (${captureSizeLimitsText()})`)
      : parseCaptureSize(sizeText);
    if (Either.isLeft(parsed)) {
      console.error(`Error: --size: ${parsed.left}`);
      process.exit(1);
    }
    captureSize = parsed.right;
  }
  // An unknown LONG flag on a capture command line is refused, not ignored: a
  // mistyped --size would give the default 80x24 picture with no notice. The
  // short options the client read before (-n, -c, -nw, -s) are not touched.
  if (captureAnsi || captureHtml) {
    const read = new Set(['-s', '--socket', '--capture', '--capture-html', '--size', '--frame', '--json', '--tab-bar']);
    const unknown = args.find((arg) => arg.startsWith('--') && !arg.startsWith('--size=') && !read.has(arg));
    if (unknown !== undefined) {
      console.error(`Error: unknown flag '${unknown}' on a capture command line. Use --help for usage.`);
      process.exit(1);
    }
  }
  // #411 piece 3: --tab-bar goes with a capture only, and is refused before any connection.
  const tabBarFlag = args.includes('--tab-bar');
  if (tabBarFlag && !captureAnsi && !captureHtml) {
    console.error('Error: --tab-bar requires --capture or --capture-html');
    process.exit(1);
  }
  let keyArg: string | undefined;
  let keysArg: string | undefined;
  let commandArg: string | undefined;
  let frameTarget: string | undefined;
  let workspaceTarget: string | undefined;
  let listWorkspaces = args.includes('--workspaces');
  let workspaceNew: string | undefined;
  let workspaceKill: string | undefined;
  let sinceRequestId: string | number | undefined;

  // Parse socket path
  const socketIndex = args.indexOf('-s');
  if (socketIndex !== -1) {
    socketPath = args[socketIndex + 1];
    if (!socketPath || socketPath.startsWith('-')) {
      console.error('Error: -s requires a socket path argument');
      process.exit(1);
    }
  }

  const socketArgIndex = args.indexOf('--socket');
  if (socketArgIndex !== -1) {
    socketPath = args[socketArgIndex + 1];
    if (!socketPath || socketPath.startsWith('-')) {
      console.error('Error: --socket requires a path argument');
      process.exit(1);
    }
  }

  // Parse eval code
  const evalIndex = args.indexOf('--eval');
  if (evalIndex !== -1) {
    evalCode = args[evalIndex + 1];
    if (!evalCode || evalCode.startsWith('-')) {
      console.error('Error: --eval requires a code argument');
      process.exit(1);
    }
  }

  // Parse kill buffer
  const killIndex = args.indexOf('--kill-buffer');
  if (killIndex !== -1) {
    killBuffer = args[killIndex + 1];
    if (!killBuffer || killBuffer.startsWith('-')) {
      console.error('Error: --kill-buffer requires a buffer name argument');
      process.exit(1);
    }
  }

  // Parse insert text
  const insertIndex = args.indexOf('--insert');
  if (insertIndex !== -1) {
    insertText = args[insertIndex + 1];
    if (!insertText || insertText.startsWith('-')) {
      console.error('Error: --insert requires a text argument');
      process.exit(1);
    }
  }

  // Parse script file
  const scriptIndex = args.indexOf('--script');
  if (scriptIndex !== -1) {
    scriptFile = args[scriptIndex + 1];
    if (!scriptFile || scriptFile.startsWith('-')) {
      console.error('Error: --script requires a file path argument');
      process.exit(1);
    }
  }

  // Parse --key
  const keyIndex = args.indexOf('--key');
  if (keyIndex !== -1) {
    keyArg = args[keyIndex + 1];
    if (!keyArg || (keyArg.startsWith('-') && keyArg !== '-')) {
      console.error('Error: --key requires a key argument');
      process.exit(1);
    }
  }

  // Parse --keys
  const keysIndex = args.indexOf('--keys');
  if (keysIndex !== -1) {
    keysArg = args[keysIndex + 1];
    if (!keysArg || keysArg.startsWith('-')) {
      console.error('Error: --keys requires a key sequence argument');
      process.exit(1);
    }
  }

  // Parse --command
  const commandIndex = args.indexOf('--command');
  if (commandIndex !== -1) {
    commandArg = args[commandIndex + 1];
    if (!commandArg || commandArg.startsWith('-')) {
      console.error('Error: --command requires a command name argument');
      process.exit(1);
    }
  }

  // Parse --save (save to current filename) and --save-as FILE
  let saveAsFile: string | undefined;
  const saveAsIndex = args.indexOf('--save-as');
  const doSave = args.includes('--save');
  if (saveAsIndex !== -1) {
    saveAsFile = args[saveAsIndex + 1];
    if (!saveAsFile || saveAsFile.startsWith('-')) {
      console.error('Error: --save-as requires a filename argument');
      process.exit(1);
    }
  }
  if (doSave && saveAsFile) {
    console.error('Error: --save and --save-as are mutually exclusive');
    process.exit(1);
  }

  // Parse --frame
  const frameIndex = args.indexOf('--frame');
  if (frameIndex !== -1) {
    frameTarget = args[frameIndex + 1];
    if (!frameTarget || frameTarget.startsWith('-')) {
      console.error('Error: --frame requires a frame ID argument');
      process.exit(1);
    }
  }

  const workspaceIndex = args.indexOf('--workspace');
  if (workspaceIndex !== -1) {
    workspaceTarget = args[workspaceIndex + 1];
    if (!workspaceTarget || workspaceTarget.startsWith('-')) {
      console.error('Error: --workspace requires a workspace name argument');
      process.exit(1);
    }
  }

  const workspaceNewIndex = args.indexOf('--workspace-new');
  if (workspaceNewIndex !== -1) {
    workspaceNew = args[workspaceNewIndex + 1];
    if (!workspaceNew || workspaceNew.startsWith('-')) {
      console.error('Error: --workspace-new requires a workspace name argument');
      process.exit(1);
    }
  }

  const workspaceKillIndex = args.indexOf('--workspace-kill');
  if (workspaceKillIndex !== -1) {
    workspaceKill = args[workspaceKillIndex + 1];
    if (!workspaceKill || workspaceKill.startsWith('-')) {
      console.error('Error: --workspace-kill requires a workspace name argument');
      process.exit(1);
    }
  }

  // Parse --since-request
  const sinceIndex = args.indexOf('--since-request');
  if (sinceIndex !== -1) {
    const val = args[sinceIndex + 1];
    sinceRequestId = val && !val.startsWith('-') ? (Number(val) || val) : undefined;
    if (!sinceRequestId) {
      console.error('Error: --since-request requires a request ID argument');
      process.exit(1);
    }
  }

  // Get non-option arguments (filenames)
  const filenames = args.filter(arg =>
    !arg.startsWith('-') &&
    arg !== evalCode &&
    arg !== killBuffer &&
    arg !== insertText &&
    arg !== scriptFile &&
    arg !== socketPath &&
    arg !== keyArg &&
    arg !== keysArg &&
    arg !== commandArg &&
    arg !== frameTarget &&
    arg !== workspaceTarget &&
    arg !== workspaceNew &&
    arg !== workspaceKill
  );

  // Handle TUI mode by spawning the TUI client process
  if (tuiMode) {
    // Open any positional files through the daemon BEFORE attaching the TUI,
    // so `tmaxclient --tui file.txt` (and `tmax file.txt` with a running daemon)
    // actually opens the file instead of dropping it. Best-effort PER FILE: a
    // single unreadable/bad file logs + is skipped; the TUI still attaches with
    // the files that did open (openFile throws, caught here). #52 / BUG-34.
    if (filenames.length > 0) {
      const openClient = new TmaxClient(socketPath);
      try {
        await openClient.connect();
        for (const filename of filenames) {
          try {
            await openClient.openFile(filename, { wait: !noWait, workspaceId: workspaceTarget });
          } catch (error) {
            console.error(`Could not open ${filename}:`, error instanceof Error ? error.message : error);
          }
        }
        openClient.close();
      } catch {
        // Could not connect to the daemon at all — fall through; the TUI spawn
        // below will surface its own connection error.
      }
    }
    const tuiArgs = [];
    if (socketPath) {
      tuiArgs.push('-s', socketPath);
    }
    if (workspaceTarget) {
      tuiArgs.push('--workspace', workspaceTarget);
    }
    // #250: spawn the TUI as a child (process isolation for raw-mode/SIGINT
    // cleanup is part of the TUI design). Source runs spawn the .ts entry;
    // the compiled binary re-execs itself with the internal --tui-client flag
    // that main.ts routes to the TUI main. This function BLOCKS for the whole
    // session — the parent exits with the child's code only when the TUI
    // exits (the bash `exec` semantics: tmax was the editor session).
    const tui = tuiSpawnTarget();
    const child = spawn(tui.cmd, [...tui.args, ...tuiArgs], {
      stdio: 'inherit',
      env: process.env
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on('exit', (c) => resolve(c));
      child.on('error', () => resolve(1));
    });
    process.exit(code ?? 0);
  }

  // Special handling for --stop: the #276 GATED sequence (the identity
  // RPC refuses embedded sessions; the SIGTERM fallback verifies the
  // pid) — tmaxclient --stop must never kill an embedded session either.
  if (stopDaemon) {
    const { runStopSequence } = await import('../cli/stop-sequence.ts');
    const { realStopDeps } = await import('../cli/stop-sequence-deps.ts');
    const sock = socketPath ?? defaultSocketPath();
    const outcome = await runStopSequence(realStopDeps(sock));
    for (const row of outcome.rows) (row.stream === 'stdout' ? console.log : console.error)(row.line);
    process.exit(outcome.exitCode);
  }

  // Special handling for ping - don't require server connection
  if (ping) {
    // Try to connect to test if server is running
    const client = new TmaxClient(socketPath);
    try {
      await client.connect();
      const isRunning = await client.ping();
      client.close();
      if (isRunning) {
        console.log(JSON.stringify({ status: 'running', server: 'tmax' }));
      }
      process.exit(isRunning ? 0 : 1);
    } catch (error) {
      // Server not running
      console.error(`tmax server not running (socket: ${client.socketPath} — start one with: tmax --daemon, or just run tmax)`);
      process.exit(1);
    }
  }

  // Create client
  const client = new TmaxClient(socketPath);

  try {
    await client.connect();
  } catch (error) {
    console.error('Error connecting to tmax server:', error instanceof Error ? error.message : String(error));
    console.error('Make sure the server is running with: tmax --daemon');
    process.exit(1);
  }

  // Handle different commands
  if (listWorkspaces) {
    const result = await client.sendRequest('workspace-list', {});
    if (jsonOutput) {
      console.log(JSON.stringify(result));
    } else {
      for (const workspace of result) {
        console.log(`${workspace.active ? '*' : ' '} ${workspace.name}`);
      }
    }
  } else if (workspaceNew) {
    const result = await client.sendRequest('workspace-new', { name: workspaceNew });
    console.log(jsonOutput ? JSON.stringify(result) : `Workspace created: ${workspaceNew}`);
  } else if (workspaceKill) {
    const result = await client.sendRequest('workspace-kill', { name: workspaceKill });
    console.log(jsonOutput ? JSON.stringify(result) : `Workspace killed: ${workspaceKill}`);
  } else if (serverInfo || status) {
    const info = await client.sendRequest('status', {});
    if (jsonOutput || serverInfo) {
      console.log(JSON.stringify(info, null, jsonOutput ? 0 : 2));
    } else {
      printStatus(info);
    }
  } else if (clients) {
    const result = await client.sendRequest('clients', {});
    if (jsonOutput) {
      console.log(JSON.stringify(result));
    } else {
      printClients(result);
    }
  } else if (frames) {
    const result = await client.sendRequest('frames', {});
    if (jsonOutput) {
      console.log(JSON.stringify(result));
    } else {
      printFrames(result);
    }
  } else if (showMessages) {
    const result = await client.query('messages');
    if (result && result.messages) {
      result.messages.forEach((msg: any) => {
        if (typeof msg === 'string') {
          console.log(msg);
        } else {
          console.log(msg);
        }
      });
    }
  } else if (listBuffers) {
    const buffers = await client.executeCommand('list-buffers');
    // Format output similar to how a real editor might show buffer list
    if (Array.isArray(buffers)) {
      buffers.forEach(buffer => console.log(buffer));
    } else {
      console.log(buffers);
    }
  } else if (killBuffer) {
    const result = await client.executeCommand('kill-buffer', { bufferName: killBuffer });
    if (result.success) {
      console.log(`Buffer ${killBuffer} killed`);
      process.exit(0);
    } else {
      console.error(result.error);
      process.exit(1);
    }
  } else if (doSave || saveAsFile) {
    const params: any = {};
    if (saveAsFile) params.filename = saveAsFile;
    if (frameTarget) params.frameId = frameTarget;
    if (workspaceTarget) params.workspaceId = workspaceTarget;
    try {
      const result = await client.sendRequest('save-file', params);
      if (result.success) {
        console.log(`Saved ${result.saved}`);
        process.exit(0);
      } else {
        console.error('Save failed');
        process.exit(1);
      }
    } catch (error: any) {
      const errData = error instanceof Error ? error.message : String(error);
      console.error(errData);
      process.exit(1);
    }
  } else if (insertText) {
    // Use the insert method to add text to the buffer
    const insertParams: any = { text: insertText };
    if (frameTarget) insertParams.frameId = frameTarget;
    if (workspaceTarget) insertParams.workspaceId = workspaceTarget;
    const result = await client.sendRequest('insert', insertParams);
    console.log(result);
  } else if (insertStdin) {
    // Read from stdin and insert
    const stdin = await readStdin();
    const insertParams: any = { text: stdin };
    if (frameTarget) insertParams.frameId = frameTarget;
    if (workspaceTarget) insertParams.workspaceId = workspaceTarget;
    const result = await client.sendRequest('insert', insertParams);
    console.log(result);
  } else if (scriptFile) {
    // Read the script file and evaluate it
    const scriptContent = readFileSync(scriptFile, 'utf8');
    const result = await client.eval(scriptContent);
    console.log(result);
  } else if (keyArg) {
    // Send a single keypress to the active frame
    const params: any = { key: parseSingleKey(keyArg) };
    if (frameTarget) params.frameId = frameTarget;
    if (workspaceTarget) params.workspaceId = workspaceTarget;
    try {
      const result = await client.sendRequest('keypress', params);
      if (jsonOutput) {
        console.log(JSON.stringify(result));
      } else if (result) {
        console.log(typeof result === 'object' ? JSON.stringify(result) : result);
      }
    } catch (error: any) {
      const errData = error instanceof Error ? error.message : String(error);
      if (jsonOutput) {
        console.log(JSON.stringify({ ok: false, error: errData }));
      } else {
        console.error(errData);
      }
      process.exit(1);
    }
  } else if (keysArg) {
    // Replay a key sequence on the active frame
    // Parse <Key> notation and individual characters
    const keys = parseKeySequence(keysArg);
    for (const key of keys) {
      const params: any = { key };
      if (frameTarget) params.frameId = frameTarget;
      if (workspaceTarget) params.workspaceId = workspaceTarget;
      try {
        await client.sendRequest('keypress', params);
      } catch (error: any) {
        const errData = error instanceof Error ? error.message : String(error);
        if (jsonOutput) {
          console.log(JSON.stringify({ ok: false, key, error: errData }));
        } else {
          console.error(`Error on key '${key}': ${errData}`);
        }
        process.exit(1);
      }
    }
    if (jsonOutput) {
      console.log(JSON.stringify({ ok: true, operation: 'keys', keys }));
    } else {
      console.log(`Sent ${keys.length} keys`);
    }
  } else if (commandArg) {
    // Execute an editor command by name
    const params: any = { command: commandArg };
    if (frameTarget) params.frameId = frameTarget;
    if (workspaceTarget) params.workspaceId = workspaceTarget;
    try {
      const result = await client.sendRequest('command', params);
      if (jsonOutput) {
        console.log(JSON.stringify({ ok: true, result }));
      } else if (result !== undefined && result !== null) {
        console.log(typeof result === 'object' ? JSON.stringify(result) : result);
      }
    } catch (error: any) {
      const errData = error instanceof Error ? error.message : String(error);
      if (jsonOutput) {
        console.log(JSON.stringify({ ok: false, error: errData }));
      } else {
        console.error(errData);
      }
      process.exit(1);
    }
  } else if (showDiagnostics) {
    // Show recent diagnostics from the daemon
    const info = await client.sendRequest('status', {});
    let errors = info?.recentErrors ?? [];
    if (sinceRequestId !== undefined) {
      errors = errors.filter((e: any) => e.requestId === sinceRequestId);
    }
    if (jsonOutput) {
      console.log(JSON.stringify(errors));
    } else {
      if (errors.length === 0) {
        console.log('No recent diagnostics.');
      } else {
        for (const err of errors) {
          if (err.diagnostic) {
            console.log(`[${err.diagnostic.code}] ${err.message}`);
          } else {
            console.log(err.message);
          }
        }
      }
    }
  } else if (showLastError) {
    // Get last error from T-Lisp interpreter
    try {
      const result = await client.eval('(tlisp-last-error)');
      if (jsonOutput) {
        console.log(JSON.stringify(result));
      } else if (result && typeof result === 'string' && result !== '') {
        console.log(result);
      } else {
        console.log('No recent error.');
      }
    } catch {
      console.log('No recent error.');
    }
  } else if (showBacktrace) {
    // Get backtrace from T-Lisp interpreter
    try {
      const result = await client.eval('(tlisp-backtrace)');
      if (jsonOutput) {
        console.log(JSON.stringify(result));
      } else if (Array.isArray(result)) {
        for (const frame of result) {
          console.log(frame);
        }
      } else {
        console.log('No backtrace available.');
      }
    } catch {
      console.log('No backtrace available.');
    }
  } else if (captureAnsi || captureHtml) {
    const format = captureHtml ? 'html' : 'ansi';
    // The frame, the size and the tab bar go on the request only when they are asked for:
    // without them the request carries the format only. A frame named with --frame is the
    // frame captured (the active one otherwise); an explicit size overrides that frame's
    // terminal size, and without a size its size is used, or 80 by 24 with no frame.
    const params = {
      format,
      ...(frameTarget ? { frameId: frameTarget } : {}),
      ...(captureSize ?? {}),
      ...(tabBarFlag ? { tabBar: true } : {}),
    };
    const result = await client.sendRequest('capture', params);
    if (captureHtml) {
      process.stdout.write(result.html);
    } else {
      for (const line of result.lines) {
        process.stdout.write(line + '\n');
      }
    }
  } else if (evalCode) {
    const evalParams: any = {};
    if (frameTarget) evalParams.frameId = frameTarget;
    if (workspaceTarget) evalParams.workspaceId = workspaceTarget;
    const result = await client.eval(evalCode, evalParams);
    if (result !== undefined) {
      console.log(typeof result === 'object' ? JSON.stringify(result) : result);
    }
  } else if (filenames.length > 0) {
    // Open files (openFile throws on RPC failure; exit non-zero if any failed).
    let failed = false;
    for (const filename of filenames) {
      try {
        await client.openFile(filename, { wait: !noWait, workspaceId: workspaceTarget });
      } catch (error) {
        console.error(`Error opening file ${filename}:`, error instanceof Error ? error.message : error);
        failed = true;
      }
    }
    process.exit(failed ? 1 : 0);
  } else {
    // No command specified, show help
    console.error('No command specified. Use --help for usage information.');
    process.exit(1);
  }

  client.close();
}

/**
 * Read from stdin
 */
async function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');

    process.stdin.on('readable', () => {
      let chunk;
      while ((chunk = process.stdin.read()) !== null) {
        data += chunk;
      }
    });

    process.stdin.on('end', () => {
      resolve(data);
    });
  });
}

function printStatus(info: any): void {
  console.log(`tmax ${info.status ?? 'unknown'}`);
  console.log(`socket: ${info.socketPath ?? '(unknown)'}`);
  console.log(`uptime: ${Math.floor((info.uptimeMs ?? 0) / 1000)}s`);
  console.log(`clients: ${info.clientCount ?? 0}`);
  console.log(`frames: ${info.frameCount ?? 0}`);
  if (info.editor) {
    console.log(`mode: ${info.editor.mode}`);
    console.log(`buffer: ${info.editor.bufferName ?? info.editor.currentFilename ?? '(none)'}`);
  }
  if (Array.isArray(info.recentErrors) && info.recentErrors.length > 0) {
    console.log(`recent errors: ${info.recentErrors.length}`);
  }
}

function printClients(clients: any[]): void {
  if (!Array.isArray(clients) || clients.length === 0) {
    console.log('No connected clients');
    return;
  }
  clients.forEach((client) => {
    console.log(`${client.id} ${client.clientType} requests=${client.requestCount} frame=${client.frameId ?? '-'}`);
  });
}

function printFrames(frames: any[]): void {
  if (!Array.isArray(frames) || frames.length === 0) {
    console.log('No connected frames');
    return;
  }
  frames.forEach((frame) => {
    const ready = frame.ready ? 'ready' : 'not-ready';
    console.log(`${frame.id} ${frame.clientType} ${ready} renders=${frame.renderCount} mode=${frame.mode}`);
  });
}

