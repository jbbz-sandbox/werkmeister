import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-1314: the dry run must never reach the calls that start or recreate shared containers.
const infraUp = vi.fn();
const connectK8s = vi.fn();
const renderSharedInfra = vi.fn();
vi.mock("werkmeister-core/infra", () => ({ up: infraUp, connectK8s, infraHealth: vi.fn() }));
vi.mock("werkmeister-core/compose_infra", async (orig) => ({
  ...(await orig<object>()),
  renderSharedInfra,
}));
const { ProcError } = await import("werkmeister-core/proc");
const { run } = await import("../connect.js");

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, "log").mockImplementation((s = "") => void out.push(String(s)));
  vi.spyOn(console, "error").mockImplementation((s) => void err.push(String(s)));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

it("prints each container's environment and mounts and starts nothing", async () => {
  renderSharedInfra.mockReturnValue([
    {
      service: "k8s-forwards",
      container: "w9r-k8s-forwards",
      profiles: [],
      environment: { MONGO_USER: "<redacted>", MONGO_PASSWORD: null },
      envFiles: ["/state/extra.env"],
      mounts: [{ source: "/state/forwards", target: "/tmp/forwards", readOnly: true }],
    },
    {
      service: "jaeger",
      container: "w9r-jaeger",
      profiles: ["jaeger"],
      environment: {},
      envFiles: [],
      mounts: [],
    },
  ]);
  await run({ dryRun: true, k8s: false });
  const text = out.join("\n");
  expect(text).toMatch(/From .*\/infra\/compose\/shared-infra\.yml/);
  expect(text).toContain("      MONGO_USER=<redacted>\n      MONGO_PASSWORD (unset)");
  expect(text).toContain("      from /state/extra.env (not read)");
  expect(text).toContain("      /state/forwards -> /tmp/forwards (read-only)");
  expect(text).toContain("(jaeger, only with profile jaeger)");
  expect(text).toContain("Nothing was started or changed.");
  expect(infraUp).not.toHaveBeenCalled();
  expect(connectK8s).not.toHaveBeenCalled();
  expect(process.exitCode).toBeUndefined();
});

it("exits 1 with compose's own message when it can't render", async () => {
  renderSharedInfra.mockImplementation(() => {
    throw new ProcError("Command failed", ["docker"], 1, "", "yaml: line 3: bad\n");
  });
  await run({ dryRun: true });
  expect(err.join("\n")).toContain("yaml: line 3: bad");
  expect(out).toEqual([]);
  expect(process.exitCode).toBe(1);
  expect(infraUp).not.toHaveBeenCalled();
});
