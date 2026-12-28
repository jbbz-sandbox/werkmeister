/** The copy and logic of the home page's Follow a ticket and Feature routing sections (SW-1509), kept in step with
 *  docs/icm-workflows.md and docs/workspace-lifecycle.md by home-sections.test.mjs. */
export const STAGES = [
  {
    name: "Research",
    title: "Find out what the ticket touches",
    body: "The agent gets its own workspace: a git worktree, a branch and room for containers. It reads the code and lists every open question, each with a recommended answer.",
    gate: "You answer the open questions.",
    folder: "01_research",
    writes: "decisions.md",
    issue: "In Progress",
  },
  {
    name: "Spec",
    title: "Agree the plan before the code",
    body: "Your answers become a plan: the files to change, the tests to add, and how each acceptance criterion gets proved.",
    gate: "You approve the plan.",
    folder: "02_spec",
    writes: "spec.md",
    issue: "In Progress",
  },
  {
    name: "Build",
    title: "Write it, then prove it runs",
    body: "The agent writes the code and its tests, and exercises the change in the workspace's own containers. A fresh agent reviews the result.",
    gate: "You decide whether it's right.",
    folder: "03_implement",
    writes: "review.md",
    issue: "In Progress",
  },
  {
    name: "Review",
    title: "Pass the PR gate, then open the pull request",
    body: "The agent writes one PR file per repo. The PR gate reruns the checks, and the pull request opens only when they pass.",
    gate: "You approve the PR file, then review and merge.",
    folder: "04_propose",
    writes: "pr-<repo>.md",
    issue: "In Review",
  },
  {
    name: "Close",
    title: "Keep the record, clear the site",
    body: "Once the change ships, a short post-mortem turns what went wrong into a change to the next run. Then the worktree and containers go, and the run's record stays on its own branch.",
    gate: "You agree what changes, and say when to close.",
    folder: "none",
    writes: "postmortem.md",
    issue: "Done",
  },
];

/** Two example features, each running only the service it changes. */
export const FEATURES = [
  { name: "checkout-retry", slot: 1, services: ["checkout"] },
  { name: "search-filter", slot: 2, services: ["search", "catalog"] },
];
export const SERVICES = ["checkout", "search", "catalog"];

/** Where Caddy sends a request for *service* that carries *feature*'s cookie. */
export function route(feature, service) {
  const local = feature.services.includes(service);
  return {
    host: `${service}.local.werkmeister.io`,
    cookie: `X-Feature=${feature.name}`,
    local,
    target: local ? `${feature.name}-${service}` : `${service} baseline`,
    where: local ? `slot ${feature.slot}` : "shared by every feature",
    says: local
      ? `${feature.name} runs ${service}, so its own container answers.`
      : `${feature.name} doesn't run ${service}, so the shared baseline answers.`,
  };
}
