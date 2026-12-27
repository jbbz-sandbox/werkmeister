// A GitHub project with no org or repos (a catch-all) swaps the workspace's ticket
// prompt, its CLAUDE.md link, and where the issues guide sends app-code issues: the
// GitHub issues of every repo in the services registry.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cloneOrigins, withFakeGh, withSandboxHome } from "./fixtures.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "issue-tracker-"));
// Each registry repo's owner is its clone's origin: no machine-wide org.
const repos = cloneOrigins(path.join(dir, "repos"), { web: "acme/web", api: "acme/api" });
const GH = "projects:\n  gh: { tracker: { id: github } }\n";
const githubConfig = `paths:\n  repos_root: ${repos}\n${GH}`;
writeFileSync(path.join(dir, "config.yaml"), githubConfig);
writeFileSync(path.join(dir, "services.yaml"), "services: {}\nrepos:\n  web: {}\n  api: {}\n");
process.env.WERKMEISTER_CONFIG_FILE = path.join(dir, "config.yaml");
process.env.WERKMEISTER_SERVICES_YAML = path.join(dir, "services.yaml");

const it = await import("../dist/issue_tracker.js");
const { wizardPrompts } = await import("../dist/workspace_prompts.js");
const { buildIssuesReportMd } = await import("../dist/issues_report.js");

test("github tracker spans every registry repo, each under its clone's origin owner", () => {
  assert.equal(it.resolveProject().tracker, "github");
  assert.deepEqual(it.githubIssueRepos(), ["acme/api", "acme/web"]);
});

test("refs normalize, slug, and link", () => {
  assert.equal(it.normalizeGithubIssue("api#7"), "acme/api#7");
  assert.equal(it.normalizeGithubIssue("https://github.com/o/r/issues/9"), "o/r#9");
  const gh = it.issueTracker();
  assert.equal(gh.id, "github");
  assert.equal(gh.slug("acme/my_api#7"), "my-api-7");
  assert.equal(gh.parseRef("api#7"), "acme/api#7");
  assert.equal(gh.parseRef("Refs: acme/api#12 and more"), "acme/api#12");
  assert.equal(gh.parseRef("jayboyer/proj-12-thing"), null);
  assert.deepEqual(it.issueLink({ ISSUE_ID: "acme/api#7" }), [
    "acme/api#7",
    "https://github.com/acme/api/issues/7",
  ]);
  // Pre-rename .env keys still link.
  assert.deepEqual(it.issueLink({ GITHUB_ISSUE: "acme/api#7" }), [
    "acme/api#7",
    "https://github.com/acme/api/issues/7",
  ]);
  const jira = it.trackerById("jira");
  assert.equal(jira.parseRef("https://x.atlassian.net/browse/proj-12?x=1"), "PROJ-12");
  assert.equal(jira.parseRef("jayboyer/proj-12-thing"), "PROJ-12");
  assert.equal(jira.url("PROJ-1"), null); // no jira.base_url
});

test("workspace.yml issue refs: issue_id, else the pre-rename keys", () => {
  assert.equal(it.issueIdOf({ issue_id: "acme/api#1", jira_id: "PROJ-1" }), "acme/api#1");
  assert.equal(it.issueIdOf({ jira_id: "PROJ-1" }), "PROJ-1");
  assert.equal(it.issueIdOf({ github_issue: "acme/api#2" }), "acme/api#2");
  assert.equal(it.issueIdOf(null), "");
});

test("issueRefsOf: the issue, then each group member once; none without an issue (SW-500)", () => {
  assert.deepEqual(it.issueRefsOf({ issue_id: "P-1" }), ["P-1"]);
  assert.deepEqual(it.issueRefsOf({ issue_id: "P-1", group: ["P-2", "P-1", " P-3 "] }), [
    "P-1",
    "P-2",
    "P-3",
  ]);
  assert.deepEqual(it.issueRefsOf({ issue_id: "P-1", group: "P-2, P-3" }), ["P-1", "P-2", "P-3"]);
  assert.deepEqual(it.issueRefsOf({ group: ["P-2"] }), []);
});

// The label stays "Issue" on every tracker (docs/ui-spec.md); the example names the format.
test("the wizard's issue prompt takes the project's tracker's example", () => {
  const p = wizardPrompts();
  assert.equal(p[0].key, "issue_id");
  assert.equal(p[0].label, "Issue");
  assert.equal(p[0].placeholder, it.issueTracker().refExample);
  assert.ok(!p.some((x) => x.key === "jira_id" || x.key === "github_issue"));
});

