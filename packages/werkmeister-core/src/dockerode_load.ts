/**
 * dockerode, loaded on first use. Its graph is about 300 CommonJS modules (~0.2 s of CPU at
 * start), and most processes that import docker.ts never reach the Engine.
 *
 * A bundler cannot follow this require: the CLI leaves dockerode external, so it resolves at
 * run time, and the VS Code extension's esbuild.mjs swaps this module for a static import.
 */
import * as fs from "node:fs";
import { createRequire } from "node:module";

import type Dockerode from "dockerode";

export function loadDockerode(): typeof Dockerode {
  const require = createRequire(import.meta.url);
  // SW-1385: inside `pr gate` the loader resolved dockerode to its pnpm link path, where docker-modem
  // isn't a sibling; loading it from its real path finds pnpm's layout whatever the loader's cache holds.
  return require(fs.realpathSync.native(require.resolve("dockerode")));
}
