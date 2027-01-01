// Quiet and busy rows for the Workspaces view, shaped as the daemon's `status` and `resources` tools
// answer: the render snapshots draw them (SW-1019) and the fixture dev host serves them (SW-1020).
const NOW = new Date("2026-11-22T12:00:00Z");
const ago = (min) => new Date(NOW.getTime() - min * 60_000).toISOString();
const LABEL = {
  idle: "Idle",
  testing: "Running tests",
  tool: "Running a tool",
  thinking: "Thinking",
  queued: "Waiting for capacity",
};

const status = (name, { agent = "idle", activity = "idle", question = null, ...over } = {}) => ({
  name,
  project: `werkmeister-${name}`,
  state: "down",
  running: 0,
  total: 0,
  slot: null,
  ports: null,
  services: [],
  claude: { state: null },
  stage: null,
  phase: null,
  autonomous: false,
  lastActivity: null,
  workspaceState: {
    phase: { id: "building", label: "Building", stage: null },
    activity: { id: activity, label: LABEL[activity], since: ago(3), session: null },
    needs: question
      ? [
          {
            id: "question:s",
            kind: "question",
            what: question,
            since: ago(25),
            action: "Answer it",
            source: "session",
          },
        ]
      : [],
    agent: { id: agent, since: question ? ago(25) : null },
  },
  ...over,
});

const up = (running, total = running) => ({
  state: running === total ? "up" : "partial",
  running,
  total,
  services: ["api", "web", "db", "worker"]
    .slice(0, total)
    .map((name, i) => ({ name, state: i < running ? "healthy" : "down" })),
});
const at = (index) => ({
  stage: { index, total: 4, name: ["research", "spec", "implement", "propose"][index - 1] },
});
const pr = (n, over = {}) => ({
  url: `https://github.com/o/werkmeister/pull/${n}`,
  state: "OPEN",
  ci: "pass",
  failingChecks: 0,
  mergeable: "MERGEABLE",
  ...over,
});

const out = (stage, file, proposed = false) => ({ stage, file, proposed });

const QUIET = {
  statuses: [
    status("sw-101-login", { ...up(2), agent: "working", activity: "testing" }),
    status("sw-102-docs"),
  ],
  infra: {
    state: "up",
    running: 2,
    total: 2,
    services: [
      { name: "caddy", state: "healthy" },
      { name: "registry", state: "healthy" },
    ],
  },
  prs: {},
  host: { load: [1.2, 1.1, 0.9], cores: 10, featureCpuPercent: 30 },
};

const BUSY = {
  statuses: [
    status("sw-201-checkout-flow-rewrite", {
      ...up(4),
      ...at(4),
      agent: "needs-you",
      question: "Ship the migration now or after the release?",
    }),
    status("sw-202-search", { ...up(1, 3), agent: "needs-you", question: "Which port?" }),
    status("sw-203-billing", {
      ...up(2),
      ...at(1),
      agent: "needs-you",
      question: "Keep the old webhook?",
    }),
    status("sw-204-mobile-auth", { ...up(3), ...at(3), agent: "working", activity: "testing" }),
    status("sw-205-notifications", { ...up(2), ...at(2), agent: "working", activity: "tool" }),
    status("sw-206-reports", { ...up(2), ...at(4), agent: "working", activity: "thinking" }),
    status("sw-207-queue-a", { ...at(1), agent: "working", activity: "queued" }),
    status("sw-208-queue-b", { agent: "working", activity: "queued" }),
    status("sw-209-shipped", { agent: "done", finishedStages: 4 }),
  ],
  infra: {
    state: "partial",
    running: 2,
    total: 4,
    services: [
      { name: "caddy", state: "down" },
      { name: "registry", state: "healthy" },
      { name: "k8s-forwards", state: "starting" },
      { name: "jaeger", state: "running" },
    ],
  },
  prs: {
    "sw-201-checkout-flow-rewrite": [pr(301, { ci: "fail", failingChecks: 3 })],
    "sw-204-mobile-auth": [pr(302, { mergeable: "CONFLICTING" }), pr(303, { state: "MERGED" })],
    "sw-205-notifications": [pr(304, { ci: "pending" })],
  },
  // SW-1508: the poll's stageOutputs, a long run and a short one, each with a gate waiting.
  outputs: {
    "sw-201-checkout-flow-rewrite": [
      out("01_research", "decisions.md"),
      out("01_research", "inventory.md"),
      out("02_spec", "spec.md"),
      out("03_implement", "exercise.md"),
      out("03_implement", "review.md"),
      out("04_propose", "pr-api.md", true),
      out("04_propose", "pr-web.md", true),
    ],
    "sw-203-billing": [
      out("01_research", "decisions.md", true),
      out("01_research", "inventory.md"),
    ],
  },
  host: { load: [14.5, 12.1, 9.8], cores: 10, featureCpuPercent: 85 },
};

/** SW-1642: the rows with a branch to review, and their code repos. */
export const REVIEWS = {
  "sw-101-login": ["api"],
  "sw-201-checkout-flow-rewrite": ["api"],
  "sw-203-billing": ["api", "web"],
};

/** A repo as `loadReview` answers it, from `[sha, subject, [[status, path, oldPath?], …]]` per commit. */
export function reviewRepo(repo, commits, error) {
  const r = { kind: "repo", repo, dir: `/fixture/${repo}`, commits: [], error };
  for (const [sha, subject, changes] of commits) {
    const commit = { kind: "commit", repo: r, sha, subject, message: subject, files: [] };
    for (const [status, path, oldPath = path] of changes)
      commit.files.push({
        kind: "file",
        commit,
        path,
        oldPath,
        status,
        changeId: `${repo} ${sha} ${path}`,
      });
    r.commits.push(commit);
  }
  return r;
}

const review = (repos, over = {}) => ({
  repos,
  ticks: new Set(),
  open: false,
  openCommits: new Set(),
  ...over,
});
const API = reviewRepo("api", [
  ["1111111111", "SW-1 session: return when it expires", [["M", "src/session.py"]]],
  [
    "2222222222",
    "SW-2 docs: rename the session page, drop the legacy file",
    [
      ["A", "docs/expiry.md"],
      ["A", "docs/a-folder-with-a-long-name/ThePictureOfTheSessionTimelineInFull.png"],
      ["R", "docs/sessions.md", "docs/old name.md"],
      ["D", "legacy.txt"],
    ],
  ],
  ["3333333333", "session: name the lifetime", [["M", "src/session.py"]]],
]);
/** SW-1749: one review open, a commit unfolded and a file on show; one closed, over two repos. */
BUSY.reviews = {
  "sw-201-checkout-flow-rewrite": review([API], {
    open: true,
    openCommits: new Set(["api/2222222222"]),
    ticks: new Set(["api 1111111111 src/session.py", "api 2222222222 docs/expiry.md"]),
    current:
      "api/2222222222/docs/a-folder-with-a-long-name/ThePictureOfTheSessionTimelineInFull.png",
  }),
  "sw-203-billing": review([
    API,
    reviewRepo("web", [["4444444444", "web: ask again after a day", [["M", "app.ts"]]]]),
  ]),
};

/** `quiet` or `busy`: the `status` reply (statuses, infra), PR inputs and reviews by workspace, the host and the clock. */
export function snapshot(kind) {
  const s = { quiet: QUIET, busy: BUSY }[kind];
  if (!s) throw new Error(`no snapshot "${kind}": quiet or busy`);
  return { ...s, now: NOW };
}
