# Linux support in `machine setup` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Linux, `werkmeister machine setup` installs Telepresence without Homebrew, and a systemd user unit keeps the host daemon running, as launchd does on macOS.

**Architecture:** `telepresence.ts` gains pure helpers that pick the release asset and install method by platform and arch. `syncTelepresence` uses them. `machine_setup.ts`'s daemon step gains a systemd branch beside the launchd one. `web_servers.ts`'s "launchd owns the daemon" check becomes "a service manager owns the daemon", so PID-file start, stop and restart defer to `launchctl` or `systemctl --user`.

**Tech Stack:** TypeScript (Node ≥22, ESM). Core tests use node:test against `dist`, so run `corepack pnpm --filter werkmeister-core build` first. CLI tests use vitest. Lint with biome.

**Spec:** `docs/superpowers/specs/2026-12-04-linux-setup-design.md`

## Global Constraints

- Release asset name: `telepresence-<darwin|linux>-<amd64|arm64>`. `process.arch` `x64` maps to `amd64`, `arm64` to `arm64`; any other platform or arch has no asset.
- Download URL: `https://github.com/telepresenceio/telepresence/releases/latest/download/<asset>`.
- Linux install target: `~/.local/bin/telepresence`, with no sudo. macOS keeps `brew` (`BREW_FORMULA` unchanged).
- Unit path: `~/.config/systemd/user/werkmeister-daemon.service`. Unit name: `werkmeister-daemon`.
- The unit sets `Restart=on-failure` and `WantedBy=default.target`. It carries the same node, entry, working dir, `PATH`, `PORT`, `HOST` and log file as the plist.
- User systemd counts as available when `systemctl --user show-environment` exits 0.
- The Telepresence and daemon steps are optional (`optional: true` on failure). Neither ever fails setup.
- No test writes to the real home or runs a real `systemctl`, `launchctl`, `curl` or `brew`. Everything goes through the injected `runner`, `home`, `platform` and `arch`. `sharedProxySkipReason()` guards systemd exactly as it guards launchd (SW-1054, SW-946).
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **`~/.local/bin` is not on PATH** (common on a fresh Debian or Ubuntu): the download succeeds, but `telepresence version` still fails. Expected: the step names the folder and the `export PATH=…` line, instead of saying "not on PATH" with no fix. Test in Task 1.
2. **A Linux machine without user systemd** (WSL without systemd, a container): `show-environment` fails. Expected: the step falls back to `infra connect` and says why, and it never writes a unit. Test in Task 2.
3. **A unit installed under an old build path** (after a checkout move): Expected: `--check` reports it stale, and setup rewrites it, reloads and restarts. Test in Task 2.
4. **`infra connect` while systemd owns the daemon:** Expected: no PID-file copy is started on the same port. `start` runs `systemctl --user start` only when nothing serves. Test in Task 3.
5. **An unsupported arch (e.g. `ia32`) or platform (`win32`):** Expected: the step reports "no release for <platform>/<arch>" as optional, and runs no download. Test in Task 1.

---

### Task 1: Telepresence install by platform and arch

**Files:**
- Modify: `packages/werkmeister-core/src/telepresence.ts`. Replace the `DOWNLOAD_HINT` and `INSTALL_HINT` constants with the functions below. `BREW_FORMULA` stays.
- Modify: `packages/werkmeister-core/src/machine_setup.ts`, `syncTelepresence` (about line 2068) and its import block (about line 93).
- Modify: `apps/cli/src/commands/setup.ts`. Section 6 prompt (about line 329) and the header comment at line 17.
- Test: `apps/cli/src/lib/__tests__/setup_steps.test.ts`, `describe("syncTelepresence")`.

