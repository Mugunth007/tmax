/**
 * @file ansi-to-html.test.ts
 * @description Tests for ANSI to HTML conversion
 */

import { describe, test, expect } from "bun:test";
import { ansiToHtml, ansiLinesToHtmlDocument } from "../../src/render/ansi-to-html.ts";

describe("ansiToHtml", () => {
  test("returns plain text unchanged", () => {
    const result = ansiToHtml("hello world");
    expect(result).toContain("hello world");
    expect(result).not.toContain("style=");
  });

  test("escapes HTML entities", () => {
    const result = ansiToHtml("a < b > c & d");
    expect(result).toContain("&lt;");
    expect(result).toContain("&gt;");
    expect(result).toContain("&amp;");
  });

  test("converts 24-bit foreground color", () => {
    const input = "\x1b[38;2;198;120;221mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("color:rgb(198,120,221)");
    expect(result).toContain("hello");
  });

  test("converts 24-bit background color", () => {
    const input = "\x1b[48;2;255;0;0mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("background:rgb(255,0,0)");
    expect(result).toContain("hello");
  });

  test("converts 256-color foreground", () => {
    const input = "\x1b[38;5;46mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("color:");
    expect(result).toContain("hello");
  });

  test("converts 256-color background", () => {
    const input = "\x1b[48;5;21mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("background:");
    expect(result).toContain("hello");
  });

  test("converts bold attribute", () => {
    const input = "\x1b[1mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("font-weight:bold");
    expect(result).toContain("hello");
  });

  test("converts dim attribute", () => {
    const input = "\x1b[2mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("opacity:0.6");
    expect(result).toContain("hello");
  });

  test("resets style with \\x1b[0m", () => {
    const input = "\x1b[1mbold\x1b[0m normal";
    const result = ansiToHtml(input);
    expect(result).toContain("bold");
    expect(result).toContain("normal");
    // Should have closing and opening span tags
    expect(result).toContain("</span>");
    expect(result).toContain("<span");
  });

  test("handles combined fg + bold", () => {
    const input = "\x1b[1m\x1b[38;2;198;120;221mhello\x1b[0m";
    const result = ansiToHtml(input);
    expect(result).toContain("font-weight:bold");
    expect(result).toContain("color:rgb(198,120,221)");
  });

  test("handles empty string", () => {
    const result = ansiToHtml("");
    expect(result).toBeDefined();
  });

  test("handles text with only reset sequence", () => {
    const result = ansiToHtml("\x1b[0m");
    expect(result).toBeDefined();
  });
});

describe("ansiLinesToHtmlDocument", () => {
  test("produces valid HTML document", () => {
    const lines = ["hello", "\x1b[38;2;198;120;221mcolored\x1b[0m"];
    const doc = ansiLinesToHtmlDocument(lines);
    expect(doc).toContain("<!DOCTYPE html>");
    expect(doc).toContain("<html");
    expect(doc).toContain("</html>");
    expect(doc).toContain("<head>");
    expect(doc).toContain("</head>");
    expect(doc).toContain("<body>");
    expect(doc).toContain("</body>");
  });

  test("includes One Dark background style", () => {
    const doc = ansiLinesToHtmlDocument(["test"]);
    expect(doc).toContain("#282c34");
  });

  test("uses monospace font", () => {
    const doc = ansiLinesToHtmlDocument(["test"]);
    expect(doc).toContain("monospace");
  });

  test("handles empty lines array", () => {
    const doc = ansiLinesToHtmlDocument([]);
    expect(doc).toContain("<!DOCTYPE html>");
  });

  test("preserves ANSI colors as inline styles", () => {
    const lines = ["\x1b[38;2;198;120;221mpurple\x1b[0m"];
    const doc = ansiLinesToHtmlDocument(lines);
    expect(doc).toContain("rgb(198,120,221)");
  });

  test("replaces empty lines with non-breaking spaces", () => {
    const doc = ansiLinesToHtmlDocument([""]);
    expect(doc).toContain("&nbsp;");
  });
});

