/** Glob matching for a standard's `applies_to`, apart from standards.ts so eval_cases.ts can use it without an import cycle. */

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Glob matching where `*` matches everything INCLUDING `/`
 * (so `**` behaves the same as `*`), `?` matches one char, `[seq]` a class.
 * The diff-matching logic deliberately depends on these semantics — see the
 * ponytail note in `standardsMatchingDiff`.
 */
export function fnmatch(name: string, pat: string): boolean {
  let res = "";
  let i = 0;
  const n = pat.length;
  while (i < n) {
    const c = pat[i++];
    if (c === "*") {
      res += ".*";
    } else if (c === "?") {
      res += ".";
    } else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j++;
      if (j < n && pat[j] === "]") j++;
      while (j < n && pat[j] !== "]") j++;
      if (j >= n) {
        res += "\\[";
      } else {
        let stuff = pat.slice(i, j).replace(/\\/g, "\\\\");
        if (stuff.startsWith("!")) stuff = "^" + stuff.slice(1);
        else if (stuff.startsWith("^")) stuff = "\\" + stuff;
        res += `[${stuff}]`;
        i = j + 1;
      }
    } else {
      res += escapeRegex(c);
    }
  }
  return new RegExp(`^(?:${res})$`, "s").test(name);
}
