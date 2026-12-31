---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1712: a proxy refresh while Docker isn't answering no longer writes a Caddyfile and `features.json` with no workspace routes, which took every workspace's URL down. `feature up`, `feature down`, `feature drop`, `infra up`, `machine clean --all` and `infra proxy-reload` now leave both files as they were, say the routes were not refreshed, and name `werkmeister infra proxy-reload`. `infra proxy-reload` exits 1 when it could not refresh the routes or Caddy rejected the config; it exited 0 before.
