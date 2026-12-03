// Shared by fixture-env.test.mjs (SW-918) and temp-home-path-overrides.test.mjs (SW-1408).

import * as fs from "node:fs";
import * as path from "node:path";

// Core and the CLI it bundles: a fixture step runs both (SW-918 review: apps/cli read CLAUDE_PROJECT_DIR).
export const SRCS = ["../src", "../../../apps/cli/src"].map((d) =>
  path.resolve(import.meta.dirname, d),
);

/** Every binary or path variable a src module reads: process.env.X, process.env["X"], envVar("X"), registryPath(…, "X", …). */
export function resolverVars() {
  const vars = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".ts") && !p.includes(`${path.sep}__tests__${path.sep}`)) {
        const src = fs.readFileSync(p, "utf8");
        for (const [, a, b] of src.matchAll(
          /process\.env(?:\.([A-Z][A-Z0-9_]*)|\["([A-Z][A-Z0-9_]*)"\])/g,
        ))
          vars.add(a ?? b);
        for (const [, v] of src.matchAll(
          /(?:envVar|registryPath)\((?:"[a-z_]+", )?"([A-Z][A-Z0-9_]*)"/g,
        ))
          vars.add(`WERKMEISTER_${v}`);
      }
    }
  };
  for (const d of SRCS) walk(d);
  return [...vars].filter((v) => /_(BIN|FILE|YAML|ROOT|HOME|DIR)$/.test(v)).sort();
}
