---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1483: `.werkmeister/bin/claude-probe` grades a permission check itself. A clean run prints `denials: 0`, not `denied: none`, so `^denied:` matches only a real denial. `--expect allowed|denied` prints PASS or FAIL and exits 1 on a mismatch or a probe error. `--ab <a.json> <b.json> <cases>` runs each `<expect-a> <expect-b> <command>` line under both settings files with stub `werkmeister` and `w9r` first on PATH, writes temp-HOME login dotfiles so a login shell keeps them first, refuses to run unless it does, and counts allowed only when the stub ran. A workspace gets the new copy when `werkmeister workspace init` next writes its scripts (generator: `packages/werkmeister-core/src/temp_home.ts`, `CLAUDE_PROBE_SCRIPT`).
