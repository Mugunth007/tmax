# SPEC-DBG-SCHEDULER-S1-OWNER: step 1, piece A: the owner of each request

**Status:** The spec of piece A of step 1 of [the design](SPEC-DBG-SCHEDULER-DESIGN.md) (part 4.2), written 2026-11-30. It says only what this piece does. The design is the plan; its part 3.1 (the words) and its part 3.4 (the two entries that are not methods, the identity of each entry, the owner of a request) are what this piece builds. Step 1 lands in two pieces: piece B is the mark of a human or an agent on the frame, with the clients and the flag that declare it (`SPEC-DBG-SCHEDULER-S1-MARK.md`, which lands with piece B).

**Related:** [RFC-043](../rfcs/RFC-043-tlisp-debugger.md) sections 5.5 to 5.7; decision 3 of the design.

## Goal

One pure function says, for every entry of the daemon, who owns it, of which class it is, and what its identity is. The scheduler of step 2 reads that answer at the door; nothing reads it before step 2, and no handler changes.

## What changes

**1. The function** is in `src/editor/runtime/scheduler.ts`, a new file, as the design names it (part 4.1). It gives four things.

- **The owner**, by the one rule of part 3.4 of the design, in its order:
  1. the frame of the request. First the frame it names, when the daemon knows it: a frame that is named and not known is no frame, and nothing else is tried. Else the frame of its connection (the last one it made with `connect-frame`), when the daemon knows it; a frame of a connection that is no longer known counts as none. Else the frame that is active, when there is one. Today the daemon gives the frame of the connection as a named frame to three methods only (`keypress`, `render-state`, `client-event`; `src/server/server.ts:1291-1297`); the function reads it for every request, as the design says;
  2. a request that names another workspace than the one of that frame: the owner is that workspace, with no frame;
  3. a request for which no frame is found: the owner is the workspace it names, or the active one;
  4. every other request: the frame of step 1, with its workspace.
- **The class**, from a table of the 25 methods of the router (`src/server/rpc/router.ts:335-341`), as the table of part 3.4 of the design gives it:

  | Class | The methods | Count |
  |---|---|---|
  | `editor`: it changes the editor for a frame | `keypress`, `eval`, `command`, `query`, `insert`, `open`, `save-file` | 7 |
  | `workspace`: an operation on a workspace | `workspace-list`, `-new`, `-switch`, `-save`, `-load`, `-kill`, `-rename`, `-move-window` | 8 |
  | `published`: it reads a state that was published, or records a fact about a frame | `render-state`, `capture`, `status`, `frames`, `clients`, `client-event` | 6 |
  | `none`: no editor | `ping`, `server-identity`, `shutdown`, `confirmation/mediate` | 4 |

- **The identity**: the origin and the name of the method. `keypress` has the origin `command`. `eval` has the origin `eval`. The other 23 have the origin `rpc` with the name of the method. For the method `command` the name is `command`: the sub-command (`kill-buffer`, `save-buffer`, a read-only one) is not a name of the method.
- **Who queued it**: a human or an agent (decision 3). The request says it in its `clientKind` field; a value that is neither word says nothing, and then the one who queued it is an agent. (When the frame of the connection carries a mark, the function reads it too: that mark is piece B.)

A method the router does not know gets no entry.

**2. The two entries that are not methods** have their entry from the same file: the handshake (`connect-frame`), whose owner is the workspace it asks for, and the cleanup of a connection that goes away, whose owner is the frame that goes away. Each has the class `workspace` and the origin `rpc`, with the name `connect-frame` or `disconnect`. Neither is a method: the router does not know it, and a test says so.

**3. The kind.** `ClientKind` (`human` or `agent`) and its one reader `readClientKind` are in `src/core/contracts/workspace.ts`: a value that is neither word declares nothing.

**4. The evaluation scope** (`src/tlisp/evaluation-scope.ts`) gets the origin `rpc` and a field `method`, the name of the method of a request or of an entry that is not a method.

## What keeps working

Everything a user sees. No handler changes. Nothing changes on the wire.

**A difference of today, which this piece does not close.** The owner of a request that names another workspace is that workspace (part 3.4 of the design). The handlers of today do not all work on it:

| Method | Today, with a workspace named in the frame target | Where |
|---|---|---|
| `open`, `eval`, `insert`, `command` | activate that workspace, and put back the one that was active at the end | `src/server/rpc/handlers/editing.ts:77`, `:80` |
| `keypress` | the same, with a frame and without one | `editing.ts:247`, `:269` |
| `save-file` | does not activate it: it saves from the workspace that is active | `editing.ts:44-57` |
| `query` | does not activate it: it is read-only | `editing.ts:374-382` |
| `render-state`, `capture` | (the class `published`: no slice) read the view of the frame the request names, whatever workspace the request names | `src/server/rpc/handlers/frames.ts:73-91`, `:118-137` |
| any method of the first class but `keypress`, sent by a connection that made a frame | the function goes to the frame of that connection; the handlers of today go to the frame that is active, because the daemon gives the frame of the connection as a named frame to three methods only | `src/server/server.ts:1291-1297` |

