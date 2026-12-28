/**
 * The workspace-repo question of `werkmeister machine setup`: offer the configured
 * repo and the workspace repos that exist, and create one only after a yes.
 */
import type { PromptSpec } from "werkmeister-core/global_config";
import * as gc from "werkmeister-core/global_config";
import {
  createWorkspaceRepo,
  type Runner,
  workspaceRepoChoices,
} from "werkmeister-core/machine_setup";
import { commit, remember } from "./wizard_back.js";

export async function pickWorkspaceRepo(opts: {
  current: string;
  runner?: Runner;
  /** Ask one wizard question; returns the answer. */
  ask: (spec: PromptSpec, def: string) => Promise<string>;
  confirm: (q: string, def: boolean) => Promise<boolean>;
  say: (line: string) => void;
}): Promise<string> {
  const found = await remember("workspace repos", () =>
    workspaceRepoChoices(opts.current, opts.runner),
  );
  const spec: PromptSpec = found.choices.length
    ? {
        ...gc._WORKSPACE_REPO_PROMPT,
        choicesFn: () => found.choices,
        choiceLabelsFn: () => found.labels,
      }
    : gc._WORKSPACE_REPO_PROMPT;
  for (;;) {
    const answer = await opts.ask(spec, found.default);
    if (!found.create.includes(answer)) return answer;
    if (
      !(await opts.confirm(
        `Create private GitHub repo ${answer} with the workspace scaffold?`,
        false,
      ))
    )
      continue;
    let failure = "";
    const made = await commit(`creating ${answer}`, async () => {
      const step = await remember("create", () => createWorkspaceRepo(answer, opts.runner));
      failure = step.detail;
      return step.ok || null;
    });
    if (made) return answer;
    opts.say(`  Could not create ${answer}: ${failure}`);
  }
}
