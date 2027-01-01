## Description

The host daemon is the werkmeister MCP server on port 3002 (`overrides.mcp_port`). The VS Code extension, the SessionEnd stop and the scheduler reach it over HTTP. Once it is installed, launchd keeps it up on macOS and a systemd user unit (`~/.config/systemd/user/werkmeister-daemon.service`) on Linux. Elsewhere, or on a Linux machine without a user systemd (WSL with systemd off, a container), `werkmeister infra connect` starts it with a PID file.

- `status` says whether it is serving, which build it loaded (`stale (loaded <x>, on disk <y>)` after a rebuild or upgrade), and whether the launchd agent or systemd unit is installed and current.
- `install` writes or refreshes the launchd agent or systemd unit: the same step `werkmeister machine setup` offers.
- `uninstall` removes the agent or unit and stops its copy; `infra connect` starts it again.
- `restart` restarts it, through launchd or systemd when one owns it.
- `ahp-url` prints the address that lets VS Code's Agents window, or another Agent Host Protocol client, list the relayed sessions and follow them, read-only. The address contains a token kept in `~/.werkmeister/ahp-token`, made on first use. Anyone who has the address can read those conversations. `--new-token` replaces the token, and clients using the old one are cut off within 30 seconds.

Under launchd or systemd the daemon restarts itself on a new build: once its entry changes and no call or queued feature is in flight, it exits and the service manager starts it on the new code. A PID-file daemon only reports `stale`; run `restart`. The CLI warns once per run when it reaches a daemon on another build.

Claude Code and Claude Desktop sessions reach it through `werkmeister internal mcp`, a stdio proxy, so a running session gets the new build's tools without a `/mcp` reconnect. Only a change to the proxy itself needs a reconnect or a session restart; the release notes say when.

## Examples

```sh
werkmeister daemon status
werkmeister daemon install
werkmeister daemon ahp-url
```
