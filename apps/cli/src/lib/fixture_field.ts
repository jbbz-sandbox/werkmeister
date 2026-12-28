import YAML from "yaml";

/**
 * A `--workspace-field <key>=<value>` as a one-key mapping, its value read as YAML like a `--workspace`
 * file's (SW-1280), or null when malformed. fixturePreset checks the key against the SW-900 allowlist.
 */
export function workspaceField(arg: string): Record<string, unknown> | null {
  const m = /^([^=]+)=(.*)$/s.exec(arg);
  if (!m) return null;
  let value: unknown;
  try {
    const doc = YAML.parseDocument(m[2] as string);
    // An unquoted ` #` starts a comment, so the text after it would be dropped.
    if (doc.errors.length || doc.contents?.comment) return null;
    value = doc.toJS();
  } catch {
    return null;
  }
  // Only standards_override takes a mapping: any other is text with an unquoted `: `, which would be seeded as an object.
  const mapping = typeof value === "object" && !Array.isArray(value);
  if (value === null || (mapping && m[1] !== "standards_override")) return null;
  return { [m[1] as string]: value };
}