describe("#411 P3-7: inverse video (SGR 7 and 27) in the page", () => {
  const PAGE_TEXT = "#abb2bf"; // the colour of the page's text
  const PAGE_BACKGROUND = "#282c34"; // the colour of the page

  test("a line with ESC[7m gives a span whose colour and background are the page's, swapped; ESC[0m ends it", () => {
    const result = ansiToHtml("a\x1b[7mb\x1b[0mc");
    expect(result).toContain(`<span>a</span><span style="color:${PAGE_BACKGROUND};background:${PAGE_TEXT}">b</span><span>c</span>`);
  });

  test("with ESC[7m and a foreground colour given, the two swap: the colour is the page's, the background is the foreground", () => {
    const result = ansiToHtml("\x1b[38;2;255;0;0m\x1b[7mx\x1b[0m");
    expect(result).toContain(`<span style="color:${PAGE_BACKGROUND};background:rgb(255,0,0)">x</span>`);
  });

  test("with ESC[7m and a background colour given, the two swap: the colour is that background, the background is the page's text", () => {
    const result = ansiToHtml("\x1b[48;2;1;2;3m\x1b[7mx\x1b[0m");
    expect(result).toContain(`<span style="color:rgb(1,2,3);background:${PAGE_TEXT}">x</span>`);
  });

  test("ESC[27m ends the inverse video; what follows has no style of its own", () => {
    const result = ansiToHtml("\x1b[7mx\x1b[27my");
    expect(result).toContain(`<span style="color:${PAGE_BACKGROUND};background:${PAGE_TEXT}">x</span><span>y</span>`);
  });

  test("ESC[7m and ESC[2m together: the cell is dim and inverted", () => {
    const result = ansiToHtml("\x1b[7m\x1b[2mx\x1b[0m");
    expect(result).toContain(`<span style="color:${PAGE_BACKGROUND};background:${PAGE_TEXT};opacity:0.6">x</span>`);
  });

  test("the page's own style is written from the two colours", () => {
    const doc = ansiLinesToHtmlDocument(["x"]);
    expect(doc).toContain(`background: ${PAGE_BACKGROUND};`);
    expect(doc).toContain(`color: ${PAGE_TEXT};`);
  });

  test("the bar of a capture: the inactive tab dimmed, the active tab in inverse video (the tab bar as renderTabBarAnsi writes it)", () => {
    const bar = "\x1b[2m alpha \x1b[0m\x1b[7m beta \x1b[0m" + " ".repeat(67);
    const doc = ansiLinesToHtmlDocument([bar, "row 1"]);
    const firstDivision = doc.match(/<div[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(firstDivision).toContain(`<span style="opacity:0.6"> alpha </span>`);
    expect(firstDivision).toContain(`<span style="color:${PAGE_BACKGROUND};background:${PAGE_TEXT}"> beta </span>`);
  });
});

describe("#411 P3-7: every code of a list is read, in order, as a terminal does", () => {
  const PAGE_TEXT = "#abb2bf";
  const PAGE_BACKGROUND = "#282c34";
  const GREEN = "rgb(0,255,0)"; // 38;5;46
  const BLUE = "rgb(0,0,255)"; // 48;5;21
  const WHITE = "rgb(255,255,255)"; // 38;5;231
  const GREY = "rgb(138,138,138)"; // 38;5;245

  /** The style of the span that holds TEXT ("" for a span with no style). */
  const spanOf = (html: string, text: string): string => {
    const at = html.indexOf(`>${text}</span>`);
    expect(at).toBeGreaterThan(-1);
    const open = html.lastIndexOf("<span", at);
    return html.slice(open, at).match(/style="([^"]*)"/)?.[1] ?? "";
  };

  test("(1) the status row of a capture with its real codes: the mode name bold and green on the blue background, and every part of the row on that background", () => {
    const row = "\x1b[1;38;5;46;48;5;21m--NORMAL--\x1b[38;5;231;48;5;21m  file.tlisp  \x1b[38;5;51;48;5;21m [lisp]\x1b[m";
    const html = ansiToHtml(row);
    expect(spanOf(html, "--NORMAL--")).toBe(`color:${GREEN};background:${BLUE};font-weight:bold`);
    // the rest of the row: its own colours on the blue background (the bold is not reset in the row, and carries, as on a terminal)
    expect(spanOf(html, "  file.tlisp  ")).toMatch(new RegExp(`^color:${WHITE.replace(/[()]/g, "\\$&")};background:${BLUE.replace(/[()]/g, "\\$&")}`));
    expect(spanOf(html, " [lisp]")).toMatch(/^color:rgb\(0,255,255\);background:rgb\(0,0,255\)/);
    // nothing of the row is drawn without its background
    expect(html.replace(/<span style="[^"]*background:rgb\(0,0,255\)[^"]*">(.*?)<\/span>/g, "")).not.toMatch(/>[^<]+<\/span>/);
  });

  test("(1b) the same row as the renderer of the status line writes it today (one code at a time): the mode keeps bold, green and the blue background", () => {
    const row = "\x1b[48;5;21m\x1b[1m\x1b[38;5;46m--NORMAL--\x1b[0m";
    const html = ansiToHtml(row);
    expect(spanOf(html, "--NORMAL--")).toBe(`color:${GREEN};background:${BLUE};font-weight:bold`);
  });

  test("(2) a line number ESC[2;38;5;245m: dim and grey", () => {
    const html = ansiToHtml("\x1b[2;38;5;245m 12 \x1b[0m│text");
    expect(spanOf(html, " 12 ")).toBe(`color:${GREY};opacity:0.6`);
    expect(spanOf(html, "│text")).toBe("");
  });

  test("(3) ESC[1;7m is bold and inverse; ESC[7;38;5;231m is inverse with the colour swapped; ESC[27m in a list ends the inverse", () => {
    expect(spanOf(ansiToHtml("\x1b[1;7mx\x1b[0m"), "x")).toBe(`color:${PAGE_BACKGROUND};background:${PAGE_TEXT};font-weight:bold`);
    expect(spanOf(ansiToHtml("\x1b[7;38;5;231mx\x1b[0m"), "x")).toBe(`color:${PAGE_BACKGROUND};background:${WHITE}`);
    const html = ansiToHtml("\x1b[1;7mx\x1b[1;27my\x1b[0m");
    expect(spanOf(html, "x")).toBe(`color:${PAGE_BACKGROUND};background:${PAGE_TEXT};font-weight:bold`);
    expect(spanOf(html, "y")).toBe("font-weight:bold");
  });

  test("(4) a code the page does not know, in a list (ESC[99;1m), is skipped and the bold is read; the rest of a list after it is read too", () => {
    expect(spanOf(ansiToHtml("\x1b[99;1mx\x1b[0m"), "x")).toBe("font-weight:bold");
    expect(spanOf(ansiToHtml("\x1b[3;99;2;38;5;46mx\x1b[0m"), "x")).toBe(`color:${GREEN};opacity:0.6`);
  });

  test("38 and 48 take their arguments with them and are skipped as one unit: the code after the arguments is read", () => {
    expect(spanOf(ansiToHtml("\x1b[38;2;1;2;3;48;5;21;1mx\x1b[0m"), "x")).toBe(`color:rgb(1,2,3);background:${BLUE};font-weight:bold`);
    // inverse: the two swap
    expect(spanOf(ansiToHtml("\x1b[48;2;9;8;7;38;2;1;2;3;7mx\x1b[0m"), "x")).toBe(`color:rgb(9,8,7);background:rgb(1,2,3)`);
  });

  test("39 and 49 put the foreground and the background back to the page's", () => {
    expect(spanOf(ansiToHtml("\x1b[38;5;46;48;5;21;39;49mx\x1b[0m"), "x")).toBe("");
    expect(spanOf(ansiToHtml("\x1b[38;5;46;48;5;21;39mx\x1b[0m"), "x")).toBe(`background:${BLUE}`);
    // inverse on, then 49: the background is the page's again, and inverted that is the colour of the text
    expect(spanOf(ansiToHtml("\x1b[38;5;46;48;5;21;7;49mx\x1b[0m"), "x")).toBe(`color:${PAGE_BACKGROUND};background:${GREEN}`);
  });

  test("(5) the style block of the document is as it was: the page's own colours, font, size — nothing added", () => {
    const doc = ansiLinesToHtmlDocument([]);
    const style = doc.match(/<style>[\s\S]*<\/style>/)![0];
    expect(style).toBe(`<style>
    body {
      background: #282c34;
      color: #abb2bf;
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
  </style>`);
  });
});
