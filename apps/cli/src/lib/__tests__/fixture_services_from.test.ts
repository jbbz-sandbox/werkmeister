/** SW-747: `--services-from` builds the registry from a fragment's current rows, so none are copied by hand. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import YAML from "yaml";

import { run } from "../../commands/fixture.js";
import { servicesFrom } from "../fixture_fragment.js";
import { parse } from "../fixture_parse.js";

const FRAGMENT = `services:
  api: &base
    path: packages/api
    type: api
    archetype: node-tool
    test: pnpm test
    validate: curl it
    internal_port: 4000
    volumes: [data:/data]
  web:
    <<: *base
    path: apps/web
  setup-only:
    type: cli
`;

let wt: string;
beforeAll(() => {
  wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-from-")));
  fs.writeFileSync(path.join(wt, "services.yaml"), FRAGMENT);
});
afterAll(() => fs.rmSync(wt, { recursive: true, force: true }));

const refused = async (argv: string[]) => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await run(argv, wt);
    expect(process.exitCode).toBe(2);
    return String(error.mock.calls[0]?.[0]);
  } finally {
    error.mockRestore();
    process.exitCode = 0;
  }
};

it("copies only the exercise rows of the named services, as repo app, a merge key's included", () => {
  const row = { type: "api", test: "pnpm test", validate: "curl it", internal_port: 4000 };
  expect(YAML.parse(servicesFrom(FRAGMENT, ["api", "web"]))).toEqual({
    services: {
      api: { repo: "app", path: "packages/api", ...row },
      web: { repo: "app", path: "apps/web", ...row },
    },
    repos: {
      app: {
        services: ["api", "web"],
        path_mappings: { "packages/api": "api", "apps/web": "web" },
      },
    },
  });
});

it("reads the file at each run and takes the services after it", () => {
  const read = () => {
    const r = parse(["--services-from", "services.yaml", "api,web", "status"], wt);
    return r.opts?.servicesFrom;
  };
  expect(read()).toEqual({ fragment: FRAGMENT, names: ["api", "web"] });
  const edited = FRAGMENT.replace("pnpm test", "pnpm test:fast");
  fs.writeFileSync(path.join(wt, "services.yaml"), edited);
  expect(read()).toEqual({ fragment: edited, names: ["api", "web"] });
});

it("refuses a service the fragment lacks or has no path for, --services beside it, and a file out of reach", async () => {
  const from = ["--services-from", "services.yaml"];
  expect(await refused([...from, "nope,setup-only", "status"])).toBe(
    '--services-from: no service "nope", "setup-only" with a path in that file; it has api, web, setup-only',
  );
  expect(await refused([...from, "toString", "status"])).toMatch(/no service "toString"/);
  expect(await refused([...from, "api", "--services", "services.yaml", "status"])).toBe(
    "--services-from replaces --services",
  );
  expect(await refused(["--services-from", "/etc/hosts", "api", "status"])).toMatch(
    /^--services-from: .*\/etc\/hosts /,
  );
});