**Interfaces:**
- Produces, in `telepresence.ts`:
  - `releaseAsset(platform: NodeJS.Platform, arch: string): string | null`
  - `downloadUrl(asset: string): string`
  - `installTarget(platform: NodeJS.Platform, home: string): string`: `/opt/homebrew/bin/telepresence` on darwin+arm64, `/usr/local/bin/telepresence` on darwin+x64, and `<home>/.local/bin/telepresence` on Linux. The hint uses it.
  - `downloadHint(platform, arch, home): string`: the `curl -fL <url> -o <target> && chmod +x <target>` line, or `no Telepresence release for <platform>/<arch>`.
  - `installHint(platform, arch, home): string`: on darwin it is `brew install <BREW_FORMULA>` plus the download hint; elsewhere it is the download hint only.
  - `installMethod(platform): "brew" | "download"`: `"brew"` on darwin only.
- `syncTelepresence(runner, checkOnly, options: { install?: boolean; platform?: NodeJS.Platform; arch?: string; home?: string })`. The new options default to `process.platform`, `process.arch` and `os.homedir()`.

- [ ] **Step 1: Write the failing tests** (in `describe("syncTelepresence")`; the existing tests keep passing and run as darwin):

```ts
it("names the asset for the OS and chip", () => {
  expect(releaseAsset("linux", "x64")).toBe("telepresence-linux-amd64");
  expect(releaseAsset("darwin", "arm64")).toBe("telepresence-darwin-arm64");
  expect(releaseAsset("darwin", "x64")).toBe("telepresence-darwin-amd64");
  expect(releaseAsset("win32", "x64")).toBeNull();
  expect(releaseAsset("linux", "ia32")).toBeNull();
});

it("on Linux downloads to ~/.local/bin without brew, then verifies", () => {
  // runner: `telepresence version` → 127 until curl ran, then "OSS Client: v2.31.0";
  // `curl …` → creates the -o file in the temp home and returns 0; `brew` → never called.
  const steps = syncTelepresence(runner, false, { install: true, platform: "linux", arch: "x64", home });
  expect(calls.some((c) => c[0] === "brew")).toBe(false);
  expect(calls).toContainEqual(["curl", "-fL", downloadUrl("telepresence-linux-amd64"), "-o", path.join(home, ".local/bin/telepresence")]);
  expect(fs.statSync(path.join(home, ".local/bin/telepresence")).mode & 0o111).not.toBe(0);
  expect(steps[0].ok).toBe(true);
  expect(steps[0].detail).toContain("2.31.0");
  expect(steps[0].detail).toContain("sudo"); // telepresence connect asks for sudo the first time
});

it("on Linux, when ~/.local/bin is not on PATH, names the export line", () => {
  // curl succeeds but `telepresence version` stays 127
  expect(steps[0].ok).toBe(false);
  expect(steps[0].optional).toBe(true);
  expect(steps[0].detail).toContain(`export PATH="$HOME/.local/bin:$PATH"`);
});

it("a failed download is optional and names the manual command", () => {
  // curl → [22, "404"]
  expect(steps[0].ok).toBe(false);
  expect(steps[0].optional).toBe(true);
  expect(steps[0].detail).toContain("curl -fL");
});

it("an unsupported platform or arch runs no download", () => {
  const steps = syncTelepresence(runner, false, { install: true, platform: "linux", arch: "ia32", home });
  expect(calls.some((c) => c[0] === "curl")).toBe(false);
  expect(steps[0].detail).toContain("no Telepresence release for linux/ia32");
});

it("an Intel Mac without brew gets the amd64 hint", () => {
  // brew --version → 127
  expect(steps[0].detail).toContain("telepresence-darwin-amd64");
  expect(steps[0].detail).toContain("/usr/local/bin/telepresence");
});
```

- [ ] **Step 2: Run them to see them fail.** Command: `cd apps/cli && corepack pnpm vitest run src/lib/__tests__/setup_steps.test.ts -t syncTelepresence`. Expected: FAIL (no such exports, no Linux branch).

