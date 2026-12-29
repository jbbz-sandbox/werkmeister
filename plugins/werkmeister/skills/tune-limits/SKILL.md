---
name: tune-limits
description: Use when someone wants to tune a feature's container limits or a container was OOM-killed - "tune limits", "memory limit too low", "over-provisioned", "/tune-limits". Measures usage, proposes each change, and writes only what the person approves to .werkmeister/services.yaml.
---

# tune-limits

Set each service's `memory_limit`, `memory_reservation` and `cpus` from what its containers really use. Run it from the workspace whose feature is being tuned; `<feature>` below is the `feature:` in that workspace's `.werkmeister/workspace.yml`.

**Write only values the person approved**, each on that service's own entry. No answer, an error or no way to ask: write nothing.

## 1. Collect

`werkmeister machine stats` shows the running containers and the limits Docker applies to them.

Check each of this feature's containers for OOM kills now, before the apply step recreates it and drops the evidence. `stats` leaves out stopped containers, so list them all:

```bash
docker ps -a --filter name=^<feature>-
docker inspect <container> --format='{{.State.OOMKilled}}'
docker exec <container> cat /sys/fs/cgroup/memory.events   # running only; oom_kill also counts a killed child process
docker logs <container> 2>&1 | grep -i "memory\|heap\|oom"
```

Then run both of these in the background, over the same window (15 minutes unless the person says otherwise), and wait for both. `optimize` samples for itself and cannot read what `stats` collected.

```bash
werkmeister machine stats --collect 15
werkmeister machine optimize --collect 15
```

Ask the person to build, test and use the app meanwhile, without cached results: a cached build hides the real peak.

## 2. Read the report

- A service's peak is the highest **Max Mem** and **Max CPU** in either run, across features. Max CPU is a percentage of one core, so 100 % fills `cpus: "1.0"` and half fills `cpus: "2.0"`; divide by `cpus` before comparing.
- Compare the peak with the Limit `werkmeister machine stats` showed, which is what Docker applies. `optimize` compares with the machine registry, which lags an edit until it is merged and synced.
- **RISK** is a memory peak above 85 % of the limit; **OVER-PROVISIONED** is below 20 % of a limit over 256M.
- Leave out shared infra (`w9r-*`) and install containers.

## 3. Propose

For each service, list every key to change with its old value, new value and reason. Round memory up to a multiple of 64M.

| Seen | Proposal |
|---|---|
| OOM kill, `OOMKilled=true` or `oom_kill` above 0 (this row wins over RISK) | raise `memory_limit` to the larger of 1.5 times the peak and 1.5 times the current limit |
| RISK, or OVER-PROVISIONED | set `memory_limit` to 1.5 times the peak |
| CPU peak at 90 % of `cpus` or more, or slow reloads and builds | raise `cpus` to the value `optimize` recommends |
| CPU peak under 30 % of `cpus` | lower `cpus` to the value `optimize` recommends |
| `memory_reservation` below the peak, or more than twice it | the peak plus 15 %, never above the limit after this change |
| "JavaScript heap out of memory" | raise `memory_limit` as for an OOM kill and add `NODE_OPTIONS=--max-old-space-size=X` |
| Container mostly idle | suggest `werkmeister feature drop`; no limit change |

- Do not use the memory value `optimize` prints: it rounds up to coarse steps (2100M prints `2560M`). Its reservation (half the peak) is too low too.
- Never lower a limit for a service the person did not exercise during the window.
- Nothing to change: say so and stop.

## 4. Ask

One single-select `AskUserQuestion` per service, up to four per call: apply these values, or keep the current ones. Each question shows the old values, new values and reasons, and says that applying recreates the container and may stop another idle feature or wait for capacity.

A service with no answer gets no change, and a failed or interrupted call writes nothing from it.

## 5. Apply

No worktree for the service's repo in this workspace: change nothing for it, report the proposal and say it needs a workspace with that repo.

Otherwise edit only the approved keys in that worktree's `.werkmeister/services.yaml`. When the service gets a value from a shared YAML anchor or an archetype, set the key on the service's own entry; changing the shared one changes services nobody approved.

`git diff` must show exactly the approved values; undo anything else. Nothing approved: stop here.

Then apply them:

```bash
werkmeister feature up <feature>
werkmeister feature up <feature> --service <name>    # a service with `profiles: ["on-demand"]` in compose.yml
```

A restart would keep the old `compose.yml`, so use `up`. Exit 75 means there is no capacity yet, so the change is not applied: report that and stop.

## 6. Re-check

```bash
docker inspect <container> --format='{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}}'
```

It must match the approved values. If it doesn't, the service is on-demand and needs `--service`, or `~/.werkmeister/services.local.yaml` overrides it.

Then repeat the collection and the three OOM checks of step 1. An OOM kill goes back to step 3.

## 7. Finish

List the applied and the declined changes. The edit reaches other workspaces once it is committed and merged and `werkmeister registry sync` has run; do not run it yourself.
