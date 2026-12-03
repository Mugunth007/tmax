# RFC-052: The help of tmax after Emacs help with helpful

**Status:** Proposed 2026-11-30; revised 2026-12-04. Not approved. Nothing is implemented.

**The full RFC is the web page:** [RFC-052-help-after-helpful.html](RFC-052-help-after-helpful.html). It is one file with its styles and its pictures inside, and it loads nothing from outside.

This page is only its door.

## What it proposes

It states the gap between the help of tmax and what the helpful package shows in Emacs, row by row, checked against the code and against a private editor: the source of a function, the definition that runs after a change made live, the value of a variable, the references, the special forms and the macros, the docstrings, and the help a program can read.

It proposes a design for that gap. On 2026-12-04 the user took ten decisions on that design (section 11 of the web page): where the key `s` leads, the width of a value and the key `v`, callers and callees, the 33 special forms, who writes the missing docstrings, the two keys of the help buffer, a function redefined live, a function its module does not export, #419, and the order of the phases. Seven phases that are each usable alone, and eleven measures of done. The part on the faces of a page (6.7) is a proposal.

The web page holds six pairs of pictures. Today is real: eleven screens of a private editor at main `eae6a615`, nine of them taken through the daemon with `tmax --capture-html`. Proposed is a mockup: the same window, with the text of the design; its source lines have the colours the editor gives to a T-Lisp file on that main (#415, #416).

## Related

RFC-043, RFC-049, RFC-051, SPEC-113, #180, #401, #404, #405, #419.
