---
"werkmeister": patch
---

`werkmeister machine setup` now works on Linux. It installs Telepresence by downloading the release for your system and chip to `~/.local/bin`, with no Homebrew or sudo needed. It also installs a systemd user unit (`~/.config/systemd/user/werkmeister-daemon.service`) that keeps the host daemon running: the unit starts the daemon at login, restarts it after a crash and when a new build lands, and `daemon status|install|uninstall|restart` work with it. A Linux machine without a user systemd keeps the `infra connect` start. On an Intel Mac, the manual Telepresence install line now names the right build.
