# SPEC-399 — An Alt chord can be typed from a terminal (#399)

## Goal

From a real terminal, and from a program that drives the editor through
one, an Alt chord reaches the editor as the key its keymap knows. Today
`M-:` sent as Escape then `:` opens the vim command line, because the
decoder of the terminal's input (`src/frontend/render/input.ts`) makes no
Alt key. Every binding on an Alt key is unreachable from a keyboard:
`M-:` (eval-expression), `M-y`, `M-c`, `M-u`, `M-l`, `M-;`, and in the
minibuffer `M-p`, `M-n` and `M-A`.

## The decision of the user (K6, 2026-11-30)

> Escape followed by a key in the SAME piece of input is one Alt key (that
> is how a terminal sends an Alt chord). A lone Escape stays Escape and acts
> at once, with no delay and no window. Two keys sent apart are Escape, then
> the key.

A **piece** is what the client reads from the terminal in one read. One
write to the terminal is usually one read, but it is not always one: a
terminal, tmux, or a client that was busy can join two writes into one
read, or cut one into two. The rule is about the read.

## What was there

- The editor already names the key. `normalizeKey` (`src/editor/editor.ts`)
  makes `M-<byte>` of any key that is an Escape and one or more bytes. The
  socket path sends the key by its name (`<M-:>`), so the binding worked
  from `tmaxclient` and never from a keyboard.
- The decoder had no time rule and no pending state for an Escape: a lone
  Escape was the Escape key at once. It kept ONE state between two pieces:
  the start of a sequence of its table (`ESC [` and more) waits for the rest
  of its bytes.
- The single-process editor (`bun run start`, `src/core/terminal.ts`) has
  its own decoder. It made an Alt key of an Escape and any byte read
  together from its first version. It is not changed here.

## The rule

In one piece of input, at an Escape, in this order:

1. **A sequence the table knows is that key.** The table: the arrows, Home
   and End, PageUp and PageDown, Delete, the Ctrl and Shift arrows, F1 to
   F12. So `ESC O P` is F1, not `M-O` and `P`.
2. **An Escape and a printable byte of ASCII are ONE key**, the Alt chord.
   The key is the two bytes; the editor names it `M-<byte>`. One byte is
   left out: `[`, which opens every sequence of the table.
3. **The start of a sequence that is no key by itself waits** for the rest
   of its bytes, as before (`ESC [`, `ESC [ 1 ;`).
4. **Every other byte after an Escape is a key of its own**: the Escape
   comes out first, then the byte. A control byte, another Escape, and the
   first byte of a longer code.
5. **An Escape that is alone in its piece is the Escape key, at once.**
   Two keys sent apart are two keys.

There is no number to give: there is no window.

### What follows, said plainly

- **Alt and `[` cannot be told from the start of a sequence** (a terminal
  sends `ESC [` for both). It stays what it was. No keymap binds `M-[`.
- **Alt and `O` is now `M-O`.** Before, `ESC O` alone was held as the start
  of F1 to F4, and the key did not arrive until the next piece came. F1 to
  F4 in one piece are still the function keys (rule 1). Their bytes in two
  pieces are two keys (rule 5): `M-O`, then the letter.
- **Alt with a key that is not printable** (an arrow, a function key) comes
  as a sequence with a modifier (`ESC [ 1 ; 3 A`) that is not in the table.
  It is what it was: the Escape, then its bytes. It is not a key of the
  editor.

## The matrix

One piece of input, typed in each mode. "Nothing" means: no change in the
buffer, and the status line says the key is unbound.

| The piece | The keys the decoder makes | normal mode | insert mode | visual mode |
|---|---|---|---|---|
| Escape and `:` | one key, `M-:` | eval-expression opens: the minibuffer `Eval: ` | **stays in insert**; `:` is not typed; nothing | stays in visual; nothing |
| Escape and `u` | one key, `M-u` | `upcase-word` | `upcase-word`; insert mode is NOT left, this is NOT undo | nothing |
| Escape and `;` | one key, `M-;` | `comment-dwim` | nothing; insert mode is not left | `comment-dwim` |
| Escape and another printable key (`x`, `A`, `0`, the space…; not `[`) | one key, `M-x`… | nothing | nothing; the key is not typed | nothing |
| Escape alone | the Escape key | stays in normal | leaves insert mode | leaves visual mode |
| Escape, then an arrow key (`ESC ESC [ A`) | the Escape key, then `Up` | the cursor moves up | leaves insert mode, then the cursor moves up | leaves visual mode, then the cursor moves up |
| Escape, then a Ctrl key (`ESC 0x01`) | the Escape key, then `C-a` | `C-a` of normal mode | leaves insert mode, then `C-a` of normal mode | leaves visual mode, then `C-a` of normal mode |
| Escape, then a function key (`ESC ESC O P`) | the Escape key, then `F1` | the Escape, then F1 | leaves insert mode, then F1 | leaves visual mode, then F1 |
| Escape, then Escape | the Escape key, twice | nothing more | leaves insert mode | leaves visual mode |

