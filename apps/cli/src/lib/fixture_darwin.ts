/** The step env variable holding `--mac-load`; its presence is `--platform darwin` (SW-1254). */
export const MAC_LOAD = "WERKMEISTER_FIXTURE_MAC_LOAD";

/**
 * Node arguments that make the CLI a step runs read as macOS at that load. On its command line, not in
 * NODE_OPTIONS: every node process a step starts would load that too, the fixture's fakes included.
 */
export function macArgs(env: NodeJS.ProcessEnv): string[] {
  if (!env[MAC_LOAD]) return [];
  const load = Number(env[MAC_LOAD]);
  const stub = `import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
Object.defineProperty(process, "platform", { value: "darwin" });
os.loadavg = () => [${load}, ${load}, ${load}];
syncBuiltinESMExports();`;
  return ["--import", `data:text/javascript,${encodeURIComponent(stub)}`];
}