test("a briefing carries title, meta, description and the non-blank comments", () => {
  const b = it.issueBriefing({
    ref: "PROJ-1",
    title: "Do the thing",
    status: "In Progress",
    type: "Story",
    assignee: "Jay",
    description: "Long body",
    comments: [
      { author: "A", created: "2026-07-01T00:00:00Z", body: "first" },
      { author: "unknown", body: "no date" },
    ],
  });
  assert.match(b, /^PROJ-1: Do the thing/);
  assert.match(b, /Status: In Progress · Type: Story · Assignee: Jay/);
  assert.match(b, /Description:\nLong body/);
  assert.match(b, /- \[A 2026-07-01\] first/);
  assert.match(b, /- \[unknown\] no date/);
  assert.equal(it.issueBriefing({ ref: "PROJ-2" }), "PROJ-2: (no title)");
});

test("a briefing marks a capped description; full: true prints all of it (SW-324)", () => {
  const description = "x".repeat(5853);
  const capped = it.issueBriefing({ ref: "P-1", description });
  assert.match(capped, /\[cut: 1853 more characters not shown\]$/);
  assert.ok(!capped.includes("x".repeat(4001)));
  const full = it.issueBriefing({ ref: "P-1", description }, { full: true });
  assert.ok(full.endsWith(description));
  assert.doesNotMatch(full, /cut:/);
});

test("the issues guide routes app-code issues to the registry repos", () => {
  const md = buildIssuesReportMd("ws");
  assert.match(md, /one of `acme\/api`, `acme\/web`/);
  assert.match(md, /gh issue list -R <owner>\/<repo>/);
});

// The Jira filing-guide row a JIT workspace gets (strategy-jit's snapshot has no Jira project): the issue's
// key and its project's site, filed with `issue create --project <KEY>`, which files on that project's site.
test("the issues guide routes a Jira workspace's app-code issues to its key, on its project's site", () => {
  const client = { name: "client", tracker: "jira", scope: { site: "https://b.atlassian.net" } };
  const md = buildIssuesReportMd("ws", "CL-12", it.projectTracker(client));
  assert.match(
    md,
    /^\| app code in a worktree \| Jira, project `CL` \(https:\/\/b\.atlassian\.net\) \| `werkmeister issue create --project CL --type <type> --title "<title>" --body-file <file> \[--relates <issue>\] \[--component <name>\] \[--blocks <issue>\] \[--blocked-by <issue>\]`; pass `--relates CL-12` for a follow-up from this run; .* \|$/m,
  );
  assert.match(
    md,
    /JQL `project = CL AND text ~ "<keywords>"`, then JQL `project = CL AND text ~ "ws"`/,
  );
});

// SW-898: an existing problem fixed here gets an open ticket first, cited in the commit and the PR.
test("the issues guide asks for a ticket before fixing an existing problem here", () => {
  const md = buildIssuesReportMd("ws", "", it.trackerById("jira"));
  assert.match(
    md,
    /^- \*\*Existing — .*Before fixing one here \(a flaky test you trip over, say\), search the tracker for an open ticket on it \(How, step 1\) and file one first if there is none; name its key in the commit message and the PR, and add it to the PR's group or comment on it, so its status moves with the PR\.$/m,
  );
});

test("the issues guide maps each type to a label, the tracker's type and a template", () => {
  const md = buildIssuesReportMd("ws", "", it.trackerById("jira"));
  assert.match(md, /^\| bug \| .* \| `--label bug` \| Bug \|$/m);
  assert.match(md, /^\| feature \| .* \| `--label enhancement` \| Story \|$/m);
  assert.match(
    md,
    /^\| task \| .*`--label task`.*`gh label create task -R <owner>\/<repo> --color ededed --force`.* \| Task \|$/m,
  );
  assert.match(md, /- \*\*Type:\*\* bug\n/);
  // SW-400: observations and inferences go in separate sections.
  assert.match(
    md,
    /\*\*Actual\*\* \(observed only; mark anything inferred, or "read from code, not run"\)/,
  );
  assert.match(md, /\*\*Suspected cause[^\n]*inferences go here/);
  assert.match(
    md,
    /- \*\*Type:\*\* feature \| task\n[\s\S]*\*\*Ask\*\*[\s\S]*\*\*Why\*\*[\s\S]*\*\*Where to change\*\*[\s\S]*\*\*Done when\*\*/,
  );
});

test("by default werkmeister issues go to GitHub, with labels, whatever the tracker", () => {
  for (const t of [it.trackerById("github"), it.trackerById("jira")]) {
    const md = buildIssuesReportMd("ws", "PROJ-1", t);
    assert.match(
      md,
      /^\| the `werkmeister` tool: .* \| `gh issue create -R jbbz-sandbox\/werkmeister --label <label>` \|$/m,
    );
    assert.match(md, /\| GitHub label \|/);
  }
});

