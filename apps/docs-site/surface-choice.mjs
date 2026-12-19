/** Surface id and tab label, in the Control surfaces order. */
export const SURFACES = [
  ["cli", "CLI"],
  ["dashboard", "Dashboard"],
  ["vscode", "VS Code"],
  ["claude-code", "Claude Code"],
  ["mcp", "MCP and Desktop"],
  ["sdk", "SDK"],
];
export const STORAGE_KEY = "werkmeister.surface";

/** The remembered surface when this page has a tab for it, else the first tab. */
export function pickInitial(available, stored) {
  return available.includes(stored) ? stored : available[0];
}

// Private mode and strict settings throw on storage access: a blocked read means no pick.
export function readChoice(storage) {
  try {
    return storage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function remember(storage, id) {
  try {
    storage.setItem(STORAGE_KEY, id);
  } catch {}
}
