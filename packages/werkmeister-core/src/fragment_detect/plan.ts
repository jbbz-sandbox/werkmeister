/** The whole deterministic pass: detectors → correlation → precedence → allocation. */
import * as fs from "node:fs";
import * as path from "node:path";

import { parse as parseYaml } from "yaml";

import { IDLE_SERVICE_TYPES } from "../config.js";
import type { Runner } from "../machine_setup.js";
import { FRAGMENT_REL } from "../registry_sync.js";
import { allocateForwards, allocateOffsets, rewriteEnv, takenPorts } from "./allocate.js";
import { detectCompose } from "./compose.js";
import { correlate } from "./correlate.js";
import { detectDockerfiles } from "./dockerfile.js";
import { listRepoFiles, readText } from "./files.js";
import { detectHelm } from "./helm.js";
import { detectK8s } from "./k8s.js";
import { detectKustomize } from "./kustomize.js";
import { detectPackages } from "./package.js";
import {
  type ResolvedInfra,
  type ResolvedService,
  resolveInfra,
  resolveService,
} from "./precedence.js";
import {
  type DetectContext,
  type FieldValue,
  type Finding,
  guessed,
  type Skipped,
  stated,
  type Workspace,
} from "./types.js";
import { detectWorkspace } from "./workspace.js";

/**
 * The shared install service a repo's Node services run first, as {@link Plan} `setup` plans it.
 *
 * @example
 * ```ts
 * import { planFragment, portsPerSlot, type SetupPlan, stdoutRunner } from "werkmeister-core/sdk";
 *
 * const plan = planFragment("/home/me/repos/my-app", {
 *   reposRoot: "/home/me/repos",
 *   runner: stdoutRunner,
 *   localPath: "/home/me/.werkmeister/services.local.yaml",
 *   portsPerSlot: portsPerSlot(),
 * });
 * const setup: SetupPlan | null = plan.setup;
 * if (setup) console.log(setup.name, Object.keys(setup.fields));
 * ```
 */
export interface SetupPlan {
  /** The install service's name. */
  name: string;
  /** One value per registry field, each with where it came from. */
  fields: Record<string, FieldValue>;
}

/**
 * Everything detection found for one repo's `.werkmeister/services.yaml` fragment,
 * before it is rendered to text. {@link planFragment} returns it; {@link applyAnswers}
 * returns an updated copy; {@link renderFragment} turns it into YAML.
 *
 * @example
 * ```ts
 * import { type Plan, planFragment, portsPerSlot, stdoutRunner } from "werkmeister-core/sdk";
 *
 * const plan: Plan = planFragment("/home/me/repos/my-app", {
 *   reposRoot: "/home/me/repos",
 *   runner: stdoutRunner,
 *   localPath: "/home/me/.werkmeister/services.local.yaml",
 *   portsPerSlot: portsPerSlot(),
 * });
 * console.log(plan.services.map((s) => `${s.name} (${s.dir})`));
 * ```
 */
export interface Plan {
  /** The repo's directory name, as the registry keys it. */
  repo: string;
  /** Absolute repo root. */
  root: string;
  /** Absolute path of the repo's `.werkmeister/services.yaml` fragment, whether or not it exists. */
  fragmentPath: string;
  /** The existing fragment's text, or null when the repo has none. */
  existing: string | null;
  /** Detected services, sorted by name, each with its `name`, repo-relative `dir`, planned `fields` and `conflicts` (keys where two files disagree). A service already in the fragment keeps its name there. */
  services: ResolvedService[];
  /** Detected datastores and other in-cluster dependencies, sorted by name, each with its `name` and planned `fields`. */
  infrastructure: ResolvedInfra[];
  /** The shared install service, or null when the repo has no root package.json or no Node service. */
  setup: SetupPlan | null;
  /** The coding standards proposed for `repo.standards`; null when the repo already has a fragment or none were given. */
  standards: FieldValue | null;
  /** Keys listed in `.env.example`-style files that the service doesn't declare yet, per service name. */
  envExample: Record<string, string[]>;
  /** Findings (k8s, compose, Helm) that no source directory matched. A question from {@link collectQuestions} can assign each to a service. */
  unmatched: Finding[];
  /** Files and detectors left out, each with why. */
  skipped: Skipped[];
}