- [ ] **Step 3: Implement.**
  - Add the helpers in `telepresence.ts`.
  - In `syncTelepresence`, when `installMethod(platform) === "download"`: create the target's folder, run `curl` with the argv shown in the test through `runner`, then `fs.chmodSync(target, 0o755)`, then verify with the same `probe()` and `MIN_VERSION` check as the brew path.
  - The darwin path is unchanged, except that every `DOWNLOAD_HINT` and `INSTALL_HINT` use becomes the matching function call.
  - In `setup.ts`, the section 6 prompt names the method: "via Homebrew" on darwin, or "by download to ~/.local/bin" elsewhere.

- [ ] **Step 4: Rebuild core, then run the tests.** Command: `corepack pnpm --filter werkmeister-core build && cd apps/cli && corepack pnpm vitest run src/lib/__tests__/setup_steps.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit.** Message: `feat(setup): install Telepresence on Linux by download to ~/.local/bin; hints match the OS and chip`.

---

### Task 2: systemd user unit for the daemon

**Files:**
- Modify: `packages/werkmeister-core/src/web_servers.ts`. Add constants next to `DAEMON_LABEL` and `daemonPlistPath`.
- Modify: `packages/werkmeister-core/src/machine_setup.ts`: `resolveDaemonAgent`, `syncDaemonAgent`, `uninstallDaemonAgent` (about lines 1803–1940).
- Test: `packages/werkmeister-core/test/daemon-agent.test.mjs`.

**Interfaces:**
- Produces, in `web_servers.ts`:
  - `DAEMON_UNIT = "werkmeister-daemon"`
  - `daemonUnitPath(home = os.homedir()): string`, which returns `<home>/.config/systemd/user/werkmeister-daemon.service`.
- Produces, in `machine_setup.ts`: `daemonUnit(opts: DaemonAgentOptions = {}): string | null`. It returns null when the entry is not built, as `daemonPlist` does.
- `syncDaemonAgent` and `uninstallDaemonAgent` keep their signatures. On `platform: "linux"` they use systemd. Other non-darwin platforms keep today's `infra connect` line.

- [ ] **Step 1: Write the failing tests.** Use `opts({ platform: "linux" })`. Calls are recorded through the runner. The existing test "off macOS the step only points at `werkmeister infra connect`" becomes the no-user-systemd case below.

```js
test("the unit keeps the daemon up with the node, entry, PATH, port, bind and log baked in", () => {
  const unit = daemonUnit(opts({ platform: "linux" }));
  for (const want of [
    "ExecStart=/opt/node/bin/node dist/main.js",
    "WorkingDirectory=/opt/werkmeister/apps/werkmeister-mcp",
    "Environment=PATH=/usr/local/bin:/usr/bin",
    "Environment=PORT=3002",
    `Environment=HOST=${MCP.env.HOST}`,
    `StandardOutput=append:${path.join(home, "daemon.log")}`,
    `StandardError=append:${path.join(home, "daemon.log")}`,
    "Restart=on-failure",
    "WantedBy=default.target",
  ]) assert.ok(unit.includes(want), want);
});

test("on Linux, setup installs it once: stops the PID-file server, writes the unit, enables it", async () => {
  const [step] = await syncDaemonAgent(false, true, opts({ platform: "linux" }));
  assert.equal(step.ok, true);
  assert.equal(stopped, 1);
  assert.ok(fs.existsSync(daemonUnitPath(home)));
  assert.deepEqual(calls, [
    "systemctl --user show-environment",
    "systemctl --user daemon-reload",
    "systemctl --user enable --now werkmeister-daemon",
  ]);
  // Second run, unit unchanged and `is-active` → 0: no reload, no restart.
  calls = [];
  const [again] = await syncDaemonAgent(false, true, opts({ platform: "linux" }));
  assert.match(again.detail, /up to date/);
  assert.ok(!calls.some((c) => /daemon-reload|restart|enable/.test(c)));
});

