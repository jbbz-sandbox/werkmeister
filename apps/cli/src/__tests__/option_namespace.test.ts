/**
 * SW-1405: every option a command registers reaches the args namespace its action receives.
 * SW-1346 registered `pr rebase --autosquash`, but the `pr` namespace never copied it, so every
 * `pr rebase --autosquash` ran a plain rebase (SW-1384).
 *
 * Each command is parsed once with only its required positionals, then once per option given a
 * non-default value; the namespace must differ from the first parse, or the option was dropped.
 * Both come from the built CLI: `__reference` lists the options, `__parse --batch` maps them.
 */
import { execFile } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../..");
const MAIN = path.join(CLI_DIR, "dist/main.js");
const run = promisify(execFile);

type Option = { flags: string; long?: string };
type Entry = { name: string; usage: string; options: Option[] };
type Parsed = { args?: Record<string, unknown>; stderr: string };

async function cli(...argv: string[]): Promise<string> {
  const res = await run(process.execPath, [MAIN, ...argv], { cwd: CLI_DIR, timeout: 170_000 });
  return res.stdout;
}

async function parseBatch(sets: string[][]): Promise<Parsed[]> {
  if (!sets.length) return [];
  const lines = (await cli("__parse", "--batch", JSON.stringify(sets))).trim().split("\n");
  expect(lines).toHaveLength(sets.length);
  return lines.map((l) => JSON.parse(l));
}

/**
 * Parse each set; one that commander refused for a placeholder outside a positional's or an
 * option's choices is parsed again with the first choice its error names, and one missing a
 * required option again with that option. Fixes land in each entry's argv.
 */
async function parseFixing(entries: { argv: string[]; names: string[] }[]) {
  const sets = entries.map((e) => e.argv);
  let parsed = await parseBatch(sets);
  for (let round = 0; round < 3; round++) {
    const retry = parsed.flatMap((p, i) => {
      if (p.args) return [];
      const required = p.stderr.match(/required option '(\S+)[^']*' not specified/);
      if (required) {
        sets[i].push(required[1], "1");
        return [i];
      }
      const m = p.stderr.match(
        /(?:argument '([\w-]+)'|option '(\S+)[^']*' argument '[^']*' is invalid)\. Allowed choices are ([^.\n]+)/,
      );
      if (!m) return [];
      const choice = m[3].split(", ")[0];
      // A positional is found by its name; an option's value is the token after its flag.
      const at = m[1] ? entries[i].names.indexOf(m[1]) : sets[i].indexOf(m[2]) + 1;
      if (at < 0) return [];
      sets[i][at] = choice;
      return [i];
    });
    if (!retry.length) break;
    const again = await parseBatch(retry.map((i) => sets[i]));
    parsed = parsed.map((p, i) => (retry.includes(i) ? again[retry.indexOf(i)] : p));
  }
  return parsed;
}

/**
 * `--x <v>` gets a placeholder value, `2` so it differs from a required option's baseline `1`;
 * `--x [v]`, `--x` and `--no-x` are passed alone.
 */
function optionArgv(o: Option): string[] {
  const flag = o.long ?? o.flags.split(/[ ,]+/)[0];
  return /<[^>]+>/.test(o.flags) ? [flag, "2"] : [flag];
}

it("carries every registered option into its command's namespace", async () => {
  const reference: Entry[] = JSON.parse(await cli("__reference"));
  // A noun with its own help (`pr`, `issue`) is listed beside its verbs; only verbs run.
  const commands = reference.filter(
    (c) => c.options.length && !reference.some((v) => v.name.startsWith(`${c.name} `)),
  );
  expect(commands.map((c) => c.name)).toEqual(
    expect.arrayContaining(["pr rebase", "pr gate", "issue create", "issue update"]),
  );
  const base = commands.map((c) => {
    const words = c.name.split(" ");
    const positionals = c.usage.match(/<[^>]+>/g) ?? [];
    return {
      argv: [...words, ...positionals.map(() => "1")],
      // Index in argv of each required positional, by its name.
      names: [...words.map(() => ""), ...positionals.map((p) => p.replace(/[<>.]/g, ""))],
    };
  });
  const baseline = await parseFixing(base);
  const cases = commands.flatMap((c, i) =>
    c.options.map((o) => ({ c, o, before: baseline[i], base: base[i] })),
  );
  const parsed = await parseFixing(
    cases.map(({ o, base: b }) => ({ argv: [...b.argv, ...optionArgv(o)], names: b.names })),
  );

  const dropped = cases.flatMap(({ c, o, before }, i) => {
    const after = parsed[i];
    if (!before.args) return [`${c.name}: refused with no options: ${before.stderr.trim()}`];
    if (!after.args) return [`${c.name} ${o.flags}: refused: ${after.stderr.trim()}`];
    return JSON.stringify(after.args) === JSON.stringify(before.args)
      ? [`${c.name} ${o.long ?? o.flags}`]
      : [];
  });
  expect(dropped).toEqual([]);
});
