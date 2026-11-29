/**
 * The CRLF case is the one a test can pin: five of the six former copies
 * returned "demo\r" for it, and this suite fails if anyone simplifies
 * `split(/\r?\n/)` back to `split("\n")`.
 *
 * The other fix — stat-and-catch instead of existsSync-then-stat — is a race
 * and is not reproducible here. The symlink case below only pins the weaker
 * property that an unstattable .env reads as absent; `existsSync` short-circuits
 * on a dangling link, so it would have passed against the old code too.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findDotenv, loadDotenv } from "../dotenv.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dotenv-")));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("loadDotenv", () => {
  it("finds the nearest .env by walking up", () => {
    const deep = path.join(tmp, "a", "b");
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(tmp, ".env"), "FEATURE=outer\n");
    fs.writeFileSync(path.join(tmp, "a", ".env"), "FEATURE=inner\n");

    expect(loadDotenv(deep)["FEATURE"]).toBe("inner");
  });

  it("returns {} when no .env exists anywhere above", () => {
    // Walks to the filesystem root; the assertion is that it terminates and
    // reports nothing rather than throwing.
    expect(loadDotenv(tmp)).toEqual({});
  });

  it("strips the \\r from a CRLF file", () => {
    fs.writeFileSync(path.join(tmp, ".env"), "FEATURE=demo\r\nSLOT=3\r\n");

    // The pre-collapse copies returned "demo\r" here, which matches no slot.
    expect(loadDotenv(tmp)).toEqual({ FEATURE: "demo", SLOT: "3" });
  });

  it("skips blanks, comments and lines with no '='", () => {
    fs.writeFileSync(path.join(tmp, ".env"), "\n# a comment\nNOEQUALS\nFEATURE=demo\n");

    expect(loadDotenv(tmp)).toEqual({ FEATURE: "demo" });
  });

  it("keeps '=' inside a value", () => {
    fs.writeFileSync(path.join(tmp, ".env"), "DATABASE_URL=postgres://u:p@h/db?x=1\n");

    expect(loadDotenv(tmp)["DATABASE_URL"]).toBe("postgres://u:p@h/db?x=1");
  });

  // SW-1257: bare `feature up|restart|stop` are pre-approved; an agent-written .env below the workspace root
  // must not pick their FEATURE.
  describe("inside a workspace", () => {
    let home: string | undefined;
    let ws: string;
    beforeEach(() => {
      home = process.env.HOME;
      process.env.HOME = tmp;
      ws = path.join(tmp, "workspace", "own");
      fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
      fs.writeFileSync(path.join(ws, ".env"), "FEATURE=own\n");
    });
    afterEach(() => {
      process.env.HOME = home;
    });

    it.each(["other", "infra"])("ignores a nested .env naming %s", (name) => {
      const nested = path.join(ws, "repo", "x");
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, ".env"), `FEATURE=${name}\n`);

      expect(loadDotenv(nested)["FEATURE"]).toBe("own");
      expect(findDotenv(nested)).toBe(path.join(ws, ".env"));
    });

    it("steps over a code worktree's own .werkmeister/ and .env", () => {
      const repo = path.join(ws, "repo");
      fs.mkdirSync(path.join(repo, ".werkmeister"), { recursive: true });
      fs.writeFileSync(path.join(repo, ".env"), "FEATURE=other\n");

      expect(loadDotenv(repo)["FEATURE"]).toBe("own");
    });

    it("reads nothing when the workspace root has no .env", () => {
      fs.rmSync(path.join(ws, ".env"));
      const nested = path.join(ws, "repo");
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, ".env"), "FEATURE=other\n");

      expect(loadDotenv(nested)).toEqual({});
    });
  });

  it("treats an unstattable .env as absent instead of throwing", () => {
    fs.symlinkSync(path.join(tmp, "gone"), path.join(tmp, ".env"));

    expect(() => loadDotenv(tmp)).not.toThrow();
    expect(loadDotenv(tmp)).toEqual({});
  });
});
