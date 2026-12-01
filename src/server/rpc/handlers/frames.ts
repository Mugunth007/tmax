/**
 * @file rpc/handlers/frames.ts
 * @description CHORE-44 Change 5 — frame/client/status/render methods (AC5.9).
 *
 * Handler bodies moved verbatim from `TmaxServer`:
 *   handleRenderState, handleCapture, handleClientEvent, handleStatus,
 *   handleClients, handleFrames.
 *
 * `render-state` is READ-ONLY (AC5.3): no frame→editor or editor→frame sync.
 * `status`/`clients`/`frames`/`capture` are also read-only. `client-event`
 * mutates per-frame observability/client metadata only — no editor sync
 * (the handler is workspace-override policy: it manages its own state).
 */

import type { ServerContext, FrameObservability, ClientRecord } from "./context.ts";
import type {
  RenderStateParams, RenderStateResult,
  CaptureParams, CaptureResult,
  ClientEventParams, ClientEventResult,
  StatusResult, ClientsResult, FramesResult,
} from "../types.ts";
import { editorStateToJson, renderHeightForTerminalSize, withTransientRevision, markTransientServed } from "../../serialize.ts";
import { captureFrame } from "../../../render/capture-frame.ts";
import { ansiLinesToHtmlDocument } from "../../../render/ansi-to-html.ts";
import { RpcError } from "../router.ts";
import { checkCaptureSize } from "../../../core/capture-size.ts";
import { captureMeta } from "../../../render/capture-meta.ts";

/** Pure reducer for client frame events (issue #23). Takes a frame's current
 *  state + the event + params + a `now` timestamp (injected for testability)
 *  and returns the NEXT frame state — no mutation, no side effects.
 *  Mirrors the sweep.ts classify* pure-function pattern. */
export function reduceFrameEvent(
  frame: FrameObservability,
  event: string,
  params: { clientType?: string; terminalSize?: FrameObservability["terminalSize"] },
  now: Date,
): FrameObservability {
  const next = { ...frame };
  if (event === "tui-started") {
    next.clientType = params.clientType ?? next.clientType;
  } else if (event === "first-render") {
    next.firstRenderAt = next.firstRenderAt ?? now;
    next.lastRenderAt = now;
    next.renderCount++;
    next.terminalSize = params.terminalSize ?? next.terminalSize;
  } else if (event === "raw-mode-ready") {
    next.rawModeReady = true;
    next.ready = Boolean(next.firstRenderAt);
  } else if (event === "render") {
    next.lastRenderAt = now;
    next.renderCount++;
    next.terminalSize = params.terminalSize ?? next.terminalSize;
    next.ready = next.ready || (next.rawModeReady && Boolean(next.firstRenderAt));
  } else if (event === "resize") {
    next.terminalSize = params.terminalSize ?? next.terminalSize;
  } else if (event === "shutdown") {
    next.ready = false;
  }
  if (next.rawModeReady && next.firstRenderAt) {
    next.ready = true;
  }
  return next;
}