// SW-434: a keyword search missed a duplicate filed from the same review; the workspace name finds it.
test("the search step also searches by the workspace's name, on both trackers", () => {
  const search = (t) =>
    buildIssuesReportMd("sw-9-x", "PROJ-1", t)
      .split("\n")
      .find((l) => l.startsWith("1. Search first"));
  const gh = search(it.trackerById("github"));
  assert.match(gh, /--search "<keywords>".*--search "sw-9-x"/);
  const jira = search(it.trackerById("jira"));
  assert.match(jira, /text ~ "<keywords>"`, then JQL `project = PROJ AND text ~ "sw-9-x"`/);
  assert.match(jira, /Werkmeister issues: .*--search "<keywords>".*--search "sw-9-x"/);
});

test("werkmeister_issues_project sends werkmeister issues to that Jira project, on its project's site", async () => {
  await withSandboxHome(
    async () => {
      const sw = { name: "sw", tracker: "jira", scope: { site: "https://x.atlassian.net" } };
      const md = buildIssuesReportMd("ws", "PROJ-1", it.projectTracker(sw));
      assert.match(
        md,
        /^\| the `werkmeister` tool: .* \| Jira, project `SW` \(https:\/\/w\.atlassian\.net\) \| `werkmeister issue create --project SW --type <type> --title "<title>" --body-file <file> \[--relates <issue>\] \[--component <name>\] .*`; pass `--relates PROJ-1` for a follow-up from this run; pass `--component`, .* \|$/m,
      );
      assert.match(
        md,
        /^\| app code in a worktree \| Jira, project `PROJ` .* `werkmeister issue create --project PROJ /m,
      );
      assert.match(
        md,
        /JQL `project = PROJ AND text ~ "<keywords>"`.*\(Werkmeister issues: JQL `project = SW AND /,
      );
      assert.doesNotMatch(md, /gh issue|GitHub label/);
      assert.match(
        md,
        /^\| bug \| something behaves wrong today \(a command fails, a contract or doc misleads, a check misses\), even when the fix reads as "make X do Y" \| Bug \|$/m,
      );
    },
    {
      config: `overrides:\n  werkmeister_issues_project: sw\nprojects:\n  main: { tracker: { id: jira, site: w.atlassian.net, email: a@b.c }, default: true }\n`,
    },
  );
});

test("github checkAuth: signed in, signed out, no repo access", async () => {
  // SW-512: checkAuth's 15 s per-gh-call timeout; the fake gh is a node start, which took over 15 s at load ~270 on 12 cores.
  const prevScale = process.env.WERKMEISTER_TIMEOUT_SCALE;
  process.env.WERKMEISTER_TIMEOUT_SCALE = "4";
  try {
    await withSandboxHome(
      async () => {
        const t = it.issueTracker();
        await withFakeGh({ auth: 0 }, async () =>
          assert.deepEqual(await t.checkAuth(), { ok: true, who: "octo", fix: "" }),
        );
        await withFakeGh({ auth: 1 }, async () =>
          assert.deepEqual(await t.checkAuth(), {
            ok: false,
            reason: "not signed in",
            fix: "gh auth login",
          }),
        );
      },
      { config: GH },
    );
    await withSandboxHome(
      async () => {
        const t = it.issueTracker();
        await withFakeGh({ auth: 0, repoView: 1 }, async () =>
          assert.deepEqual(await t.checkAuth(), {
            ok: false,
            who: "octo",
            reason: "can't read acme/api",
            fix: "gh auth refresh -s repo",
          }),
        );
      },
      { config: githubConfig, services: "services: {}\nrepos:\n  web: {}\n  api: {}\n" },
    );
  } finally {
    if (prevScale === undefined) delete process.env.WERKMEISTER_TIMEOUT_SCALE;
    else process.env.WERKMEISTER_TIMEOUT_SCALE = prevScale;
  }
});

test("github updateIssue: a status label is created when the repo lacks it, then added (#156)", async () => {
  const t = it.issueTracker();
  for (const labels of [[], ["In Development"]]) {
    await withFakeGh({ labels }, async (bin) => {
      await t.updateIssue("acme/api#12", { status: "In Development" });
      await t.updateIssue("acme/api#12", { status: "In Development" });
      const calls = readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
        .trim()
        .split("\n");
      assert.deepEqual(calls.slice(0, 2), [
        "label create In Development -R acme/api --color 1D76DB --force",
        "issue edit 12 -R acme/api --add-label In Development",
      ]);
    });
  }
});

test("github updateIssue: a status: label replaces the other status: labels and is created if missing (SW-27)", async () => {
  const t = it.issueTracker();
  const issue = {
    labels: [{ name: "bug" }, { name: "status: in progress" }, { name: "Status: Blocked" }],
  };
  await withFakeGh({ issue, labels: ["bug", "status: in progress"] }, async (bin) => {
    await t.updateIssue("acme/api#12", { status: "status: in review" });
    const calls = readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
      .trim()
      .split("\n");
    assert.deepEqual(calls, [
      "issue view 12 -R acme/api --json labels",
      "label create status: in review -R acme/api --color 1D76DB --force",
      "issue edit 12 -R acme/api --add-label status: in review --remove-label status: in progress,Status: Blocked",
    ]);
  });
});

test("github updateIssue: done closes as completed, not planned closes as not planned", async () => {
  const t = it.issueTracker();
  await withFakeGh({}, async (bin) => {
    await t.updateIssue("acme/api#12", { status: "closed", comment: "Shipped: v1 — u" });
    await t.updateIssue("acme/api#12", { status: "not planned" });
    const calls = readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
      .trim()
      .split("\n");
    assert.deepEqual(calls, [
      "issue close 12 -R acme/api --reason completed",
      "issue comment 12 -R acme/api --body Shipped: v1 — u",
      "issue close 12 -R acme/api --reason not planned",
    ]);
  });
});

test("github updateIssue open: drops every status: label, reopens only a closed issue (SW-1320)", async () => {
  const t = it.issueTracker();
  const calls = async (issue) =>
    withFakeGh({ issue }, async (bin) => {
      await t.updateIssue("acme/api#12", { status: "open" });
      return readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
        .trim()
        .split("\n");
    });
  assert.deepEqual(
    await calls({ state: "OPEN", labels: [{ name: "bug" }, { name: "status: in progress" }] }),
    [
      "issue view 12 -R acme/api --json labels,state",
      "issue edit 12 -R acme/api --remove-label status: in progress",
    ],
  );
  assert.deepEqual(await calls({ state: "CLOSED", labels: [] }), [
    "issue view 12 -R acme/api --json labels,state",
    "issue reopen 12 -R acme/api",
  ]);
  // An unreadable issue is an error, not a silent "→ open" (review).
  await withFakeGh({ issue: null }, () =>
    assert.rejects(t.updateIssue("acme/api#12", { status: "open" }), /could not read acme\/api#12/),
  );
});

test("github fetchIssue: labels, and closed reads as the done category", async () => {
  const t = it.issueTracker();
  await withFakeGh(
    { issue: { title: "t", state: "CLOSED", labels: [{ name: "status: in review" }] } },
    async () => {
      const i = await t.fetchIssue("acme/api#12");
      assert.equal(i.statusCategory, "done");
      assert.deepEqual(i.labels, ["status: in review"]);
    },
  );
});

test("jira checkAuth: no token, or a placeholder one, for the site is not ok and names the fix", async () => {
  const saved = Object.fromEntries(
    ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"].map((k) => [k, process.env[k]]),
  );
  for (const k of Object.keys(saved)) delete process.env[k];
  const sw = {
    name: "sw",
    tracker: "jira",
    scope: { site: "https://x.atlassian.net", email: "a@b.c" },
  };
  const failed = {
    ok: false,
    reason: "no API token for https://x.atlassian.net",
    fix: "werkmeister project add sw",
  };
  try {
    await withSandboxHome(async (home) => {
      const t = it.projectTracker(sw);
      assert.equal(t.url("SW-1"), "https://x.atlassian.net/browse/SW-1");
      assert.deepEqual(await t.checkAuth(), failed);
      writeFileSync(
        path.join(home, "secrets.env"),
        "JIRA_API_TOKEN_X_ATLASSIAN_NET=PASTE_TOKEN_HERE\n",
      );
      assert.deepEqual(await t.checkAuth(), failed);
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
});

// SW-948: issue.ts refuses an autonomous body file outside the workspace, stdin included.
test("the issues guide says where an autonomous workspace's --body-file must live (SW-948)", () => {
  for (const t of [undefined, it.trackerById("jira")])
    assert.match(
      buildIssuesReportMd("ws", "PROJ-1", t),
      /^2\. .*via `--body-file`\. In an autonomous workspace `werkmeister issue create` takes only a file inside this workspace: not `-` \(stdin\), not a scratchpad or temp path, not under a dot-path \(`\.env\*`, `\.werkmeister\/`\)\.$/m,
    );
});

test("a filing that cites this run's files names the record branch, not the workspace folder (SW-827)", () => {
  const md = buildIssuesReportMd("sw-1-x");
  assert.match(md, /record branch/);
  assert.match(md, /close-out removes/);
});
