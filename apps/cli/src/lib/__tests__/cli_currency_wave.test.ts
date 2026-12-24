// SW-1261: mid-wave, `issue start` read every CLI as stale once main moved, though the rules
// forbid rebuilding until the next wave. The wave's recorded start commit is the bar instead.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkCliCurrent, readWaveCommit, waveFile } from "../cli_currency.js";

const WAVE = "abc1234def5678";
/** Linked on main, 49 commits behind origin/main; *hasWave* answers `merge-base --is-ancestor <wave> HEAD`. */
const run = (hasWave: boolean) => (cmd: string[]) => {
  const [sub, , ref] = cmd.slice(3);
  const ok = (stdout = "") => ({ status: 0, stdout });
  if (sub === "rev-parse") return ok("main\n");
  if (sub === "ls-remote") return ok(`${"b".repeat(40)}\trefs/heads/main\n`);
  if (sub === "cat-file") return ok();
  if (sub === "rev-list") return ok("49\n");
  if (sub === "merge-base") return { status: ref === WAVE && hasWave ? 0 : 1, stdout: "" };
  return { status: 1, stdout: "" }; // log: not version-only
};

describe("checkCliCurrent with a recorded wave", () => {
  it("a CLI containing the wave's start commit is current, with main ahead", () => {
    const r = checkCliCurrent({ cliDir: "/r", wave: WAVE, run: run(true) });
    expect(r.current).toBe(true);
    expect(r.text).toMatch(/contains this wave's start commit abc1234def56.*49 commits ahead/);
    expect(r.text).not.toMatch(/behind origin\/main/);
  });

  it("a CLI older than the wave's start commit is stale, with the fix", () => {
    const r = checkCliCurrent({ cliDir: "/r", wave: WAVE, run: run(false) });
    expect(r.current).toBe(false);
    // SW-1228: mid-wave, a rebuild only; --pull would sync, restart the daemon and move the wave.
    expect(r.text).toMatch(
      /older than this wave's start commit abc1234def56\. Fix: git -C \S+ pull --ff-only origin main && WERKMEISTER_REPO=\S+ bash \S+check\.sh --fix$/,
    );
  });

  it("no recorded wave keeps the origin/main check", () => {
    const r = checkCliCurrent({ cliDir: "/r", wave: null, run: run(true) });
    expect(r.current).toBe(false);
    expect(r.text).toMatch(/49 commits behind origin\/main/);
  });
});

describe("readWaveCommit", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads wave.json beside the temp home's config.yaml, and ignores a missing or malformed one", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "wave-home-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(home, ".werkmeister", "config.yaml"));
    try {
      // sandboxHome(), where check.sh --pull writes it (SW-1293).
      expect(waveFile()).toBe(path.join(home, ".werkmeister", "wave.json"));
      expect(readWaveCommit()).toBeNull();
      fs.mkdirSync(path.dirname(waveFile()), { recursive: true });
      fs.writeFileSync(waveFile(), JSON.stringify({ commit: WAVE, at: "2026-11-28T00:00:00Z" }));
      expect(readWaveCommit()).toBe(WAVE);
      // Never handed to git as an option or a revision expression.
      fs.writeFileSync(waveFile(), JSON.stringify({ commit: "--upload-pack=x" }));
      expect(readWaveCommit()).toBeNull();
      fs.writeFileSync(waveFile(), "{");
      expect(readWaveCommit()).toBeNull();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

// SW-1293: wave.json stayed until the next --pull, so a ticket started after the wave ended was
// still checked against the old wave commit, not origin/main.
describe("checkCliCurrent once the wave has ended", () => {
  it("no open focus workspace: the check is against origin/main, and says the wave ended", () => {
    const r = checkCliCurrent({ cliDir: "/r", wave: WAVE, waveOpen: false, run: run(true) });
    expect(r.current).toBe(false);
    expect(r.text).toMatch(
      /49 commits behind origin\/main \(wave abc1234def56 has ended: no open `focus` workspace\)\. Fix:/,
    );
  });

  it("while the wave runs, its start commit is still the bar", () => {
    const r = checkCliCurrent({ cliDir: "/r", wave: WAVE, waveOpen: true, run: run(true) });
    expect(r.current).toBe(true);
    expect(r.text).toMatch(/contains this wave's start commit abc1234def56/);
  });
});
