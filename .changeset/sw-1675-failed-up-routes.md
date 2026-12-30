---
"werkmeister": patch
---

SW-1675: when `werkmeister feature up`, with or without `--service`, or a queued start fails to start its containers, it now refreshes the proxy routes before it exits. A container of that workspace that you then start by hand is reachable on its URL. If the refresh fails, or Caddy is stopped, a warning names `werkmeister infra proxy-reload`.