The eight operations on a workspace do not read the field `workspaceId` as a frame target. Most of them take it as the name of the workspace they act on, when they give no other name: `workspace-new`, `workspace-switch`, `workspace-kill` and `workspace-load`, through one resolver that reads the key asked for, then `workspace`, then `workspaceId` (`src/server/rpc/handlers/workspaces.ts:34-42`; its calls at `:74`, `:84`, `:110` and `:159`); `workspace-rename`, through the same resolver for its two names (`:139-140`); and `workspace-move-window`, for its target (`:166-169`). `workspace-save` takes `name`, or the workspace that is active (`:102-105`); `workspace-list` takes no name (`:56`). The own parameters of such an operation (the `name` of `workspace-switch`) are what the operation acts on; they are not "a workspace the request names" for the rule of the owner, which reads only the field `workspaceId` of the frame target, as the design does (`server.ts:562-565`). So the owner of `workspace-switch` is the frame of its request, and the handler loads and switches another workspace inside that slice. Of the ten methods of the two other classes, `render-state` and `capture` read a view: that of the frame the request names, or the state of the editor. `client-event` records a fact about a frame (`src/server/rpc/handlers/frames.ts:143-170`); `status`, `frames` and `clients` report a status; and `ping`, `server-identity`, `shutdown` and `confirmation/mediate` read no view. So for `save-file`, `query`, `render-state` and `capture` the owner of the function is not always the state a handler of today works on. The two last take no slice, and the design keeps them as they are (part 3.3: a draw reads the published state). This piece changes no handler. The load of the scheduler (step 2) makes the workspace of the owner active for every request of the first two classes, and that closes the difference: the test that pins it here flips then.

## Completion Criteria

Each one is a test in `test/unit/scheduler-owner.test.ts` (T1 of part 7 of the design), unless it says otherwise.

- **CC1.** The table covers exactly the 25 methods of the router: no method without a class, no name that the router does not know. The counts are 7, 8, 6 and 4. A method the router does not know, and a name from the prototype of an object, get no entry.
- **CC2.** Each method has one identity, as under "What changes" 1: for each of the 25, with one real request of it.
- **CC3.** The owner follows the rule of "What changes" 1, for each of the 25 methods over seven shapes of request: a frame it names; no frame and no frame of a connection (the active one); no frame with the frame of its connection before the active one; another workspace than the one of its frame; a frame that is named and not known; a frame that is named and not known though the connection made one; and no frame and none active. And once for each order of the rule: the frame it names before the frame of its connection; a workspace it names before both; a frame of a connection that is no longer known (the active one, or none).
- **CC4.** For a request that carries no frame of a connection, the frame of the function is the frame the handlers resolve today (`resolveFrameOptional`, `src/server/server.ts:603-607`). For a request whose connection made a frame, the function follows the design and goes to that frame before the active one; the handlers of today do so only where the daemon gave them that frame as a named one.
- **CC5.** The handshake and the cleanup have an owner, a class and an identity, and are not methods.
- **CC6.** The scope carries the origin `rpc` and the name of the method. Its proof is the type checker, not a run: the test names a scope with the origin `rpc` and a method, and a scope with an origin outside the four does not compile. On main the first is a type error. **Both tests of CC6 are pins: their assertions run and pass before the change on purpose**, because a run cannot tell the new origin from the old ones: the storage keeps any object it is given across an `await`.
- **CC7.** The table under "A difference of today" is what the handlers do. A test sends a request that names another workspace to each of the seven methods of the first class through the real handlers, and checks each handler by itself: how many times it activated that workspace (once for five of them, never for two), and that the workspace that was active is back after it. Another sends such a request to `render-state` and `capture`: the owner of the function is the workspace named, and each handler answers with the view of the frame, the same as without the workspace named. **These two tests are pins of today: they pass before the change on purpose.** Their value is that step 2 must flip the first, and keep the second.
- **CC8.** The type checks of the four projects pass. The full unit suite and the sweep end with the known set of failures: they run once, on the final code of the piece, after the grade and before the landing, and their numbers go into the comment on #367. They are not part of the grading.

## Not in this piece

The mark on the frame, the clients and the flag are piece B. The door: `processRequest` does not call the function. The queue and the slice are step 2. The reporting function (`src/editor/error-report.ts`) does not act on the origin `rpc` yet: the first handler that runs under it is in step 2.
