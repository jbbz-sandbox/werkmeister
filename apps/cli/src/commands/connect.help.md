## Description

**`--k8s`** starts or checks only the containerized k8s port-forwards. Starts the `k8s-forwards` Docker container (part of `apps/cli/infra/compose/shared-infra.yml`), which runs one `kubectl port-forward` process per entry in the generated forwards table, all inside a single container. If the container is already healthy, the command says so and does nothing.

The container runs on the `werkmeister-shared` Docker network and is accessible to other containers via the DNS name `k8s-forwards`. Port-forward processes inside the container auto-restart if they disconnect, managed by the container's entrypoint script.

```
=== k8s Connect ===

[info] Attempting to start/restart k8s-forwards container...
[ok]   k8s port-forwards started
```

When no repo that is on for this machine declares a k8s forward, it says so and starts nothing.

If the forwards can't be started, it prints `Failed to start k8s port-forwards.` and points at Docker and your kubeconfig. `werkmeister infra status` lists each forward and whether it is alive.

Without `--k8s`, it starts all shared infrastructure, waits up to 90 seconds for it to settle, then prints a health summary (`caddy`, `k8s-forwards` and any opted-in tools), the issue-tracker check, and the developer-tool links:

```
=== Werkmeister Connect ===

--- Health Summary ---

  caddy                          healthy
  k8s-forwards                   healthy

  All 2 services healthy
```

When no repo that is on declares a k8s forward, `k8s-forwards` is not started, and a container left from before is removed.

**`--dry-run`** prints the environment and mounts each shared container would get, and starts, recreates and writes nothing under `~/.werkmeister/infra`. It only runs `docker compose config`. Containers behind a profile are listed too, whether or not the profile is on. A value taken from your shell, `secrets.env` or `infra.baseline` reads `<redacted>`, or `/<redacted>` when it is an absolute path; only `PATH`, `DOCKER_CONFIG` and the home, state and certificate folders are shown. A value written in the compose file under a secret-looking name is masked too. A variable that is set nowhere reads `(unset)`, as does any other `COMPOSE_` or `DOCKER_` one, and no `env_file` is read. It exits 1 when the files can't be rendered, use `include:`, or take a port, a number or a relative mount path from a masked value. It can't be combined with `--k8s`.

To check a branch's change to `apps/cli/infra/compose/shared-infra.yml` before it merges, build the branch and run `internal branch-cli infra connect --dry-run` (as `werkmeister` or `w9r`) from its workspace. It renders the branch's own file.
