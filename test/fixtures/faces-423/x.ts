import { join } from "node:path";

/** A sample. */
export function greet(name: string, times = 1): string {
  const parts: string[] = [];
  for (let i = 0; i < times; i++) {
    parts.push(`hello ${name} // not a comment`);
  }
  return parts.join("\n");
}

export const N = 0x1f + 12.5e3;
