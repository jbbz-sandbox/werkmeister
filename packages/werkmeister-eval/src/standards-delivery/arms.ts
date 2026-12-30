/**
 * Arms A–H (harness 10's) and I, and which ones each harness can express (SW-1536 decision 9).
 *
 * A control: no standard. B domain skills, found by description. C path-scoped rules.
 * D routing table + entry skill + domain skills. E the gate alone. F the gate + skills.
 * G the gate with only its retry sentence as the precedence text. H the ICM files.
 * I the ICM files + ICM's gate, whose deny carries the standards' full text (SW-1535).
 */

export type HarnessId = "claude" | "codex" | "grok" | "opencode";
export const HARNESSES: HarnessId[] = ["claude", "codex", "grok", "opencode"];
export const ARMS = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];

export const DOMAIN_SKILLS = [
  "w9r-service-standard",
  "w9r-observability-standard",
  "w9r-data-standard",
];
export const BASE_SKILLS = ["w9r-implement", "w9r-comments-standard", "w9r-engineering-standard"];
export const ARM_SKILLS: Record<string, string[]> = {
  A: [],
  B: DOMAIN_SKILLS,
  C: [],
  D: [...DOMAIN_SKILLS, ...BASE_SKILLS],
  E: [],
  F: [...DOMAIN_SKILLS, ...BASE_SKILLS],
  G: [],
  H: [],
  I: [],
};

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
  },
};

export function armsFor(harness: HarnessId): string[] {
  return ARMS.filter((a) => !(a in NOT_AVAILABLE[harness]));
}