/**
 * Inputs to {@link planFragment} beyond the repo itself.
 *
 * @example
 * ```ts
 * import { type PlanOptions, planFragment } from "werkmeister-core/sdk";
 *
 * const opts: PlanOptions = {
 *   reposRoot: "/home/me/repos",
 *   runner: () => [1, ""], // no git: planFragment walks the folder instead
 *   localPath: "/home/me/.werkmeister/services.local.yaml",
 *   portsPerSlot: 20,
 * };
 * const plan = planFragment("/home/me/repos/my-app", opts);
 * console.log(`${plan.services.length} services found`);
 * ```
 */
export interface PlanOptions {
  /** Directory holding every registered repo. Ports their fragments use count as taken. */
  reposRoot: string;
  /**
   * Runs a command, given as an argv array, and returns `[exitCode, stdout]`. Used for
   * `git ls-files` to list the repo's files; a non-zero exit code makes
   * {@link planFragment} walk the folder instead.
   */
  runner: Runner;
  /** Path of the machine's `services.local.yaml`. Ports it uses count as taken. The file need not exist. */
  localPath: string;
  /** Port offsets available in one feature slot: the ceiling for a new `port_offset`. werkmeister's default is 20. */
  portsPerSlot: number;
  /** Coding standards to propose in a repo's first fragment, as `repo.standards`. Leave out to propose none. */
  standards?: string[];
}

const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.template"];

function safely<T>(skipped: Skipped[], label: string, fallback: T, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    skipped.push({
      item: label,
      reason: `${label} failed: ${e instanceof Error ? e.message : String(e)}`,
    });
    return fallback;
  }
}

function envExampleKeys(ctx: DetectContext, dir: string): string[] {
  const keys = new Set<string>();
  const candidates = ENV_EXAMPLES.flatMap((n) => [path.posix.join(dir, n), n]);
  for (const file of new Set(candidates)) {
    if (!ctx.files.includes(file)) continue;
    for (const line of readText(ctx, file).split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (m) keys.add(m[1]);
    }
  }
  return [...keys].sort();
}

/**
 * Scans a repo and works out its `.werkmeister/services.yaml` fragment: the services and
 * infrastructure it finds in package manifests, Dockerfiles, compose files, Kubernetes
 * manifests, Helm charts and kustomize overlays, with free ports allocated for any entry
 * the existing fragment doesn't already set. Runs in-process, reads files only, and writes
 * nothing. A detector that fails is listed in `skipped` instead of throwing.
 *
 * @param root - The repo's root folder.
 * @param opts - Where the other repos live, how to run `git`, and the port limits.
 * @returns The {@link Plan}: pass it to {@link renderFragment}, or first to {@link collectQuestions}.
 * @throws `Error` from the YAML parser when the repo's existing fragment doesn't parse.
 *
 * @example
 * ```ts
 * import { planFragment, planSummary, portsPerSlot, stdoutRunner } from "werkmeister-core/sdk";
 *
 * const plan = planFragment("/home/me/repos/my-app", {
 *   reposRoot: "/home/me/repos",
 *   runner: stdoutRunner,
 *   localPath: "/home/me/.werkmeister/services.local.yaml",
 *   portsPerSlot: portsPerSlot(),
 * });
 * console.log(JSON.stringify(planSummary(plan), null, 2));
 * ```
 */
