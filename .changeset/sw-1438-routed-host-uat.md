---
"werkmeister": patch
"werkmeister-core": patch
---

The implement, exercise and refactor stage contracts now send person-run browser checks to the routed host, `https://<service>.<local domain>/`, with the workspace's `X-Feature` cookie (set by `open-feature` with an explicit `url:` or by the `/__werkmeister` selector), and allow the container's `localhost:<port>` only as a deviation recorded in `exercise.md` with its reason (SW-1438).
