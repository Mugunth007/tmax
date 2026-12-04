/** #231: merge transient goggles flash spans over base (syntax) spans.
 * Shared by the capture-frame render path and the TUI client so the merge
 * logic (and its no-truncation guarantee) exists exactly once. */
import type { FaceSpans, HighlightSpan } from "../core/contracts/editor.ts";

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

/** SPEC-423: merge the spans of the faces UNDER the base spans (the tokens and the flash). A row
 * styles a cell with the first span that holds it (`applyHighlights` sorts by the start), so a
 * wide face would hide the tokens inside it. Each span under is cut around the cells a base span
 * styles: what is under is drawn on the cells nothing else styles. The base is an array by line;
 * `under` has a key for each line that has a span only, and a line of it beyond the base makes
 * the result longer. With no span under, the base is returned as it is. */
export function mergeUnderSpans(
  base: HighlightSpan[][] | undefined,
  under: FaceSpans | undefined,
): HighlightSpan[][] | undefined {
  if (!under) return base;
  const out: HighlightSpan[][] = [...(base ?? [])];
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
