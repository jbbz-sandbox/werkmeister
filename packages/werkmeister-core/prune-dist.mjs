// SW-1785: tsc's incremental build compares sources with its build-info and never looks at dist/, so it keeps a
// deleted source's output and doesn't re-emit a deleted one. Runs before tsc, and before turbo replays a cached dist/.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const src = join(import.meta.dirname, "src");
const dist = join(import.meta.dirname, "dist");
const buildInfo = join(dist, "tsconfig.tsbuildinfo");
const OUTPUT = /\.(js|js\.map|d\.ts)$/;

const sources = new Set(
  readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .map((f) => f.slice(0, -".ts".length)),
);
if (sources.size === 0) throw new Error(`no .ts sources in ${src}: leaving ${dist} as it is`);

if (existsSync(dist)) {
  const outputs = new Set(readdirSync(dist, { recursive: true }).filter((f) => OUTPUT.test(f)));
  for (const f of outputs)
    if (!sources.has(f.replace(OUTPUT, ""))) rmSync(join(dist, f), { force: true });
  const missing = [...sources].filter((s) =>
    [".js", ".js.map", ".d.ts"].some((ext) => !outputs.has(s + ext)),
  );
  // Without its build-info tsc emits every file again. A source it doesn't list is new, and tsc emits that one anyway.
  if (missing.length > 0 && !allNew(missing)) rmSync(buildInfo, { force: true });
}

function allNew(missing) {
  try {
    const { fileNames } = JSON.parse(readFileSync(buildInfo, "utf8"));
    // Any letter case: on a Mac tsc sees no change in a case-only rename, so it wouldn't emit that source.
    const listed = new Set(fileNames.map((f) => f.toLowerCase()));
    return !missing.some((s) => listed.has(`../src/${s}.ts`.toLowerCase()));
  } catch {
    return false; // unreadable: a full compile is the safe answer
  }
}
