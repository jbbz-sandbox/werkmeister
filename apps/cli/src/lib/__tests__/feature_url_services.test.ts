/**
 * SW-1451: `featureUrl` opens a host of one of the workspace's own services, not
 * the first routed host in the whole registry. `feature open`, the open-feature
 * MCP tool and `openFeatureBrowser` pass the services the workspace runs.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadServices } from "werkmeister-core/config";
import { featureUrl } from "werkmeister-core/feature_routing";
import { type SandboxHome, useSandboxHome } from "./helpers/sandbox_home.js";

let home: SandboxHome;

beforeEach(() => {
  home = useSandboxHome({ fixtures: [] });
  home.writeConfig({
    version: 1,
    ingress: { local_domain: "local.example.test", remote_domain: "remote.example.test" },
  });
  // `backend` sorts first, and has a remote host too: neither may win for a workspace running `frontend`.
  home.write(
    "services.yaml",
    [
      "services:",
      "  backend:",
      "    feature_router:",
      "      remote_upstream: k8s-backend:9052",
      "  frontend:",
      "    feature_router: {}",
      "  worker:",
      "    internal_port: 3000",
      "",
    ].join("\n"),
  );
});
afterEach(() => {
  home.cleanup();
});

describe("featureUrl with the workspace's services (SW-1451)", () => {
  it("opens the local host of a service the workspace runs", () => {
    expect(featureUrl("/orders", ["frontend"], loadServices())).toBe(
      "https://frontend.local.example.test/orders",
    );
  });

  it("takes the first routed one, in the workspace's order", () => {
    expect(featureUrl("/", ["worker", "frontend", "backend"], loadServices())).toBe(
      "https://frontend.local.example.test/",
    );
  });

  it("is null when none of the workspace's services is routed, rather than opening another's host", () => {
    expect(featureUrl("/", ["worker"], loadServices())).toBeNull();
    expect(featureUrl("/", [], loadServices())).toBeNull();
  });

  it("opens the host the branch fragment pins, as `feature up` routes it", () => {
    const registry = loadServices();
    // What workspaceServices gives the callers when the workspace branch's fragment pins a hostname.
    const services = {
      ...registry,
      frontend: { ...registry.frontend, feature_router: { hostname: "frontend.branch.test" } },
    };
    expect(featureUrl("/", ["frontend"], services)).toBe("https://frontend.branch.test/");
  });
});
