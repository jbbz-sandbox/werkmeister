import YAML from "yaml";

// What an exercise needs from a row. The rest (archetype, volumes, setup services…) names things the fixture lacks.
const ROW_KEYS = ["path", "type", "test", "validate", "internal_port"];

/** `--services-from`: a registry of *names* in repo `app`, their rows read from a repo's own fragment (SW-747). */
export function servicesFrom(fragment: string, names: string[]): string {
  const rows: Record<string, Record<string, unknown>> = YAML.parse(fragment, { merge: true })
    ?.services ?? {};
  const missing = names.filter((n) => !Object.hasOwn(rows, n) || !rows[n]?.path);
  if (missing.length)
    throw new Error(
      `--services-from: no service ${missing.map((n) => JSON.stringify(n)).join(", ")} with a path in that file; it has ${Object.keys(rows).join(", ") || "none"}`,
    );
  const picked = names.map((n) => [n, rows[n] as Record<string, unknown>] as const);
  return YAML.stringify({
    services: Object.fromEntries(
      picked.map(([n, row]) => [
        n,
        {
          repo: "app",
          ...Object.fromEntries(Object.entries(row).filter(([k]) => ROW_KEYS.includes(k))),
        },
      ]),
    ),
    repos: {
      app: {
        services: names,
        path_mappings: Object.fromEntries(picked.map(([n, row]) => [row.path, n])),
      },
    },
  });
}
