# Run several at once

## Adding a service mid-development

If you started with just `frontend` but now need `backend` running locally:

```bash
# Check what's currently running
werkmeister feature services my-feature

# Add backend to `services` in .werkmeister/workspace.yml, then
werkmeister workspace init
werkmeister feature up my-feature

# Verify
werkmeister feature services my-feature
```

## Running multiple features simultaneously

Features are isolated from each other, so start each one with `werkmeister feature up`:

```bash
werkmeister feature up my-feature    # Gets slot 1
werkmeister feature up other-feature    # Gets slot 2
werkmeister feature up third-feature    # Gets slot 3

# Check all features
werkmeister feature status

# Switch between features in the browser via the feature selector UI
# Or use different browser profiles, each with a different X-Feature cookie
#
# Easiest: open a dedicated, isolated window per feature with the cookie
# already set and the window tagged [feature] in its title + a corner badge:
werkmeister feature open my-feature
werkmeister feature open other-feature --path /categories/crm
```

## Limiting how many sessions run

An agent session uses this machine's memory and CPU before its first `feature up`. `budget.sessions` in `~/.werkmeister/config.yaml` is the most that run at once, 4 when it isn't set:

```yaml
budget:
  sessions: 3
```

`/next-wave` waits at the limit, and ▶ Start work warns but still starts. `werkmeister budget status` shows `Sessions: 2 of 3`. [Docker resources](../docker-resource-optimization.md#default-budget) says which sessions count.
