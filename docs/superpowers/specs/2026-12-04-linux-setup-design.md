# Linux support in `machine setup` — design

Status: approved · 2026-12-04

## Intent

`werkmeister machine setup` should leave a Linux machine as ready as a Mac. Two steps are
macOS-only today (walkthrough notes §6, §11):

- **Telepresence.** Setup offers Homebrew. Without it, setup prints a download hint for
  `telepresence-darwin-arm64` into `/opt/homebrew/bin`. That is the wrong OS and a missing folder
  on Linux, and the wrong chip on Intel Macs.
- **Host daemon.** On macOS a launchd agent keeps the daemon up: it starts at login and restarts
  after a crash. On Linux the daemon is a PID-file process that only `infra connect` starts. If it
  crashes, the VS Code extension and SessionEnd auto-stop fail with DAEMON_DOWN until the next
  `infra connect`.

## Goals

- Telepresence installs on Linux without Homebrew and without sudo.
- The download hint names the right OS and chip everywhere.
- On Linux, a systemd user unit keeps the daemon up, the same way launchd does on macOS.

## Non-goals

- `pr watch` on Linux: it stays on crontab, which already works.
- Windows.
- Avoiding Telepresence's root daemon on Linux. `telepresence connect` asks for sudo the first
  time; setup says so.

## Anti-goals

- Two daemons on one port: a PID-file start while systemd owns the daemon, or the reverse.
- A setup test that writes a real unit file, or runs a real `systemctl` or download.

## Approaches

There was one sensible way. A per-user systemd unit is what Linux desktops and servers use to
keep a per-user process alive. Crontab `@reboot` has no crash restart, and a system unit would
need root. The direct download from Telepresence's GitHub releases is upstream's documented Linux
install, and the Linux brew is rarely present.

## Design

### Telepresence (`telepresence.ts`, `machine_setup.ts`)

- Release asset: `telepresence-<darwin|linux>-<amd64|arm64>`, from `process.platform` and
  `process.arch` (`x64` gives `amd64`). Any other platform or arch has no asset: the
  step reports it, optional and not failed.
- macOS keeps brew. Without brew, macOS prints the hint for its own chip.
- Linux downloads the asset to `~/.local/bin/telepresence` (creating the folder), makes it
  executable, then verifies the version exactly as the brew path does. If `~/.local/bin` is not
  on PATH, the step says so, with the line to add.
- The setup question names the method ("via Homebrew" or "download to ~/.local/bin").
- On Linux, the step's success line notes that `telepresence connect` asks for sudo the first
  time.

### Daemon (`machine_setup.ts`, `web_servers.ts`, `commands/daemon.ts`, `setup.ts`)

- The unit file is `~/.config/systemd/user/werkmeister-daemon.service`. It holds the same
  process the plist describes: node plus the entry, the working dir, `PATH`, `PORT`, `HOST`, and
  output appended to the same log file. It sets `Restart=on-failure` and
  `WantedBy=default.target`.
- Install: write the unit, run `systemctl --user daemon-reload`, then
  `systemctl --user enable --now werkmeister-daemon`. An unchanged unit that is already active is
  left alone. A changed unit is restarted. As on macOS, the PID-file server is stopped before
  the first install.
- Available: `systemctl --user show-environment` exits 0. Otherwise the step keeps today's Linux
  line (`infra connect` starts the daemon) and adds the reason (no user systemd).
- Ownership: `launchdOwns` becomes "a service manager owns the daemon", true when the plist
  exists on macOS or the unit exists on Linux. Start, stop and restart go through
  `systemctl --user start|stop|restart` there, as they go through `launchctl kickstart` on
  macOS.
- `daemon status|install|uninstall|restart` and their help text name launchd or systemd by
  platform. Uninstall runs `disable --now`, removes the unit and reloads.
- Setup section 11 offers the agent on macOS and the unit on Linux, with the same default (yes).
- `--check` reports the unit as installed, stale or not installed. It also reports when the
  unit is installed but nothing answers, as macOS does.
- Optional, as on macOS: the daemon step never fails setup.

### Tests

The platform, arch, home, runner (`systemctl`, `curl`) and the serving probe are all injectable,
as the launchd code already does. Tests use them, so no test touches the real home or system.

## Left to the builder

File layout (a small `daemon_service.ts` for the shared launchd/systemd seam is fine), names,
help wording, and how downloads are fetched (`curl`, which the hint already uses, or `fetch`).
