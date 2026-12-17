/**
 * Ingress hostname derivation — the single list behind the Caddy site blocks,
 * the certificate SANs and /etc/hosts.
 *
 * The invariant worth protecting: a service that declares `feature_router:`
 * gets a hostname whether or not it spells one out, and an explicit hostname
 * always wins. Before this, every host was restated per service AND in
 * bin/generate-certs.sh, so the two could disagree silently.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cookieDomain } from "werkmeister-core/browser";
import { loadServices } from "werkmeister-core/config";
import { featureUrl, ingressHostnames, loadFeatureRouters } from "werkmeister-core/feature_routing";
import { INGRESS_DEFAULTS, loadIngress } from "werkmeister-core/global_config";
import { type SandboxHome, useSandboxHome } from "./helpers/sandbox_home.js";

let home: SandboxHome;

const CUSTOM_DOMAINS = {
  version: 1,
  ingress: { local_domain: "local.example.test", remote_domain: "remote.example.test" },
};

beforeEach(() => {
  home = useSandboxHome({ fixtures: [] });
});
afterEach(() => {
  home.cleanup();
});

describe("loadIngress", () => {
  it("falls back to the built-in domains when no config exists", () => {
    expect(loadIngress()).toEqual(INGRESS_DEFAULTS);
    // SW-93: off sandbox.com, which belongs to someone else.
    expect(INGRESS_DEFAULTS.local_domain).toBe("local.werkmeister.io");
    expect(INGRESS_DEFAULTS.remote_domain).toBe("remote.werkmeister.io");
  });

  it("keeps a machine's configured domains: the new defaults never move one", () => {
    home.writeConfig({
      version: 1,
      ingress: { local_domain: "local.sandbox.com", remote_domain: "remote.sandbox.com" },
    });
    expect(loadIngress()).toMatchObject({
      local_domain: "local.sandbox.com",
      remote_domain: "remote.sandbox.com",
    });
  });

  it("fills in only the keys the config omits", () => {
    home.writeConfig({ version: 1, ingress: { local_domain: "dev.internal" } });
    const ingress = loadIngress();
    expect(ingress.local_domain).toBe("dev.internal");
    expect(ingress.remote_domain).toBe(INGRESS_DEFAULTS.remote_domain);
  });

  it("expands a `~` in certs_dir so docker compose gets a real path", () => {
    home.writeConfig({ version: 1, ingress: { certs_dir: "~/certs" } });
    expect(loadIngress().certs_dir).not.toContain("~");
    expect(loadIngress().certs_dir.endsWith("/certs")).toBe(true);
  });
});

describe("cookieDomain", () => {
  it("covers every host under the configured local domain, defaulting with it", () => {
    expect(cookieDomain()).toBe(".local.werkmeister.io");
    home.writeConfig(CUSTOM_DOMAINS);
    expect(cookieDomain()).toBe(".local.example.test");
  });
});

describe("loadFeatureRouters", () => {
  it("derives both hostnames from the configured base domains", () => {
    home.writeConfig(CUSTOM_DOMAINS);
    home.write(
      "services.yaml",
      "services:\n" +
        "  web:\n" +
        "    feature_router:\n" +
        "      remote_upstream: web.default.svc.cluster.local:8080\n",
    );
    expect(loadFeatureRouters().web).toMatchObject({
      hostname: "web.local.example.test",
      remoteHostname: "web.remote.example.test",
      remoteUpstream: "web.default.svc.cluster.local:8080",
    });
  });

  it("lets an explicit hostname override the derived one", () => {
    home.writeConfig(CUSTOM_DOMAINS);
    home.write(
      "services.yaml",
      "services:\n" +
        "  web:\n" +
        "    feature_router:\n" +
        "      hostname: vanity.elsewhere.test\n",
    );
    expect(loadFeatureRouters().web.hostname).toBe("vanity.elsewhere.test");
  });

  it("omits the remote host for a service with no cluster upstream", () => {
    home.writeConfig(CUSTOM_DOMAINS);
    home.write("services.yaml", "services:\n  web:\n    feature_router: {}\n");
    const web = loadFeatureRouters().web;
    expect(web.hostname).toBe("web.local.example.test");
    // No remote_upstream -> a remote hostname would resolve to nothing.
    expect(web.remoteHostname).toBeUndefined();
  });

  it("ignores services that never opt into routing", () => {
    home.write("services.yaml", "services:\n  worker:\n    internal_port: 3000\n");
    expect(loadFeatureRouters()).toEqual({});
  });
});

describe("ingressHostnames", () => {
  it("returns every routed host, sorted and deduped", () => {
    home.writeConfig(CUSTOM_DOMAINS);
    home.write(
      "services.yaml",
      "services:\n" +
        "  web:\n" +
        "    feature_router:\n" +
        "      remote_upstream: web:8080\n" +
        "  api:\n" +
        "    feature_router: {}\n",
    );
    expect(ingressHostnames()).toEqual([
      "api.local.example.test",
      "web.local.example.test",
      "web.remote.example.test",
    ]);
  });

  it("is empty when nothing is routed — a machine with no ingress needs no cert", () => {
    home.write("services.yaml", "services:\n  worker:\n    internal_port: 3000\n");
    expect(ingressHostnames()).toEqual([]);
  });
});

// `sandbox open` and the MCP server's open-feature tool both resolve their
// start URL through this, so the two land on the same page. It used to live in
// `open.ts` as `defaultBase`, where the second caller could not reach it.
describe("featureUrl", () => {
  const routed = () => {
    home.writeConfig(CUSTOM_DOMAINS);
    home.write(
      "services.yaml",
      "services:\n  web:\n    feature_router: {}\n  api:\n    feature_router: {}\n",
    );
  };

  it("puts the path on the workspace's routed host", () => {
    routed();
    expect(featureUrl("/orders", ["api"], loadServices())).toBe(
      "https://api.local.example.test/orders",
    );
  });

  it("adds the leading slash a `--path` or `test_path` may omit", () => {
    routed();
    expect(featureUrl("orders", ["api"], loadServices())).toBe(
      "https://api.local.example.test/orders",
    );
  });

  it("is null when nothing is routed, rather than inventing a host", () => {
    home.write("services.yaml", "services:\n  worker:\n    internal_port: 3000\n");
    expect(featureUrl("/", ["worker"], loadServices())).toBeNull();
  });
});
