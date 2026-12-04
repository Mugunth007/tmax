/**
 * @file ansi-to-html.ts
 * @description Converts ANSI escape sequences (24-bit, 256-color, attributes) to HTML.
 */

import type { CaptureMeta } from "./capture-meta.ts";

interface StyleState {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  underline: boolean; // SGR 4 (SPEC-423)
  inverse: boolean; // SGR 7: the foreground and the background of the cell are swapped
}

/** The page's own colours (#411 P3-7): a default foreground is the colour of the page's text,
 *  a default background the colour of the page. The style of the document is written from them. */
const PAGE_TEXT = "#abb2bf";
const PAGE_BACKGROUND = "#282c34";

const ANSI_RE = /\x1b\[([0-9;]*)m/g;

// XTERM-256 color cube (6x6x6) + grayscale ramp
const color256: string[] = [];
for (let r = 0; r < 6; r++) {
  for (let g = 0; g < 6; g++) {
    for (let b = 0; b < 6; b++) {
      const toHex = (v: number) => Math.round(v * 255 / 5);
      color256.push(`rgb(${toHex(r)},${toHex(g)},${toHex(b)})`);
    }
  }
}
// Grayscale ramp (232-255)
for (let i = 0; i < 24; i++) {
  const v = Math.round(8 + i * 10);
  color256.push(`rgb(${v},${v},${v})`);
}

function resolve256(index: number): string {
  if (index < 16) {
    // Standard 16 colors — map to reasonable approximations
    const standard16 = [
      "rgb(0,0,0)", "rgb(128,0,0)", "rgb(0,128,0)", "rgb(128,128,0)",
      "rgb(0,0,128)", "rgb(128,0,128)", "rgb(0,128,128)", "rgb(192,192,192)",
      "rgb(128,128,128)", "rgb(255,0,0)", "rgb(0,255,0)", "rgb(255,255,0)",
      "rgb(0,0,255)", "rgb(255,0,255)", "rgb(0,255,255)", "rgb(255,255,255)",
    ];
    return standard16[index] ?? "inherit";
  }
  return color256[index - 16] ?? "inherit";
}

function styleToCss(s: StyleState): string | null {
  const parts: string[] = [];
  // In inverse video the foreground and the background swap; a default one is the page's own colour.
  const fg = s.inverse ? (s.bg ?? PAGE_BACKGROUND) : s.fg;
  const bg = s.inverse ? (s.fg ?? PAGE_TEXT) : s.bg;
  if (fg) parts.push(`color:${fg}`);
  if (bg) parts.push(`background:${bg}`);
  if (s.bold) parts.push("font-weight:bold");
  if (s.dim) parts.push("opacity:0.6");
  if (s.underline) parts.push("text-decoration:underline");
  return parts.length > 0 ? parts.join(";") : null;
}

/**
 * Convert a single ANSI-encoded string to HTML with inline styles.
 */
export function ansiToHtml(text: string): string {
  const parts: string[] = [];
  const state: StyleState = { fg: null, bg: null, bold: false, dim: false, underline: false, inverse: false };
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  function flushOpenSpan(): string {
    const css = styleToCss(state);
    return css ? `<span style="${css}">` : "<span>";
  }

  function closeSpan(): void {
    if (parts.length > 0 && parts[parts.length - 1] !== "") {
      parts.push("</span>");
    }
  }

  parts.push(flushOpenSpan());

  ANSI_RE.lastIndex = 0;
  while ((match = ANSI_RE.exec(text)) !== null) {
    // Push text before this escape
    if (match.index > lastIndex) {
      parts.push(escapeHtml(text.slice(lastIndex, match.index)));
    }

    // Every parameter of the list, in order, as a terminal reads it (#411 P3-7): a code
    // that comes in a list with others is read the same as alone.
    const params = match[1] ? match[1].split(";").map(Number) : [0];

    closeSpan();

    for (let i = 0; i < params.length; i++) {
      const code = params[i]!;
      if (code === 0) {
        // Reset (an empty parameter is 0)
        state.fg = null;
        state.bg = null;
        state.bold = false;
        state.dim = false;
        state.inverse = false;
        state.underline = false;
      } else if (code === 1) {
        state.bold = true;
      } else if (code === 2) {
        state.dim = true;
      } else if (code === 22) {
        state.bold = false;
        state.dim = false;
      } else if (code === 7) {
        state.inverse = true;
      } else if (code === 27) {
        state.inverse = false;
      } else if (code === 4) {
        state.underline = true;
      } else if (code === 24) {
        state.underline = false;
      } else if (code === 39) {
        // the default foreground: the colour of the page's text
        state.fg = null;
      } else if (code === 49) {
        // the default background: the colour of the page
        state.bg = null;
      } else if ((code === 38 || code === 48) && params[i + 1] === 2 && params[i + 4] !== undefined) {
        // 24-bit colour: 38;2;R;G;B / 48;2;R;G;B — five parameters as one unit
        const rgb = `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`;
        if (code === 38) state.fg = rgb; else state.bg = rgb;
        i += 4;
      } else if ((code === 38 || code === 48) && params[i + 1] === 5 && params[i + 2] !== undefined) {
        // 256 colours: 38;5;N / 48;5;N — three parameters as one unit
        const colour = resolve256(params[i + 2]!);
        if (code === 38) state.fg = colour; else state.bg = colour;
        i += 2;
      }
      // A code the page does not know is skipped; the rest of the list is still read.
    }

    parts.push(flushOpenSpan());
    lastIndex = ANSI_RE.lastIndex;
  }

  // Remaining text
  if (lastIndex < text.length) {
    parts.push(escapeHtml(text.slice(lastIndex)));
  }
  closeSpan();

  return parts.join("");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A value as the page says it: no control character (a newline or a tab in a name adds no line and breaks no header), then HTML-escaped. */
const said = (value: string): string => escapeHtml(value.replace(/[\x00-\x1f\x7f]/g, ""));

/** The five things of a capture, each as `key: value` (SPEC-411, piece 2). The file is there only when the buffer has one. */
const metaLines = (meta: CaptureMeta): string[] => {
  const lines = [`buffer: ${said(meta.buffer)}`];
  if (meta.file !== undefined) lines.push(`file: ${said(meta.file)}`);
  lines.push(`version: ${said(meta.version)}`);
  lines.push(`commit: ${said(meta.commit)}`);
  lines.push(`width: ${said(String(meta.width))}`);
  lines.push(`height: ${said(String(meta.height))}`);
  lines.push(`time: ${said(meta.time)}`);
  return lines;
};

/**
 * Convert an array of ANSI-encoded lines into a standalone HTML document.
 *
 * With a `meta` (SPEC-411, piece 2) the page says what it is: a comment before
 * the page with one `key: value` a line, one visible line above the frame with
 * the same values, and a title that names the buffer. The look of the page
 * stays as it is: the header is a division like the rows, with no style of its
 * own, and the page loads nothing from outside. Without a `meta` the page is
 * as it was.
 */
export function ansiLinesToHtmlDocument(lines: string[], meta?: CaptureMeta): string {
  const htmlLines = lines.map(l => {
    const html = ansiToHtml(l);
    const stripped = l.replace(/\x1b\[[0-9;]*m/g, "").trim();
    return `      <div style="min-height:1.2em">${stripped.length === 0 ? "&nbsp;" : html}</div>`;
  });
  const body = htmlLines.join("\n");

  // The comment before the page, and the one line above the frame: the same values.
  const comment = meta ? `<!--\n${metaLines(meta).join("\n")}\n-->\n` : "";
  // The header is a division like the rows of the frame, with no style of its
  // own: the page's one rule for divisions (white-space: pre) and the page's
  // font and colour apply to it, and the style of the page is as it was.
  const header = meta ? `  <div>${metaLines(meta).join("  ")}</div>\n` : "";
  const title = meta ? said(meta.buffer) : "tmax frame capture";

  return `<!DOCTYPE html>
${comment}<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body {
      background: ${PAGE_BACKGROUND};
      color: ${PAGE_TEXT};
      font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
      font-size: 13px;
      line-height: 1.4;
      margin: 0;
      padding: 4px 8px;
      overflow: auto;
    }
    div {
      white-space: pre;
    }
  </style>
</head>
<body>
${header}${body}
</body>
</html>`;
}
