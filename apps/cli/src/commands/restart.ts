/**
 * werkmeister feature restart <feature>
 *
 * Restart all containers for a feature's stack.
 */

import { SandboxError } from "werkmeister-core/errors";
import { restart as infraRestart } from "werkmeister-core/infra";
import { restart as restartFeature } from "werkmeister-core/lifecycle";
import { Colors, error, info } from "../lib/config.js";
import { loadDotenv } from "../lib/dotenv.js";

export async function run(args: Record<string, unknown>): Promise<void> {
  const dotenv = loadDotenv(process.cwd());

  const feature = (args.feature as string | null) || dotenv["FEATURE"];
  if (!feature) {
    error("Feature name required: pass it as an argument or set FEATURE in a .env file.");
    process.exit(1);
  }

  console.log(`\n${Colors.BOLD}=== werkmeister restart: ${feature} ===${Colors.RESET}\n`);

  if (feature === "infra") {
    // SW-1257: the bare form is pre-approved, so shared infra takes the explicit argument only, as stop does.
    if (!args.feature) {
      error("FEATURE=infra from a .env: run `werkmeister infra restart` to restart shared infra.");
      process.exit(1);
    }
    // False is a Docker failure infraRestart already logged; scripts read the exit code (SW-950).
    if (!(await infraRestart())) process.exit(1);
    console.log();
    return;
  }

  // Both hints land *between* the error line and the exit, which main.ts's
  // handler cannot reproduce — it only knows how to print the message. So the
  // codes that carry one report themselves; anything else propagates.
  const hints: Record<string, string> = {
    NOT_RUNNING: `Start it with: werkmeister feature up ${feature}`,
    COMPOSE_RESTART_FAILED: `Check with: werkmeister feature logs ${feature}`,
  };

  try {
    await restartFeature(feature);
  } catch (e) {
    if (e instanceof SandboxError && hints[e.code]) {
      error(e.message);
      info(hints[e.code]);
      process.exit(1);
    }
    throw e;
  }

  console.log(`\n${Colors.GREEN}${Colors.BOLD}Feature '${feature}' restarted${Colors.RESET}\n`);
}
