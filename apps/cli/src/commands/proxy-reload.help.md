## Description

Reads all active slot assignments, regenerates `~/.werkmeister/infra/proxy/Caddyfile`, and reloads (or starts) Caddy. Useful after manual config changes or if the proxy gets out of sync.
If Docker gives no answer, or Caddy rejects the config, it says so and exits 1. With no answer the existing routes stay as they are: rerun it once Docker answers.
Warns about routed hostnames that do not resolve to 127.0.0.1 on this machine and prints the `/etc/hosts` line to add.
