/** #231: merge transient goggles flash spans over base (syntax) spans.
 * Shared by the capture-frame render path and the TUI client so the merge
 * logic (and its no-truncation guarantee) exists exactly once. */
import type { HighlightSpan, SpansByLine } from "../core/contracts/editor.ts";

/** Merge to max(base, flash) length — truncating to the flash's length would
 * drop syntax spans on every line below the flash region for its TTL. */
export function mergeFlashSpans(
  base: HighlightSpan[][] | undefined,
  flash: HighlightSpan[][] | undefined,
): HighlightSpan[][] | undefined {
  if (!flash) return base;
  const b = base ?? [];
  const len = Math.max(b.length, flash.length);
  const out: HighlightSpan[][] = [];
  for (let i = 0; i < len; i++) {
    out.push([...(b[i] ?? []), ...(flash[i] ?? [])]);
  }
  return out;
}

/** SPEC-423: merge the spans UNDER the base spans: the spans of the faces (under the tokens and the
 * flash), or the tokens of the lines a buffer declares in a language (under the tokens of its
 * file, so that on every cell where both have one the token of the file is drawn). A row
 * styles a cell with the first span that holds it (`applyHighlights` sorts by the start), so a
 * wide face would hide the tokens inside it. Each span under is cut around the cells a base span
 * styles: what is under is drawn on the cells nothing else styles. The base is an array by line;
 * `under` has a key for each line that has a span only, and a line of it beyond the base makes
 * the result longer. The base is copied line by line, by the lines that have a span (never by
 * walking to its last index): the base may be the result of a merge whose lines with a span are
 * far down a buffer, and a copy that walked to its last index would cost the lines before them at
 * every frame (SPEC-423). With no span under, the base is returned as it is. */
export function mergeUnderSpans(
  base: HighlightSpan[][] | undefined,
  under: SpansByLine | undefined,
): HighlightSpan[][] | undefined {
  if (!under) return base;
  const out: HighlightSpan[][] = [];
  for (const lineText of Object.keys(base ?? {})) out[Number(lineText)] = base![Number(lineText) as keyof typeof base]!;
  for (const lineText of Object.keys(under)) {
    const i = Number(lineText);
    const taken = [...(out[i] ?? [])].map((s) => [s.start, s.end] as [number, number]).sort((x, y) => x[0] - y[0]);
    const pieces: HighlightSpan[] = [];
    for (const span of under[i] ?? []) {
      let from = span.start;
      for (const [start, end] of taken) {
        if (end <= from || start >= span.end) continue;
        if (start > from) pieces.push({ ...span, start: from, end: start });
        from = Math.max(from, end);
        if (from >= span.end) break;
      }
      if (from < span.end) pieces.push({ ...span, start: from });
    }
    out[i] = [...(out[i] ?? []), ...pieces];
  }
  return out;
}
