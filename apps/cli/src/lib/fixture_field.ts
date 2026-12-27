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
  // No allowed key takes a mapping: this is text with an unquoted `: `, which would be seeded as an object.
  if (value === null || (typeof value === "object" && !Array.isArray(value))) return null;
  return { [m[1] as string]: value };
}
