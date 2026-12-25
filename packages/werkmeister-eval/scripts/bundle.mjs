/**
 * The three files a person runs on the host, which has no node_modules: dist/standards.mjs (the
 * suite), dist/gate.mjs (core's real gate) and dist/gate-g.mjs (arm G: the same gate with its
 * precedence sentence cut to harness 10's `G_PRECEDENCE`, line 110).
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const G_PRECEDENCE = "This gate fires once; your retry will proceed.";
// The initializer up to its closing `";` (its text holds a `;` of its own).
const PRECEDENCE = /const _PRECEDENCE_TEXT = "Precedence:[\s\S]*?";\n/g;

const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "warning",
  // CJS dependencies (yaml) need a real `require` in an ESM bundle (as apps/cli/esbuild.mjs).
  banner: {
    js: 'import { createRequire as __cr } from "node:module";\nconst require = __cr(import.meta.url);',
  },
};

/** Swaps the gate's precedence text; throws unless exactly one swap happened and no `Precedence:` is left. */
export const armG = {
  name: "arm-g-precedence",
  setup(b) {
    b.onLoad({ filter: /werkmeister-core[\\/]dist[\\/]gate\.js$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      const hits = src.match(PRECEDENCE)?.length ?? 0;
      const out = src.replace(
        PRECEDENCE,
        `const _PRECEDENCE_TEXT = ${JSON.stringify(G_PRECEDENCE)};\n`,
      );
      if (hits !== 1 || out.includes("Precedence:"))
        throw new Error(`arm G precedence replacement failed (${hits} matches)`);
      return { contents: out, loader: "js" };
    });
  },
};

await build({
  ...common,
  entryPoints: [join(PKG, "src/standards-delivery/cli.ts")],
  outfile: join(PKG, "dist/standards.mjs"),
});
await build({
  ...common,
  entryPoints: [join(PKG, "src/gate-entry.ts")],
  outfile: join(PKG, "dist/gate.mjs"),
});
await build({
  ...common,
  entryPoints: [join(PKG, "src/gate-entry.ts")],
  outfile: join(PKG, "dist/gate-g.mjs"),
  plugins: [armG],
});