test("a stale unit is rewritten, reloaded and restarted; --check calls it stale first", async () => {
  // write a unit with another entry, then:
  const [check] = await syncDaemonAgent(true, false, opts({ platform: "linux" }));
  assert.equal(check.ok, false);
  assert.match(check.detail, /stale/);
  const [step] = await syncDaemonAgent(false, true, opts({ platform: "linux" }));
  assert.ok(calls.includes("systemctl --user daemon-reload"));
  assert.ok(calls.includes("systemctl --user restart werkmeister-daemon"));
  assert.match(step.detail, /installed/);
});

test("without user systemd it falls back to infra connect, says why, and writes nothing", async () => {
  const [step] = await syncDaemonAgent(false, true, opts({
    platform: "linux",
    runner: (argv) => { calls.push(argv.join(" ")); return argv.includes("show-environment") ? [1, "Failed to connect to bus"] : [0, ""]; },
  }));
  assert.equal(step.ok, true);
  assert.match(step.detail, /no user systemd/);
  assert.match(step.detail, /werkmeister infra connect/);
  assert.equal(fs.existsSync(daemonUnitPath(home)), false);
});

test("--check on an installed unit says whether the daemon answers (SW-614)", async () => { /* serving: async () => false → ok false, detail names `werkmeister daemon restart` */ });

