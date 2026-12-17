// SW-1452: werkmeister-context.md's feature URL names the host `feature up` serves.
// `up` derives its routes from the services it is handed (the registry with the
// workspace's branch fragments over it, workspaceServices), so the context file
// must derive its host from that same config, not re-read the registry.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServices } from "../dist/config.js";
import { loadFeatureRouters } from "../dist/feature_routing.js";
import { buildSandboxContextMd } from "../dist/harness/claude/claude_md.js";
import { withSandboxHome } from "./fixtures.mjs";

const SERVICES = `services:
  frontend:
    type: web
    repo: demo-repo
    path: apps/frontend
    port_offset: 1
    feature_router: {}
`;

const CONFIG = "ingress:\n  local_domain: dev.example.test\n";

/** The `**Feature URL:**` host in a rendered context file. */
const featureHost = (md) => md.match(/\*\*Feature URL:\*\* https:\/\/([^/\s]+)\//)?.[1];

test("the context file's host is the one up routes, under a configured local_domain", async () => {
  await withSandboxHome(
    async () => {
      const services = loadServices();
      const md = buildSandboxContextMd("test", 1, 11100, 11119, ["frontend"], services, "/");
      assert.equal(featureHost(md), loadFeatureRouters(services).frontend.hostname);
      assert.equal(featureHost(md), "frontend.dev.example.test");
    },
    { services: SERVICES, config: CONFIG },
  );
});

test("a host the branch fragment pins reaches the context file, as it reaches up", async () => {
  await withSandboxHome(
    async () => {
      const registry = loadServices();
      // What workspaceServices hands both writers when the branch's fragment pins a hostname.
      const services = {
        ...registry,
        frontend: { ...registry.frontend, feature_router: { hostname: "frontend.branch.test" } },
      };
      const md = buildSandboxContextMd("test", 1, 11100, 11119, ["frontend"], services, "/");
      assert.equal(featureHost(md), loadFeatureRouters(services).frontend.hostname);
    },
    { services: SERVICES, config: CONFIG },
  );
});
