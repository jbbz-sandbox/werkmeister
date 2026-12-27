// SW-1602: a service that lacks a secret, in a run where another service's container stopped under its row:
// the first one's rows said "waiting on capacity" and asked for a rerun, though waiting can't bring a secret.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, deps, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const SECRET = "Missing required secret(s) in /h/secrets.env: LIB_TOKEN";

/** A gate over api and lib: api's container stops while its test row runs, lib's start throws *error*. */
async function gateWith(error) {
  const ws = icmWorkspace();
  try {
    const d = deps(
      [
        [/diff --name-only/, { stdout: "apps/api/x.ts\npackages/lib/x.ts\n" }],
        [/^docker exec feat-api sh -c npm test -w api/, { code: 1 }],
        [
          /^docker inspect .*State\.Status.* feat-api$/,
          { stdout: "exited 2026-12-27T00:00:00Z\n" },
        ],
      ],
      {
        services: {
          ...REGISTRY.services,
          lib: { ...REGISTRY.services.lib, type: "api", test: "npm test -w lib" },
        },
      },
    );
    const run = d.run;
    d.run = async (bin, args, ...rest) =>
      bin === "docker" && args[0] === "ps"
        ? { code: 0, stdout: "feat-api\trunning\n", stderr: "" }
        : run(bin, args, ...rest);
    d.startService = async (_ws, _feature, service) => {
      if (service === "lib") throw error;
    };
    const g = await gate(ws, d);
    return { g, row: (name) => g.checks.find((c) => c.name === name) };
  } finally {
    clean(ws);
  }
}

test("gate: a service without its secret says so on its own rows, not that it waits on capacity (SW-1602)", async () => {
  const { g, row } = await gateWith(
    Object.assign(new Error(`${SECRET}\n       Run \`werkmeister machine setup\``), {
      code: "MISSING_SECRETS",
    }),
  );
  assert.match(row("test api")?.detail, /stopped while this row ran/, JSON.stringify(g.checks));
  for (const name of ["test lib", "baseline lib"]) {
    assert.equal(
      row(name)?.detail,
      `not run: its container could not start: ${SECRET} (see the start row)`,
    );
    assert.equal(row(name).retry, undefined, name);
  }
  assert.equal(g.retry, undefined, "a missing secret is no rerun");
});

test("gate: a service whose own start waited for capacity still says so and is a rerun (SW-1602)", async () => {
  const { g, row } = await gateWith(
    Object.assign(new Error("No capacity to start lib for 'feat' after 30 min"), {
      code: "NO_CAPACITY",
    }),
  );
  for (const name of ["test lib", "baseline lib"]) {
    assert.match(row(name)?.detail, /^not run: waiting on capacity/, JSON.stringify(g.checks));
    assert.equal(row(name).retry, true, name);
  }
});
