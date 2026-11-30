/**
 * The ICM stage rule, in one place (SW-1176): the current stage is the first `stages/NN_*`
 * whose `output/` holds no visible file. A leaf (node:fs and node:path only), so metrics.ts
 * reads it without loading sandbox.ts.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * *root*'s current stage: its folder name (`02_spec`), its 1-based place, the stage count and
 * its name without the number (`spec`). Null with no `stages/`, or when every stage has output.
 */
export function currentStage(
  root: string,
): { dir: string; index: number; total: number; name: string } | null {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(root, "stages"));
  } catch {
    return null;
  }
  const stages = names.filter((n) => /^\d+_/.test(n)).sort();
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
