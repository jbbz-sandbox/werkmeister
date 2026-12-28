# Container manager

Workspaces run in the OCI container manager you already use; Werkmeister drives it and doesn't replace it.

## What works

Any OCI container manager with Docker Compose v2: Docker Engine, OrbStack, Docker Desktop or another. Werkmeister talks to it through `docker compose`, on whichever Docker context is active. There is nothing to configure.

`werkmeister machine setup` checks that it is installed and running.

## What Werkmeister adds

- **A stack per workspace.** Each feature gets its own Compose project and network. Its containers are named `<feature>-<service>`, so you can find them in the tools you already use.
- **Ports that don't clash.** Each running feature holds a slot with its own 20 ports. There are 12 slots by default.
- **A budget.** A start that doesn't fit the memory and CPUs you allow waits in a queue instead of slowing everything down.
- **Limits per service.** Each service's memory limit comes from its repo's `services.yaml`.

## See and tune it

```bash
werkmeister feature status      # what runs, and in which slot
werkmeister machine stats       # what each container uses
werkmeister machine optimize    # suggested limits
```

Change the engine's own settings, such as the memory its VM gets, in the container manager itself.

## Related

- [Resource and container management](../concepts.md)
- [Docker resources](../docker-resource-optimization.md)
- [Run several at once](../tasks/several-at-once.md)
