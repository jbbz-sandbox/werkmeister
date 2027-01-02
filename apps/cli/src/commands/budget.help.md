## Description

Shows the scheduler's budget and who is using it:

- The memory and CPUs a feature's containers may take in total: `budget:` in `~/.werkmeister/config.yaml`, else the Docker engine's memory less 1 GiB and no CPU limit. A CPU limit is a cap, not use, so the CPU-heavy steps, a setup install and `with-temp-home`, wait on measured host load instead. `budget.cpus` still caps the sum of the CPU limits. A setup whose install stamp is current costs nothing, since it only checks the stamp.
- The host-load ceiling that `with-temp-home`, and a start that runs a setup service, wait under (not on macOS).
- Whether a start that doesn't fit may stop features whose session is idle or waiting on a person (and a person's `feature up` a working autonomous one).
- The **Sessions** running in workspaces labelled `focus`, against `budget.sessions` (default 4; 0 is no limit). A session doesn't count once every PR its workspace needs is open (not a draft) or merged.
- The features holding a slot.
- Each **Running** feature with the CPUs and memory it holds, its session state (idle, waiting on a person, working, a person's workspace) and whether a run is in flight. In flight means a `docker exec` running in its containers, or a paused session. Such a feature is never stopped for room or as idle, unless it waits on a person. Then only a pause, its live gate, or an exec within 5 minutes of its question keeps it.
- The features **Waiting** for room in admission order (gate starts first), each with what it waits to start, what that costs, and how long it has waited.

It reads only: with the host daemon up it asks the daemon for the queue, otherwise it reads `~/.werkmeister/scheduler/` itself. When Docker gives no reply in 5 seconds it says so and shows the rest, with what runs as unavailable (`docker_silent: true` with `--json`).

`budget fits <workspace>` answers whether that workspace's `feature up` would be admitted now. It takes the cost from the workspace's compose services, sized as the scheduler sizes it. The scheduler's own admission then checks that against what runs and what admitted starts have reserved, with the Mac's load under `budget.host_load_mac` and nobody in the waiting queue. A fit reserves that cost in `~/.werkmeister/scheduler/starting.json` for 10 minutes or until its containers run, so a session started on it counts before its first `feature up`. It exits 0 when it fits, 75 when it doesn't yet, and 1 when it never fits the whole budget or Docker can't be read. On 75 it prints what it needs against what is free, the Mac's load and limit when that holds it, and the waiter it is behind. `--wait` re-checks every 30 seconds until it fits, printing the reason again only when it changes. `--json` prints one line per answer.

`budget fits` also exits 75, with `doesn't fit yet: sessions 3 of 3`, while the machine runs as many sessions as `budget.sessions` allows. `--sessions <n>` checks against that number instead. The limit doesn't hold a workspace that already has a live session, isn't labelled `focus` or has every PR open (not a draft) or merged, since starting it adds no counted session.

`budget starts` changes the list of wave sessions the host daemon still has to open. `/next-wave` adds to it, and `budget status` shows it under **Wave starts** (`starts` with `--json`, null when the saved list can't be read). Every 30 seconds the daemon opens at most one session, the first that waits, when fewer sessions run than the limit and `budget fits` would say yes.

- `add <workspace>...` puts workspaces at the end, in the order given. Each must be a folder directly under the workspaces root, labelled `focus`; if one isn't, none is added. One that already has a live session is left out. `--cap <n>` sets the session limit for these workspaces instead of `budget.sessions`. Adding one that failed or wasn't confirmed tries it again.
- `remove <workspace>` takes one off. `clear` empties the list. Neither closes an open session, and both leave alone one that is starting right now.
- `pause` starts nothing more until `resume`.

Sessions open where `add` ran, a VS Code terminal or a Terminal window (`WERKMEISTER_LAUNCHER` forces either), and off macOS in tmux. `budget starts` exits 0 when done, 1 when it refused and changed nothing, and 3 when `add` or `resume` saved the list but no daemon runs, so nothing starts until `werkmeister infra connect`.

## Examples

```sh
werkmeister budget status
werkmeister budget status --json
werkmeister budget fits ~/features/sw-1203-capacity --wait
werkmeister budget starts add sw-1203-capacity sw-1204-limits --cap 3
werkmeister budget starts pause
```
