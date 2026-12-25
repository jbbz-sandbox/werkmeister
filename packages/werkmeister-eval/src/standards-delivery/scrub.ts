/**
 * Harness 10's records as they may be published: every `/Users/<name>` becomes `~`, macOS's
 * per-user temp folder `$TMPDIR`, and the list
 * of the skills installed on the machine that ran it (`init_skills`) becomes its count. Nothing else changes.
 */

const HOME = /\/Users\/[^/\s"'`]+/g;
// macOS's per-user temp folder names that machine's user: `/var/folders/<xx>/<id>/T`
const TMPDIR = /(?:\/private)?\/var\/folders\/[^/\s"'`]+\/[^/\s"'`]+\/T(?=\/|\b)/g;
const scrubString = (s: string) => s.replace(HOME, "~").replace(TMPDIR, "$$TMPDIR");

function scrubValue(v: unknown): unknown {
  if (typeof v === "string") return scrubString(v);
  if (Array.isArray(v)) return v.map(scrubValue);
  if (v && typeof v === "object") return scrubRecord(v as Record<string, unknown>);
  return v;
}

function scrubRecord(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === "init_skills") out.init_skills_count = Array.isArray(v) ? v.length : null;
    else out[k] = scrubValue(v);
  }
  return out;
}

export function scrubHarness10(records: Record<string, unknown>[]): Record<string, unknown>[] {
  return records.map(scrubRecord);
}

/** Text (harness10.md) with home paths scrubbed, and its list of the machine's installed skills reduced to the count. */
export const scrubText = (text: string) =>
  scrubString(text).replace(
    /(background skills \(the handoff expected 17\)): (?:`[^`\n]+`(?:, )?)+/,
    "$1 (their names are left out of this copy)",
  );
