---
"werkmeister": patch
"werkmeister-core": patch
---

`with-fixture-workspace --engine` points the fixture's `DOCKER_HOST` at a fake Docker Engine that shows the feature's services running on slot 1 and takes `pause`/`unpause`, so `workspace init --no-build --then feature pause demo` gets past `Nothing to pause` to pause's hooks check; its calls print as `--- engine calls`. A `--workspace` file that sets `harness` is still refused, and the message now names `workspace init --harness <h>`, the way to get a non-claude fixture (SW-1290).
