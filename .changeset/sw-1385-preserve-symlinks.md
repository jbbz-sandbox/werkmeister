---
"werkmeister": patch
---

`werkmeister pr gate` starts service containers again. Its `start` rows failed with `Cannot find module 'docker-modem'`: inside the gate, Node's module loader resolved dockerode to its pnpm link path, where its dependencies aren't found. dockerode now loads from its real path, which also covers a CLI run with `NODE_PRESERVE_SYMLINKS=1` or `--preserve-symlinks` (SW-1385).
