import type { EngineInterface } from "claude-code";

const BLOCKED = { plugin: "werkmeister", key: "stopBlocked" } as const;
const TASKS_SEEN = { plugin: "werkmeister", key: "stopTasksSeen" } as const;

/** A task that never ends (a dev server) must not hide a proposed item for the whole session. */
const HOLD_MS = 60 * 60_000;

/** Whether a background task that a stop first saw under *HOLD_MS* ago still runs. */
async function working($: EngineInterface, tasks: { id: string }[] = []): Promise<boolean> {
  const now = tasks.length ? await $.clock.now() : 0;
  const seen = (await $.state.get(TASKS_SEEN)).value ?? {};
  const running = Object.fromEntries(tasks.map((t) => [t.id, seen[t.id] ?? now]));
  await $.state.set(TASKS_SEEN, running);
  return Object.values(running).some((since) => now - since < HOLD_MS);
}

/**
 * SW-1157: a turn that stops at a human check must not end while a stage output still reads
 * `status: proposed`. sw-404's and sw-783's question calls were interrupted as the session ended,
 * and the gate went unasked. SW-1185: it blocks while any proposed item is left, not only until one
 * question is answered (one answered batch of 4 let 3 more through). With `stop_hook_active` (the
 * agent was already told) it blocks again only while the count keeps falling: a stop with as many
 * left as at the last block is a gate the person deferred, and goes through.
 * Esc on an AskUserQuestion is not covered: Claude Code's docs say Stop does not run on a user
 * interrupt (not checked in a real session, SW-1185), so the contracts' ask-again line covers it.
 * SW-1240: a `pr-*.md` at `status: draft` blocks the same way (SW-955 ended its turn on one, asking
 * nothing). While a gate runs (*gateRunning*) only `proposed` items wait: a draft PR file does not
 * depend on the gate, and its approval is asked even then.
 * SW-1556: they wait the same way, up to *HOLD_MS* for each task, while the session has background
 * work: a stage keeps its output proposed until that work ends, and its end wakes the session to
 * another stop.
 */
export async function stopGuard(
  $: EngineInterface,
  e: { stop_hook_active: boolean; background_tasks?: { id: string }[] },
  root: string | null,
  gateRunning = false,
): Promise<string | null> {
  if (!root) return null;
  const hits: [string, number][] = [];
  const drafts: string[] = [];
  const stages = await $.fs.list(`${root}/stages`).catch(() => []);
  for (const stage of stages
    .filter((s) => s.kind === "dir")
    .map((s) => s.name)
    .sort()) {
    const out = `stages/${stage}/output`;
    const files = await $.fs.list(`${root}/${out}`).catch(() => []);
    for (const f of files.filter((f) => f.kind === "file" && f.name.endsWith(".md"))) {
      const text = await $.fs.read(`${root}/${out}/${f.name}`).catch(() => "");
      const n = text.match(/^status:\s*proposed\b/gm)?.length ?? 0;
      if (n) hits.push([`${out}/${f.name}`, n]);
      // A PR file carries `repo:`, `branch:` or `adopted:` (docs/workspace-lifecycle.md); any other pr-*.md is an ordinary output.
      if (
        f.name.startsWith("pr-") &&
        /^(repo|branch|adopted):/m.test(text) &&
        /^status:\s*draft\b/m.test(text)
      )
        drafts.push(`${out}/${f.name}`);
    }
  }
  // Counts the items that wait too: one freed after a draft was approved must not read as deferred.
  const n = hits.reduce((sum, [, k]) => sum + k, 0) + drafts.length;
  if ((await working($, e.background_tasks)) || gateRunning) hits.length = 0;
  // No progress since the last block (or another hook's block): the person deferred, let it end.
  if (
    !(hits.length + drafts.length) ||
    (e.stop_hook_active && n >= ((await $.state.get(BLOCKED)).value ?? 0))
  ) {
    await $.state.set(BLOCKED, 0);
    return null;
  }
  await $.state.set(BLOCKED, n);
  const p = hits.reduce((sum, [, k]) => sum + k, 0);
  const where = `${p} proposed item${p === 1 ? "" : "s"} in ${hits.map(([f]) => f).join(", ")}: `;
  // An autonomous run's self-check flips its own outputs; only a stop point's question goes to the person.
  const yml = await $.fs.read(`${root}/.werkmeister/workspace.yml`).catch(() => "");
  // SW-1724: asked while a `!` command was pending, the agent opened a question over the prompt it is typed into.
  const parked =
    "If the person parked this, left the review for later or still has to run a `!` command whose result you need, leave it proposed and stop again.";
  const proposed = !p
    ? ""
    : /^autonomous:\s*true\b/m.test(yml)
      ? `${where}flip the ones your self-check settles to decided, and ask only what a person must answer with AskUserQuestion. ${parked}`
      : `${where}walk them with AskUserQuestion (batches of 4, recommended first), then flip each to decided with the approved-in-chat note. ${parked}`;
  // The PR file's approval is the person's in every workspace, so it is never self-flipped.
  const draft = drafts.length
    ? `Draft PR file ${drafts.join(", ")}: ask its approval with AskUserQuestion now, even while \`pr gate --tests\` still runs (say so in the question; \`pr open\` runs the gate again), then set status: approved. If the person still has to run a \`!\` command whose result you need, leave it draft and stop again.`
    : "";
  return [proposed, draft].filter(Boolean).join(" ");
}
