/**
 * `next_wave:` in ~/.werkmeister/config.yaml (SW-1577): which machine this is, so a wave can run on
 * several. A ticket labelled `wave-<machine>` is started only there; `/triage` writes the labels.
 *
 *   next_wave:
 *     machine: mac
 *     machines:              # optional: what each machine takes, read by /triage
 *       mac: anything
 *       ec2: only changes in the werkmeister repo
 */

import { type GlobalConfig, load } from "./config.js";
import { SandboxError } from "./errors.js";
import type { Issue } from "./issue_trackers/types.js";
import { NAME_RE } from "./projects.js";

/** The triage scripts (apply.py, report.py) repeat this prefix. */
export const WAVE_LABEL_PREFIX = "wave-";

const isDict = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isName = (v: unknown): v is string => typeof v === "string" && NAME_RE.test(v);
const NAME_RULE = "must be lowercase letters, digits and single hyphens";

/** Each fault in `next_wave:` as "next_wave.<key> <why>"; [] when valid or not set. */
export function waveMachineProblems(cfg?: GlobalConfig): string[] {
  const c = cfg ?? load();
  if (!("next_wave" in c)) return [];
  const raw = c["next_wave"];
  if (!isDict(raw)) return ["next_wave must be a map with machine: <name>"];
  const problems: string[] = [];
  if (!isName(raw.machine)) problems.push(`next_wave.machine ${NAME_RULE}`);
  if (raw.machines === undefined) return problems;
  if (!isDict(raw.machines))
    return [...problems, "next_wave.machines must be a map of machine name to what it takes"];
  for (const [name, takes] of Object.entries(raw.machines)) {
    if (!isName(name)) problems.push(`next_wave.machines.${name}: the name ${NAME_RULE}`);
    if (typeof takes !== "string" || !takes.trim())
      problems.push(`next_wave.machines.${name} must say what the machine takes`);
  }
  if (isName(raw.machine) && !Object.hasOwn(raw.machines, raw.machine))
    problems.push(`next_wave.machines has no entry for this machine (${raw.machine})`);
  return problems;
}

/** This machine's name, or null when not set. Throws on an invalid setting: ignoring it would start another machine's work. */
export function waveMachine(cfg?: GlobalConfig): string | null {
  const c = cfg ?? load();
  const [problem] = waveMachineProblems(c);
  if (problem) throw new SandboxError(problem, "CONFIG");
  return isDict(c["next_wave"]) ? String(c["next_wave"].machine) : null;
}

/** An issue's `wave-*` labels, lowercased. */
export function waveLabels(issue: Pick<Issue, "labels">): string[] {
  return (issue.labels ?? [])
    .map((l) => l.toLowerCase())
    .filter((l) => l.startsWith(WAVE_LABEL_PREFIX));
}

/** True when *issue* is labelled for *machine*, or for none: an unassigned one is the person's call. */
export function isForMachine(issue: Pick<Issue, "labels">, machine: string): boolean {
  const labels = waveLabels(issue);
  return !labels.length || labels.includes(`${WAVE_LABEL_PREFIX}${machine}`);
}