export function planFragment(root: string, opts: PlanOptions): Plan {
  const abs = path.resolve(root);
  const repo = path.basename(abs);
  const fragmentPath = path.join(abs, FRAGMENT_REL);
  const existing = fs.existsSync(fragmentPath) ? fs.readFileSync(fragmentPath, "utf8") : null;
  // An existing fragment that doesn't parse can't be gap-filled: let the YAML error propagate.
  const existingDoc: Record<string, any> | null = existing ? (parseYaml(existing) ?? null) : null;
  const ctx: DetectContext = {
    root: abs,
    files: listRepoFiles(abs, opts.runner),
    runner: opts.runner,
    skipped: [],
  };

  const existingSetup =
    Object.values(existingDoc?.services ?? {})
      .map((s: any) => s?.setup_service)
      .find((s): s is string => typeof s === "string") ?? null;
  const existingVolume =
    Object.values(existingDoc?.services ?? {})
      .map((s: any) => s?.node_modules_volume)
      .find((v): v is string => typeof v === "string") ?? null;
  const noWorkspace: Workspace = { pm: "npm", packageDirs: [], setupName: null, setupFields: {} };
  const ws = safely(ctx.skipped, "workspace detection", noWorkspace, () =>
    detectWorkspace(ctx, existingSetup, existingVolume),
  );
  const findings: Finding[] = [
    ...safely(ctx.skipped, "package.json detection", [] as Finding[], () =>
      detectPackages(ctx, ws),
    ),
    ...safely(ctx.skipped, "Dockerfile detection", [] as Finding[], () => detectDockerfiles(ctx)),
    ...safely(ctx.skipped, "k8s manifest detection", [] as Finding[], () => detectK8s(ctx)),
    ...safely(ctx.skipped, "Helm detection", [] as Finding[], () => detectHelm(ctx)),
    ...safely(ctx.skipped, "kustomize detection", [] as Finding[], () => detectKustomize(ctx)),
    ...safely(ctx.skipped, "compose detection", [] as Finding[], () => detectCompose(ctx)),
  ];

  const corr = correlate(findings, repo);
  const services = corr.services.map(resolveService);
  let infrastructure = corr.infrastructure.map((g) => resolveInfra(g, corr.skipped));

  // An entry the human renamed keeps its name: a service matched by path, infrastructure by pod prefix.
  const adopt = (section: string, key: string, value: unknown) =>
    Object.entries(existingDoc?.[section] ?? {}).find(
      ([, e]: [string, any]) => e?.[key] === value,
    )?.[0];
  const renamed = new Map<string, string>();
  for (const s of services) {
    const name = adopt("services", "path", s.dir);
    if (name && name !== s.name) {
      renamed.set(s.name, name);
      s.name = name;
      for (const c of s.conflicts) c.service = name;
    }
  }
  // SW-934: what the existing fragment already covers isn't proposed again. A datastore it runs
  // as a local container (`image:`), by name or as the host its env URLs point at, needs no forward.
  const existingServices: Record<string, any> = existingDoc?.services ?? {};
  const local = new Set(
    Object.entries(existingServices)
      .filter(([, e]) => e?.image)
      .map(([n]) => n),
  );
  const hostOf = (url: unknown) => {
    try {
      return new URL(String(url)).hostname;
    } catch {
      return "";
    }
  };
  const covered = new Set(local);
  for (const s of services) {
    const now = (s.fields.environment?.value ?? {}) as Record<string, string>;
    for (const [key, url] of Object.entries(existingServices[s.name]?.environment ?? {})) {
      if (local.has(hostOf(url)) && hostOf(now[key])) covered.add(hostOf(now[key]));
    }
    // An idle type already sleeps; `sleep infinity` as its command adds nothing.
    const type = existingServices[s.name]?.type ?? s.fields.type?.value;
    const idleCommand = /(^|&& )(exec )?sleep infinity$/.test(String(s.fields.command?.value));
    if (IDLE_SERVICE_TYPES.includes(type) && idleCommand) delete s.fields.command;
  }
  infrastructure = infrastructure.filter((i) => !covered.has(i.name));

  // SW-928: a service with no test command leaves the PR gate nothing to run, so say so.
  for (const s of services) {
    if (s.fields.test || existingDoc?.services?.[s.name]?.test !== undefined) continue;
    ctx.skipped.push({
      item: `services.${s.name}.test`,
      reason: 'no test command found — set `test: <command>`, or `test: "none: <reason>"`',
    });
  }
  const hosts = new Map(infrastructure.map((i) => [i.name, i.name]));
  for (const i of infrastructure) {
    const name = adopt("infrastructure", "k8s_pod_prefix", i.fields.k8s_pod_prefix.value);
    if (name && name !== i.name) {
      renamed.set(i.name, name);
      hosts.set(name, i.name);
      i.name = name;
    }
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  services.sort(byName);
  infrastructure.sort(byName);
  const names = new Set(services.map((s) => s.name));

  // Allocation: never for an entry that already has a value in the file.
  const inFile = (section: string, name: string, key: string) =>
    existingDoc?.[section]?.[name]?.[key] !== undefined;
  const taken = takenPorts(opts.reposRoot, fragmentPath, opts.localPath, existingDoc);
  const offsets = allocateOffsets(
    services.filter((s) => !inFile("services", s.name, "port_offset")).map((s) => s.name),
    taken.offsets,
    opts.portsPerSlot,
  );
  for (const s of services) {
    const n = offsets.get(s.name);
    if (n !== undefined)
      s.fields.port_offset = stated(n, "lowest free offset across registered repos");
  }
  const forwards = allocateForwards(
    infrastructure
      .filter((i) => !inFile("infrastructure", i.name, "k8s_forward_port"))
      .map((i) => i.name),
    taken.forwards,
  );
  for (const i of infrastructure) {
    const n = forwards.get(i.name);
    if (n !== undefined)
      i.fields.k8s_forward_port = stated(n, "lowest free forward port from 9050");
  }

  // k8s env addressed at in-cluster infrastructure → the werkmeister tunnel.
  const tunnels = infrastructure.map((i) => ({
    name: i.name,
    host: hosts.get(i.name),
    port: Number(
      existingDoc?.infrastructure?.[i.name]?.internal_port ?? i.fields.internal_port.value,
    ),
    forward: Number(
      existingDoc?.infrastructure?.[i.name]?.k8s_forward_port ?? i.fields.k8s_forward_port?.value,
    ),
  }));
  for (const s of services) {
    const env = s.fields.environment;
    if (!env) continue;
    const { env: next, rewritten } = rewriteEnv(
      env.value as Record<string, string>,
      s.k8sEnvKeys,
      tunnels,
    );
    if (rewritten.length) {
      s.fields.environment = guessed(
        next,
        `${env.source}; ${rewritten.join(", ")} rewritten from the in-cluster address to the werkmeister tunnel`,
      );
    }
  }

  // depends_on can only name services this fragment defines.
  for (const s of services) {
    const d = s.fields.depends_on;
    if (!d) continue;
    const kept = [...new Set((d.value as string[]).map((n) => renamed.get(n) ?? n))]
      .filter((n) => names.has(n) && n !== s.name)
      .sort();
    if (kept.length) s.fields.depends_on = { ...d, value: kept };
    else delete s.fields.depends_on;
  }

  // The shared install runs on the same image as the services that use its node_modules.
  const nodeServices = services.filter((s) => s.fields.setup_service);
  const setup: SetupPlan | null =
    ws.setupName && nodeServices.length
      ? {
          name: ws.setupName,
          fields: {
            image: {
              ...nodeServices[0].fields.image,
              source: `same image as ${nodeServices[0].name}`,
            },
            ...ws.setupFields,
          },
        }
      : null;

  const envExample: Record<string, string[]> = {};
  for (const s of services) {
    const declared = new Set([
      ...Object.keys((s.fields.environment?.value as Record<string, string>) ?? {}),
      ...((s.fields.secrets?.value as string[]) ?? []),
    ]);
    const keys = envExampleKeys(ctx, s.dir).filter((k) => !declared.has(k));
    if (keys.length) envExample[s.name] = keys;
  }

  return {
    repo,
    root: abs,
    fragmentPath,
    existing,
    services,
    infrastructure,
    setup,
    // Only a new file: adding the key to an existing one would change what its repo has today.
    standards:
      existing === null && opts.standards?.length
        ? guessed(
            opts.standards,
            "the default set; [] for none, or standards_remove to drop one by name",
          )
        : null,
    envExample,
    unmatched: corr.unmatched,
    skipped: [...ctx.skipped, ...corr.skipped],
  };
}

/**
 * The plan as plain JSON for a report or a UI, without the raw per-file findings. Runs
 * in-process.
 *
 * @param plan - A plan from {@link planFragment} or {@link applyAnswers}.
 * @returns The repo name, the fragment path, whether it `existed`, the planned services,
 *   infrastructure, setup service and standards (each field as `{ value, source, confidence }`),
 *   unused `.env.example` keys, and what was `skipped`.
 *
 * @example
 * ```ts
 * import { planFragment, planSummary, portsPerSlot, stdoutRunner } from "werkmeister-core/sdk";
 *
 * const plan = planFragment("/home/me/repos/my-app", {
 *   reposRoot: "/home/me/repos",
 *   runner: stdoutRunner,
 *   localPath: "/home/me/.werkmeister/services.local.yaml",
 *   portsPerSlot: portsPerSlot(),
 * });
 * const summary = planSummary(plan);
 * for (const s of summary.services) console.log(s.name, Object.keys(s.fields));
 * ```
 */
export function planSummary(plan: Plan) {
  const fields = (f: Record<string, FieldValue>) =>
    Object.fromEntries(
      Object.entries(f).map(([k, v]) => [
        k,
        {
          /** The field's value as it would be written to the fragment. */
          value: v.value,
          /** Where the value came from; for a guess, the reason written as the YAML comment. */
          source: v.source,
          /** Whether a file stated it, the scan guessed it, or Claude inferred it. */
          confidence: v.confidence,
        },
      ]),
    );
  return {
    /** The repo's directory name. */
    repo: plan.repo,
    /** Absolute path of the fragment file. */
    fragment: plan.fragmentPath,
    /** True when the repo already had a fragment, so only missing keys would be added. */
    existed: plan.existing !== null,
    /** Detected services, sorted by name. */
    services: plan.services.map((s) => ({
      /** Service name as the fragment keys it. */
      name: s.name,
      /** Repo-relative source directory ("." is the repo root). */
      dir: s.dir,
      /** Planned fields by key. */
      fields: fields(s.fields),
      /** Keys where two files stated different values. */
      conflicts: s.conflicts.map((c) => ({
        /** The field the sources disagree on. */
        key: c.key,
        /** The value the plan uses. */
        chosen: c.chosen,
        /** The other stated values, not used. */
        also: c.also,
      })),
    })),
    /** Detected infrastructure entries, sorted by name. */
    infrastructure: plan.infrastructure.map((i) => ({
      /** Infrastructure name as the fragment keys it. */
      name: i.name,
      /** Planned fields by key. */
      fields: fields(i.fields),
    })),
    /** The shared install service, or null when there is none. */
    setup: plan.setup
      ? {
          /** The name the Node services' `setup_service` points at. */
          name: plan.setup.name,
          /** Planned fields by key. */
          fields: fields(plan.setup.fields),
        }
      : null,
    /** The proposed `repo.standards`, or null when none are proposed. */
    standards: plan.standards,
    /** `.env.example` keys no service declares yet, per service name. */
    envExample: plan.envExample,
    /** Files and detectors left out, each with why. */
    skipped: plan.skipped,
  };
}
