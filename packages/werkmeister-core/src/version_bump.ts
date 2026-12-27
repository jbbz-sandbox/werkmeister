/**
 * SW-719: is this patch (`git log -p`, `git diff`) only what a changesets "version packages" commit writes?
 * Judged by the files, not the message: CHANGELOG.md files, deleted `.changeset/*.md`, and package.json
 * files whose only changed lines are `"version"`.
 */
export function versionOnly(patch: string): boolean {
  const blocks = patch.split(/^diff --git /m).slice(1);
  return (
    blocks.length > 0 &&
    blocks.every((b) => {
      const file = b.slice(0, b.indexOf("\n")).split(" b/").pop() ?? "";
      if (/(^|\/)CHANGELOG\.md$/.test(file)) return true;
      if (/^\.changeset\/[^/]+\.md$/.test(file)) return /^deleted file mode /m.test(b);
      if (!/(^|\/)package\.json$/.test(file)) return false;
      const at = b.search(/^@@/m);
      if (at < 0) return false; // a mode change, no hunk
      const hunks = b.slice(at);
      return hunks
        .split("\n")
        .filter((l) => /^[+-]/.test(l))
        .every((l) => /^[+-]\s*"version": "[^"]*",?$/.test(l));
    })
  );
}
