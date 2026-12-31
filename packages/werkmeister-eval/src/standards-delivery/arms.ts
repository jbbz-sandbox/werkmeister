/**
 * Arms A–H (harness 10's), I and J, and which ones each harness can express (SW-1536 decision 9).
 *
 * A control: no standard. B domain skills, found by description. C path-scoped rules.
 * D routing table + entry skill + domain skills. E the gate alone. F the gate + skills.
 * G the gate with only its retry sentence as the precedence text.
 * H the ICM files, and I those + ICM's gate (SW-1535), used a contract written by hand. They no longer
 * run; the reports keep their saved trials.
 * J what `werkmeister workspace init` generates for an ICM workspace, its gate included (SW-1682).
 */

export type HarnessId = "claude" | "codex" | "grok" | "opencode";
export const HARNESSES: HarnessId[] = ["claude", "codex", "grok", "opencode"];
/** The arms in the reports. J is not one: only the `cases` command runs it. */
export const ARMS = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
/** What `cases` compares: no standard, JIT, ICM. */
export const CASE_ARMS = ["A", "F", "J"];

/** The standards active in a `smoke` or `grid` trial, besides comments and engineering. */
export const GRID_ACTIVE = ["service", "observability", "data"];
export const BASE_ACTIVE = ["comments", "engineering"];

/** The skills *arm* installs when the domain standards *active* are. J's come from its generator. */
export function armSkills(arm: string, active: string[]): string[] {
  const domain = active.map((d) => `w9r-${d}-standard`);
  if (arm === "B") return domain;
  if (arm === "D" || arm === "F")
    return [...domain, "w9r-implement", ...BASE_ACTIVE.map((d) => `w9r-${d}-standard`)];
  return [];
}

const NO_OPENCODE_GATE =
  "werkmeister-core exports no OpenCode plugin generator, and its plugin runs the global `werkmeister`, not this build's gate";

/** Arm → the reason it can't run on that harness; an arm not listed runs. */
export const NOT_AVAILABLE: Record<HarnessId, Record<string, string>> = {
  claude: {},
  codex: { C: "Codex has no glob-scoped rule mechanism" },
  grok: {},
  opencode: {
    C: "OpenCode has no glob-scoped rule mechanism",
    E: NO_OPENCODE_GATE,
    F: NO_OPENCODE_GATE,
    G: NO_OPENCODE_GATE,
    I: NO_OPENCODE_GATE,
    J: NO_OPENCODE_GATE,
  },
};

const RETIRED = ["H", "I"];
/** The arms `smoke` and `grid` can run on *harness*. */
export function armsFor(harness: HarnessId): string[] {
  return ARMS.filter((a) => !RETIRED.includes(a) && !(a in NOT_AVAILABLE[harness]));
}
