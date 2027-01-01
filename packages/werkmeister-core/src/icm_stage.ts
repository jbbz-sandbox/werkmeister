/**
 * The ICM stage rule, in one place (SW-1176): the current stage is the first `stages/NN_*`
 * whose `output/` holds no visible file. A leaf (node:fs and node:path only), so metrics.ts
 * reads it without loading sandbox.ts.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** The stage names that build; an autonomous run starts one in a new session (SW-1708). */
export const BUILD_STAGES = ["implement", "fix", "build"];

/** In the contract of the stage before the build; the Stop hook acts only where it reads it. */
export const HANDOVER_PHRASE = "werkmeister opens the next stage in a new session";

/** *root*'s `stages/NN_*` folder names in order; empty with no `stages/`. */
export function stageDirs(root: string): string[] {
  try {
    return fs
      .readdirSync(path.join(root, "stages"))
      .filter((n) => /^\d+_/.test(n))
      .sort();
  } catch {
    return [];
  }
}

/** The stage count of a finished run; null while a stage is current, or with no stages. */
export function finishedStages(root: string): number | null {
  const total = stageDirs(root).length;
  return total && !currentStage(root) ? total : null;
}

/**
 * *root*'s current stage: its folder name (`02_spec`), its 1-based place, the stage count and
 * its name without the number (`spec`). Null with no `stages/`, or when every stage has output.
 */
export function currentStage(
  root: string,
): { dir: string; index: number; total: number; name: string } | null {
  const stages = stageDirs(root);
  for (let i = 0; i < stages.length; i++) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(path.join(root, "stages", stages[i], "output"));
    } catch {
      /* no output/ yet: empty */
    }
    if (!files.some((f) => !f.startsWith(".")))
      return {
        dir: stages[i],
        index: i + 1,
        total: stages.length,
        name: stages[i].replace(/^\d+_/, ""),
      };
  }
  return null;
}
