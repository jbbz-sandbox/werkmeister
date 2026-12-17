/**
 * Feature routing, sourced from services.yaml + the ingress config.
 *
 * Caddy terminates a service's public hostname directly and reverse-proxies to
 * the running container. It routes by the `X-Feature` request header, else the
 * `X-Feature` cookie.
 *
 * A service opts into routing by declaring a `feature_router:` block in
 * services.yaml. Hostnames DERIVE from the base domains in
 * `~/.werkmeister/config.yaml` rather than being restated per service:
 *
 *   ingress:                        # ~/.werkmeister/config.yaml
 *     local_domain: local.werkmeister.io
 *     remote_domain: remote.werkmeister.io
 *
 *   frontend:                     # ~/.werkmeister/services.yaml
 *     feature_router:
 *       remote_upstream: k8s-frontend:9053
 *
 * yields `frontend.local.werkmeister.io` (local docker feature) and
 * `frontend.remote.werkmeister.io` (the cluster deployment). A service that
 * needs a non-conforming host pins it explicitly with `hostname:` /
 * `remote_hostname:`, which always wins over the derived value.
 *
 * One derivation, three consumers: the Caddyfile generator (`generate.ts`)
 * builds a site block per hostname, `bin/generate-certs.sh` puts the same list
 * in the certificate SANs, and `/etc/hosts` points them all at 127.0.0.1.
 * `ingressHostnames()` is what keeps those three in agreement — before this,
 * the cert script hardcoded a hostname list that had to be hand-synced with
 * the registry.
 */

import { promises as dns } from "node:dns";
import { loadServices, type ServicesConfig } from "./config.js";
import { type IngressSettings, loadIngress } from "./global_config.js";
import { warn } from "./reporter.js";

export interface FeatureRouter {
  /** Public host Caddy terminates for the local docker feature. */
  hostname?: string;
  /**
   * k8s baseline (`k8s-forwards:<port>`); absent for local-only services.
   *
   * TODO(routing): dead field — nothing in services.yaml sets `k8s:` and no
   * consumer reads it. `remote_upstream` carries the tunnel address instead
   * (`k8s-frontend:9053`), which is arguably what this field was meant to
   * hold: `remoteUpstream` is documented as "a cluster Service" but can never
   * be cluster DNS, since the one Caddy is a docker container that can't
   * resolve CoreDNS. Decide which it is — fold the tunnel address into `k8s:`
   * and let `remoteUpstream` mean something else, or delete `k8s:`.
   */
  k8s?: string;
  /** Public host Caddy terminates for the remote (K8s) deployment. */
  remoteHostname?: string;
  /** Static upstream `host:port` for `remoteHostname` — the k8s-forwards tunnel alias. */
  remoteUpstream?: string;
}

/** Join a service name to a base domain, tolerating a stray leading dot. */
function hostFor(service: string, domain: string): string {
  return `${service}.${domain.replace(/^\.+/, "")}`;
}

/**
 * Build the `service name -> router config` map from services.yaml. Only
 * services with a `feature_router:` block are routed. Pass a pre-loaded
 * services config and/or ingress settings to avoid re-reading the files.
 */
export function loadFeatureRouters(
  servicesConfig?: ServicesConfig,
  ingress?: IngressSettings,
): Record<string, FeatureRouter> {
  const services = servicesConfig ?? loadServices();
  const ing = ingress ?? loadIngress();
  const routers: Record<string, FeatureRouter> = {};
  for (const [svcName, svcDef] of Object.entries(services)) {
    const fr = svcDef && typeof svcDef === "object" ? svcDef.feature_router : null;
    if (!fr) {
      continue;
    }
    const remoteUpstream = fr.remote_upstream ?? undefined;
    routers[svcName] = {
      // Explicit host wins; otherwise derive from the configured base domain.
      hostname: fr.hostname ?? hostFor(svcName, ing.local_domain),
      k8s: fr.k8s ?? undefined,
      // A remote host is only meaningful with an upstream to send it to, so
      // don't invent one for services that have no cluster deployment.
      remoteHostname:
        fr.remote_hostname ?? (remoteUpstream ? hostFor(svcName, ing.remote_domain) : undefined),
      remoteUpstream,
    };
  }
  return routers;
}

