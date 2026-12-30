---
"werkmeister": patch
---

The shell edit guard and the `~/.werkmeister` read guard catch rare shell forms that got past them. The edit guard now refuses `xargs -0I {} …`, `xargs cp` with both paths piped in, and `sed -i` on a variable changed later in a loop or through `eval`. The read guard now refuses `/usr/bin/env cat …`, `grep -etoken <file>`, a Grep, `grep -r` or `rg --hidden` over a folder above `~/.werkmeister`, a brace list that steps out of the standards folder, and a read after `pushd` then `popd`. Harmless forms they refused now pass: one `cp` after `pushd "$(mktemp -d)"`, `mktemp -d | xargs -I{} cp -r src {}`, `command -v cp mv rsync`, here-string text for a lone `cat`, `grep`, `rg` or `jq`, a heredoc of plain reads fed to `HOME=/tmp/x bash`, and `rg --color never <pattern>`.
