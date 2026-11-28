/** @file mx-handler.ts Generic minibuffer key router. */

import type { EditorDispatchPort } from "./editor-dispatch-port.ts";
import { isTextKey } from "./text-key.ts";

/**
 * Route one normalized key into the Lisp-owned minibuffer state machine.
 */
export async function handleMxMode(editor: EditorDispatchPort, key: string, normalizedKey: string): Promise<void> {
  // #381: a key of text is routed as it is (an emoji too); a command key by its name.
  const routedKey = isTextKey(key, normalizedKey) ? key : normalizedKey;
  const escaped = editor.escapeKeyForTLisp(routedKey);
  await editor.executeCommandAsync(`(minibuffer-dispatch-key "${escaped}")`);
}