/**
 * Every public hostname the ingress terminates, sorted and deduped.
 *
 * The single list behind the Caddy site blocks, the certificate SANs and the
 * `/etc/hosts` entries — see the module docstring.
 */
export function ingressHostnames(
  servicesConfig?: ServicesConfig,
  ingress?: IngressSettings,
): string[] {
  const hosts = new Set<string>();
  for (const router of Object.values(loadFeatureRouters(servicesConfig, ingress))) {
    if (router.hostname) hosts.add(router.hostname);
    if (router.remoteHostname) hosts.add(router.remoteHostname);
  }
  return [...hosts].sort();
}

/**
 * Absolute URL for a path on the local host of the first of *services* that is
 * routed, e.g. `/orders` → `https://frontend.local.werkmeister.io/orders`.
 * Null when none of them is routed: another service's host is not this
 * workspace's page (SW-1451).
 *
 * Shared by `werkmeister feature open`, the MCP server's open-feature tool and
 * `openFeatureBrowser` so they land on the same page: the routed host set is
 * per-machine (ingress config + `feature_router:` blocks), so a hardcoded host
 * opens a page that may not exist, and a second copy of this would drift.
 *
 * @param services - The services the workspace runs, in its order (`SERVICES` in its `.env`).
 * @param servicesConfig - The config `feature up` routes from (`workspaceServices`), so a
 *   hostname the workspace branch's fragment pins is the one opened.
 */
export function featureUrl(
  urlPath: string,
  services: string[],
  servicesConfig: ServicesConfig,
): string | null {
  let routers: Record<string, FeatureRouter>;
  try {
    routers = loadFeatureRouters(servicesConfig);
  } catch {
    return null;
  }
  const host = services.map((s) => routers[s]?.hostname).find(Boolean);
  if (!host) return null;
  return `https://${host}${urlPath.startsWith("/") ? urlPath : `/${urlPath}`}`;
}

/**
 * Resolves a hostname to its addresses, as `dns.promises.lookup(host, { all: true })`
 * does. `lookup` in {@link ProxyOps} takes one, so a test never touches the resolver.
 *
 * @example
 * ```ts
 * import { type HostLookup, type ProxyOps, reloadProxy } from "werkmeister-core/sdk";
 *
 * const lookup: HostLookup = async () => [{ address: "127.0.0.1" }];
 * const ops: ProxyOps = {
 *   generate: async () => undefined,
 *   slots: async () => ({}),
 *   running: async () => true,
 *   reload: async () => true,
 *   start: () => true,
 *   hosts: () => ["my-app.local.example.com"],
 *   lookup,
 * };
 * console.log(await reloadProxy({}, ops));
 * ```
 */
export type HostLookup = (host: string) => Promise<
  {
    /** One address the host resolves to. */
    address: string;
  }[]
>;
const platformLookup: HostLookup = (host) => dns.lookup(host, { all: true });

/**
 * Warn once for every routed host this machine does not point at 127.0.0.1, with
 * the exact fix (SW-341). Returns the offending hosts; `[]` when all resolve.
 * Never edits `/etc/hosts` and never throws: `feature up` warns, it does not fail.
 */
export async function warnUnresolvedHosts(
  hosts: string[],
  lookup: HostLookup = platformLookup,
): Promise<string[]> {
  const resolved = await Promise.all(
    hosts.map(async (host) => {
      try {
        return { host, addresses: (await lookup(host)).map((a) => a.address) };
      } catch {
        return { host, addresses: [] };
      }
    }),
  );
  // ::1 alone would reach Caddy (it binds every interface), but every writer of
  // these entries — generate-certs.sh, the users guide — spells them 127.0.0.1.
  const bad = resolved.filter(({ addresses }) => !addresses.includes("127.0.0.1"));
  if (!bad.length) return [];
  const names = bad.map(({ host }) => host);
  warn(`${names.length} routed hostname(s) do not resolve to 127.0.0.1 on this machine:`);
  for (const { host, addresses } of bad) {
    warn(`  ${host}: ${addresses.length ? `resolves to ${addresses.join(", ")}` : "no address"}`);
  }
  warn(`Add them:  echo "127.0.0.1 ${names.join(" ")}" | sudo tee -a /etc/hosts`);
  warn(
    'or run `werkmeister machine setup` (docs/configuration.md: "New hostnames need /etc/hosts entries")',
  );
  return names;
}