test("daemon uninstall on Linux disables the unit, removes it and reloads; again, says none is installed", async () => {
  // after an install:
  assert.match(uninstallDaemonAgent(opts({ platform: "linux" })).detail, /removed systemd unit/);
  assert.ok(calls.includes("systemctl --user disable --now werkmeister-daemon"));
  assert.equal(fs.existsSync(daemonUnitPath(home)), false);
  assert.match(uninstallDaemonAgent(opts({ platform: "linux" })).detail, /no systemd unit installed/);
});
```

  Also extend the existing SW-1054 loop: under each env, a `platform: "linux"` install and uninstall also say `skipped`, write no unit and record no calls.

- [ ] **Step 2: Run them to see them fail.** Command: `corepack pnpm --filter werkmeister-core build && node --test packages/werkmeister-core/test/daemon-agent.test.mjs`. Expected: FAIL (`daemonUnit` is not exported).

- [ ] **Step 3: Implement.**
  - `resolveDaemonAgent` gains `linux` and `unit` (the unit path).
  - In `syncDaemonAgent`, the order is the same as on darwin:
    1. Check the entry is built.
    2. Report-only on check, or when not asked to install.
    3. Apply the skip reason.
    4. Probe `show-environment`.
    5. Stop the PID server before the first install.
    6. Write the unit when it changed.
    7. Run `daemon-reload`.
    8. Run `enable --now` on the first install, `restart` when the unit changed, and nothing when it is unchanged and `is-active` exits 0.
  - Report-only also probes `show-environment`, so `--check` on a machine without user systemd keeps today's `infra connect` line, plus the reason.
  - Success detail: `installed: systemd unit <path>, logs → <log>`, or `up to date: …`. These match the launchd wording.

- [ ] **Step 4: Run the tests to see them pass.** Use the same command as step 2. Expected: PASS. The darwin tests are unchanged and still pass.

- [ ] **Step 5: Commit.** Message: `feat(daemon): on Linux, machine setup keeps the daemon up with a systemd user unit`.

---

### Task 3: A service manager owns the daemon; commands, setup and docs

**Files:**
- Modify: `packages/werkmeister-core/src/web_servers.ts`. Change `launchdOwns` and `kickstart`, plus the `start` and `stop` branches (about lines 115–131, 447–452 and 575–578).
- Modify: `apps/cli/src/commands/setup.ts`, section 11 (about lines 436–447). It is offered on darwin and linux.
- Modify: `apps/cli/src/commands/daemon.ts`, its doc comment and status comments.
- Modify: `apps/cli/src/main.ts`, the daemon subcommand descriptions (about lines 1380–1383).
- Modify: `apps/cli/src/commands/daemon.help.md`, plus the docs that describe the daemon agent: `grep -ln "launchd" docs/*.md README.md`. Update only the daemon passages. `pr watch` stays launchd/crontab. Regenerate `docs/cli-reference.md` with the repo's docs script (`corepack pnpm docs:check` names it).
- Create: `.changeset/linux-setup.md` (patch for `werkmeister`).
- Test: `packages/werkmeister-core/test/daemon-agent.test.mjs`.

**Interfaces:**
- Consumes: `DAEMON_UNIT` and `daemonUnitPath` (Task 2), `DAEMON_LABEL` and `daemonPlistPath`.
- Produces, in `web_servers.ts`: `daemonOwner(app: WebApp, platform: NodeJS.Platform = process.platform, home: string = os.homedir()): "launchd" | "systemd" | null`. It returns `"launchd"` when `app === MCP`, the platform is darwin and the plist exists. It returns `"systemd"` when `app === MCP`, the platform is linux and the unit exists. Otherwise it returns null. It replaces `launchdOwns`.

- [ ] **Step 1: Write the failing tests:**

```js
test("daemonOwner: the plist on macOS, the unit on Linux, nothing otherwise", () => {
  assert.equal(daemonOwner(MCP, "linux", home), null);
  fs.mkdirSync(path.dirname(daemonUnitPath(home)), { recursive: true });
  fs.writeFileSync(daemonUnitPath(home), "[Unit]\n");
  assert.equal(daemonOwner(MCP, "linux", home), "systemd");
  assert.equal(daemonOwner(MCP, "darwin", home), null); // a unit means nothing on macOS
  assert.equal(daemonOwner(DASHBOARD, "linux", home), null);
});

test("once systemd owns the daemon, a PID-file stop leaves it running", {
  skip: process.platform !== "linux",
}, async () => {
  fs.mkdirSync(path.dirname(daemonUnitPath(home)), { recursive: true });
  fs.writeFileSync(daemonUnitPath(home), "[Unit]\n");
  assert.equal(await stop(MCP), false);
});
```

- [ ] **Step 2: Run them to see them fail.** Command: `corepack pnpm --filter werkmeister-core build && node --test packages/werkmeister-core/test/daemon-agent.test.mjs`. Expected: FAIL (`daemonOwner` is not exported).

- [ ] **Step 3: Implement.**
  - `daemonOwner` replaces `launchdOwns` everywhere.
  - `kickstart(app, restart)` becomes `serviceStart(app, owner, restart)`. For launchd it runs today's `launchctl kickstart [-k]`. For systemd it runs `systemctl --user <restart|start> werkmeister-daemon`. Both use the same 15 s timeout, and the error and success messages name the owner.
  - The `start` and `stop` messages say "under launchd" or "under systemd".
  - Setup section 11:
    - It runs on darwin and linux.
    - Heading: `11. Host daemon`.
    - The info line names launchd or "a systemd user unit".
    - Prompt: `Install the launchd agent?` or `Install the systemd user unit?`, with the default yes.
  - In `main.ts`, write the subcommand descriptions for both service managers, e.g. `Install or refresh the launchd agent (macOS) or systemd user unit (Linux)`.
  - The changeset says that on Linux, `machine setup` now downloads Telepresence to `~/.local/bin` and installs a systemd user unit that keeps the daemon running.

- [ ] **Step 4: Verify.**
  - Command: `node --test packages/werkmeister-core/test/daemon-agent.test.mjs`. Expected: PASS.
  - Command: `cd apps/cli && corepack pnpm vitest run src/lib/__tests__/setup_steps.test.ts`. Expected: PASS.
  - Command: `corepack pnpm biome check . && corepack pnpm docs:check && corepack pnpm name:check`. Expected: clean.

- [ ] **Step 5: Commit.** Message: `feat(daemon): systemd owns the daemon on Linux as launchd does on macOS; setup, help and docs`.