/** Build the frames-domain handlers bound to a `ServerContext`. */
export function createFramesHandlers(ctx: ServerContext): {
  "render-state": (params: RenderStateParams) => Promise<RenderStateResult>;
  capture: (params: CaptureParams) => CaptureResult;
  "client-event": (params: ClientEventParams) => Promise<ClientEventResult>;
  status: () => Promise<StatusResult>;
  clients: () => Promise<ClientsResult>;
  frames: () => Promise<FramesResult>;
} {
  // ── render-state (READ-ONLY: AC5.3 — never syncs) ───────────────────────
  const renderState = async (params: RenderStateParams): Promise<RenderStateResult> => {
    if (params?.frameId) {
      const frame = ctx.getFrame(params.frameId);
      // Read-only: return frame's own state directly, no workspace activation (C2).
      // Viewport-only wire (issue #46): embed only the rows this frame's
      // terminal can show. #321: pass the WIDTH too — without it the wrap
      // expansion never runs on this path (blank tails under wrap).
      const frameTermSize = ctx.frameObservability.get(params.frameId)?.terminalSize;
      const renderHeight = renderHeightForTerminalSize(frameTermSize);
      const state = withTransientRevision(ctx.frameToEditorState(frame), ctx.editor.tlispInterpreter);
      // #319 (codex r4): the POLL is the only acknowledgment path — every
      // rendering client polls; keypress round-trips (discarded by
      // `tmaxclient --keys`) never acknowledge.
      markTransientServed(ctx.editor.tlispInterpreter, frame.currentBufferName ?? undefined);
      return editorStateToJson(state, renderHeight, frameTermSize?.width);
    }
    const state = withTransientRevision(ctx.editor.getEditorState(), ctx.editor.tlispInterpreter);
    markTransientServed(ctx.editor.tlispInterpreter, (state as { currentBufferName?: string }).currentBufferName);
    return editorStateToJson(state);
  };

  // ── capture (READ-ONLY) ─────────────────────────────────────────────────
  const capture = (params: CaptureParams): CaptureResult => {
    const format = params?.format ?? "ansi";

    // Validate explicit dimensions if the caller provided them: the one
    // function of the limits (SPEC-411 piece 1). This is the daemon's only
    // check of the bounds: the router's guard checks only that a width and a
    // height are numbers.
    const explicitWidth = params?.width;
    const explicitHeight = params?.height;
    const sizeProblem = checkCaptureSize(explicitWidth, explicitHeight);
    if (sizeProblem) {
      throw new RpcError(
        -32602,
        `Invalid params: capture: ${sizeProblem.message}`,
        { field: sizeProblem.dimension, expected: sizeProblem.expected },
      );
    }

    // Final fallback: 80x24.
    let width = 80;
    let height = 24;

    const frame = ctx.resolveFrameOptional(params);
    if (frame) {
      const obs = ctx.frameObservability.get(frame.id);
      if (obs?.terminalSize) {
        width = obs.terminalSize.width;
        height = obs.terminalSize.height;
      }
    }

    // Explicit params win over everything else.
    if (explicitWidth !== undefined) width = explicitWidth;
    if (explicitHeight !== undefined) height = explicitHeight;

    const state = frame
      ? ctx.frameToEditorState(frame)
      : ctx.editor.getEditorState();

    // #411 piece 3: with `tabBar: true` the ask is the screen of the frame of the terminal
    // client — and that is what this renders for every capture: the frame's state (named, or
    // the active one) at the resolved capture size, the tab bar on row 0 by `renderTabBarAnsi`, the
    // client's own function, under the client's rule of more than one tab. Measured on a live
    // frame: the capture's row 0 is what the client writes, escape sequences included.
    const lines = captureFrame(state, width, height);

    if (format === "html") {
      // SPEC-411 piece 2: the page says what it is (buffer, version, commit, size, time).
      return { html: ansiLinesToHtmlDocument(lines, captureMeta(state, width, height)), width, height };
    }
    return { lines, width, height };
  };

  // ── client-event (workspace-override policy: no editor sync) ────────────
  const clientEvent = async (params: ClientEventParams): Promise<ClientEventResult> => {
    const event = params.event;
    const clientId = params.clientId;
    const frameId = params.frameId;
    const now = new Date();

    if (!event) {
      throw new Error('Client event name is required');
    }

    const frame: FrameObservability | undefined = frameId ? ctx.frameObservability.get(frameId) : undefined;
    const client: ClientRecord | undefined = clientId ? ctx.clients.get(clientId) : undefined;

    if (client) {
      client.lastRequestAt = now;
      if (params.clientType) client.clientType = params.clientType;
      if (params.clientName) client.clientName = params.clientName;
    }

    if (event === 'error') {
      const message = params.message ?? 'Unknown client error';
      ctx.recordError('client-event', message, clientId, frameId);
      return { ok: true };
    }

    if (frame) {
      const updated = reduceFrameEvent(frame, event, params, now);
      ctx.frameObservability.set(frameId!, updated);
    }

    return { ok: true };
  };

  // ── status / clients / frames (READ-ONLY) ───────────────────────────────
  const status = async (): Promise<StatusResult> => ctx.buildStatus();
  const clients = async (): Promise<ClientsResult> =>
    Array.from(ctx.clients.values()).map(client => ctx.clientStatus(client));
  const frames = async (): Promise<FramesResult> =>
    Array.from(ctx.frames.values()).map(frame => ctx.frameStatus(frame));

  return {
    "render-state": renderState,
    capture,
    "client-event": clientEvent,
    status,
    clients,
    frames,
  };
}
