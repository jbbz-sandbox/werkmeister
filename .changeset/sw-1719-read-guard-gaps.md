---
"werkmeister": patch
---

The hook that stops a workspace session from reading your `~/.werkmeister` now also refuses `rg -u -u` and `rg -.etoken` over a folder above it, `jq` and `yq` on a file in it wherever the file stands as a word of its own, and a heredoc fed to `HOME=<dir> bash` whose path climbs out of `<dir>` into it. It no longer refuses `rg -g.env`, which does not search hidden folders.