The rows with an arrow key, a Ctrl key, F1 and a second Escape are the same
in the three modes for one reason: the Escape comes first and acts alone,
and the key after it is a key of normal mode. The row with F1 is checked at
the decoder only (F1 opens the help reader, which has its own tests); every
other row is checked in the editor too.

**The modes the matrix does not show.**

- In the command line, a chord that has no binding there is not typed: the
  line keeps its text, and the status line says the key is unbound
  (`Unbound key in command mode: M-:`). A chord that has one runs it.
- In M-x, a chord that has no binding there does nothing: the prompt and
  its text stay, and the status line keeps its text. `M-p` and `M-n` are
  bound there and walk the history.
- In replace mode, a chord replaces no character and does not leave; the
  status line says the key is unbound.
- In terminal mode (`M-x shell`) every Alt key goes to the shell as its two
  bytes, Escape and the byte — bound in a keymap or not: the shell decides
  what the key means there. Before this change that mode received nothing.
- A lone Escape leaves the command line, M-x and replace mode. In terminal
  mode it is a key like any other: it goes to the shell, and the mode
  stays. `C-\` is what leaves terminal mode.

A binding on an Alt key runs from the bytes in every mode that has one: in
a major mode, in the command line, in visual mode, in insert mode.

**What a real Escape followed quickly by a key does.** If the two land in
one piece, it is the Alt key (the rows with a printable key): in insert and
visual mode the mode is not left and the key is not typed. If they land in
two pieces, it is Escape, then the key: the mode is left, and the key is
the vim key of normal mode (`:` opens the command line). Which one happens
is decided by the terminal and by how fast the keys come; the editor has
no time rule. A person who presses Escape, waits for the mode line to
change and then types the next key gets two keys: the first has been read before the
second is written. Which of the two happens is decided by what the client
reads, never by a clock in the editor.

Seen and not changed: in insert mode an arrow key alone is unbound
(`Unbound key in insert mode: Up`); `M-x` is not bound in any mode (the
way to M-x is `SPC ;`).

## Completion criteria

- [ ] C1. In one piece of input, an Escape and a printable byte of ASCII
      (`[` excepted, and after a sequence of the table) are one key, and
      the editor runs the binding of `M-<byte>`. **The
      proof on the real path:** the TUI client in a pseudo-terminal reads
      `ESC :` in one write; eval-expression opens (the minibuffer `Eval: `,
      the mode line `--M-X--`) and the command line does not.
- [ ] C2. A lone Escape is the Escape key at once, in every mode: it leaves
      insert mode and visual mode, and it stays in normal mode. The client
      that reads a lone Escape shows normal mode before the next key.
- [ ] C3. Two keys sent apart are two keys: from the real client, Escape in
      one write and `:` in the next open the command line.
- [ ] C4. Every sequence of the table is still that key and never an Alt
      key; F1 to F4 in one piece are the function keys. The sequences that
      are not in the table (S-TAB, Alt and an arrow, a mouse, a paste) are
      still what they were.
- [ ] C5. `[` after an Escape never makes a chord. The start of a sequence
      still waits for its bytes, as before: a sequence of the table that
      comes in two pieces, where the first holds more than the lone
      Escape, is that key when the rest comes. Cut right after the Escape
      it is two keys (K6, as C3 says); for the six keys that begin with
      `ESC O`, cut after the `O`, it is `M-O` and the letter.
- [ ] C6. Escape and `O` is `M-O`, at once.
- [ ] C7. The test runs, before the grader does: each of the 256 byte
      values after an Escape, in one piece and in two pieces; every
      sequence of the table whole and at every cut, with what each cut
      gives under K6; every cell of the matrix in the three modes; and each
      mode and each layer a key can reach (the command line, M-x, replace,
      terminal mode, a major mode, a key that waits for the next one, the
      Steep frontend). And so that no chosen example matters: a second
      implementation of the rule, written in the test from this spec, is
      compared with the decoder on
      - every piece of length 1 to 4 over thirteen bytes the rule branches
        on — 13 + 13² + 13³ + 13⁴ pieces: Escape, `[`, `O`, `A`, `:`, `;`,
        `a`, `b`, `c`, Enter, Backspace, a control byte, `é`;
      - each of those cut in two pieces at every place — 13² + 2 × 13³ +
        3 × 13⁴ cuts — each call compared, with what waits;
      - every sequence of the table with each of those bytes and with a
        chord before and after it, and every two sequences of the table:
        whole, and cut at every place.
      That is a bounded proof. It does not cover a piece longer than four
      of those bytes, or a byte outside the thirteen, beyond the rows named
      before it.
- [ ] C8. Typecheck is clean in the four projects; the tests of the input
      layer and of the key handling pass; the full unit suite and the
      tmax-use sweep give the known set.

## Out of scope

The decoder of the single-process editor; keys for Alt and an arrow; the
bindings that are not on an Alt key. Not run, only read: the two branches
of the client that compare a key to the lone Escape (the daemon gone, the
reconnecting banner) — a chord is two bytes and is neither `q` nor that
Escape, so it is swallowed there, as any other key.
