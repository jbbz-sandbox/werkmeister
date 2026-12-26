// SW-1547: the default CLI root was counted from the source layout (src/lib/), but the published bundle
// sits in dist/, so on an npm install the check read node_modules/package.json and `issue start` died.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { expect, it, onTestFinished } from "vitest";

it("bundled into an npm install's dist/, the check reads that package's own version", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cli-currency-packed-")));
  onTestFinished(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const pkg = path.join(tmp, "lib", "node_modules", "werkmeister");
  const outfile = path.join(pkg, "dist", "main.js");
  await esbuild.build({
    entryPoints: [path.resolve(import.meta.dirname, "../cli_currency.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["dockerode", "*.node"],
    // As esbuild.mjs: bundled CJS needs a real `require` in ESM output.
    banner: {
      js: 'import { createRequire as __r } from "node:module";\nconst require = __r(import.meta.url);',
    },
    logLevel: "silent",
  });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "werkmeister", version: "1.2.3", type: "module" }),
  );

  const { checkCliCurrent } = await import(/* @vite-ignore */ pathToFileURL(outfile).href);
  const gitDirs: string[] = [];
  const r = checkCliCurrent({
    wave: null,
    run: (cmd: string[]) => {
      if (cmd[0] === "git") gitDirs.push(cmd[2] as string);
      return cmd[0] === "npm" ? { status: 0, stdout: "1.2.3\n" } : { status: 128, stdout: "" };
    },
  });
  expect(r).toEqual({ current: true, text: "current: 1.2.3 is the latest release" });
  expect(gitDirs).toEqual([pkg]);
});
