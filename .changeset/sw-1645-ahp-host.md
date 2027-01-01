---
"werkmeister": minor
"werkmeister-core": minor
---

Follow relayed agent sessions in VS Code's Agents window, read-only. Run `werkmeister daemon ahp-url` and paste the address it prints into "Sessions: Add WebSocket Host...". The window lists each session that runs through `werkmeister internal acp` in a workspace, with its branch and pull requests, and shows its conversation live. The address holds a token that only reads these conversations; `--new-token` replaces it. Restart an editor session that was already running, so that the end of its turns shows.

Reading a workspace's pull requests now refuses a `pr-*.md` that is a pipe or is larger than 256 KB, which could hang the daemon. Like any other malformed PR file, it keeps its workspace at `working` until it is fixed.
