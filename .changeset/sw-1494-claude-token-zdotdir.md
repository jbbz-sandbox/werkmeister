---
"werkmeister-core": patch
---

SW-1494: `with-temp-home --claude-token` now unsets the caller's `ZDOTDIR`, so a probe's Bash tool runs its login zsh on the temp HOME's dotfiles and not the real HOME's. `claude-probe --ab` no longer drops `ZDOTDIR` itself.
