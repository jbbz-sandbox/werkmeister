---
"werkmeister": patch
---

`internal branch-cli feature up` without `--service` no longer writes the shared Caddyfile, reloads or starts Caddy, or restarts an unhealthy `w9r-k8s-forwards` with the branch's code; it names `werkmeister infra proxy-reload` and `werkmeister infra connect --k8s` instead. `branch-cli` also refuses `infra`, another workspace's feature and any `feature up` or `feature stop` option but `--dev` and `--service`.
