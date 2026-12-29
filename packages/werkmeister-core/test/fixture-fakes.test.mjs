// SW-427: the one fake gh and docker, run directly, so a verb change is tested on its own.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

import { startFakeJira, writeFakes } from "../dist/fixture_fakes.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-fakes-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const run = (bin, ...args) => spawnSync(bin, args, { encoding: "utf8" });

test("gh: a label exists once created, unknown verbs fail, every call is logged", () => {
  const f = writeFakes(path.join(tmp, "gh"), { issue: { title: "t" } });
  assert.equal(run(f.gh, "issue", "edit", "1", "-R", "o/a", "--add-label", "x").status, 1);
  assert.equal(run(f.gh, "label", "create", "x").status, 0);
  assert.equal(run(f.gh, "issue", "edit", "1", "-R", "o/a", "--add-label", "x").status, 0);
  assert.deepEqual(JSON.parse(run(f.gh, "issue", "view", "1").stdout), { title: "t" });
  const unknown = run(f.gh, "release", "list");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /fake gh: unhandled: release list/);
  assert.equal(fs.readFileSync(f.ghLog, "utf8").trim().split("\n").length, 5);
});

test("docker: running containers show only to the gate's Names ps", () => {
  const f = writeFakes(path.join(tmp, "docker"), { running: ["demo-lib"] });
  assert.equal(
    run(f.docker, "ps", "--format", "{{.Names}}\t{{.State}}").stdout,
    "demo-lib\trunning\n",
  );
  assert.equal(run(f.docker, "ps", "-aq", "--filter", "label=x").stdout, "");
  assert.equal(run(f.docker, "rm", "x").status, 1);
  assert.match(fs.readFileSync(f.dockerLog, "utf8"), /^ps --format/);
});

test("docker exec: answers 0 by default; with execCwd runs the last argument there (SW-473)", () => {
  const off = writeFakes(path.join(tmp, "exec-off"));
  assert.equal(run(off.docker, "exec", "c", "sh", "-c", "false").status, 0);
  const cwd = path.join(tmp, "exec-cwd");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "marker"), "");
  const on = writeFakes(path.join(tmp, "exec-on"), { execCwd: cwd });
  const pass = run(
    on.docker,
    "exec",
    "c",
    "sh",
    "-c",
    "wrapper",
    "sh",
    "-c",
    "test -f marker && echo ok",
  );
  assert.equal(pass.status, 0);
  assert.equal(pass.stdout, "ok\n");
  assert.equal(run(on.docker, "exec", "c", "sh", "-c", "exit 3").status, 3);
  assert.equal(fs.readFileSync(on.dockerLog, "utf8").trim().split("\n").length, 2);
});

test("docker exec: with execCwd runs the gate's whole tail after --clean-home, its timeout included (SW-1338)", () => {
  const cwd = path.join(tmp, "exec-tail");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "marker"), "");
  const on = writeFakes(path.join(tmp, "exec-tail-fakes"), { execCwd: cwd });
  const tail = (...cmd) =>
    run(on.docker, "exec", "c", "sh", "-c", "wrapper", "with-temp-home", "--clean-home", ...cmd);
  const pass = tail("sh", "-c", "test -f marker && echo ok");
  assert.equal(pass.status, 0);
  assert.equal(pass.stdout, "ok\n");
  assert.equal(tail("timeout", "-k", "1", "1", "sh", "-c", "sleep 30").status, 124);
});

test("jira: a filed issue is found by its text, closed by a transition, and kept off another project's board (SW-1557)", async () => {
  const jira = await startFakeJira();
  after(() => jira.close());
  const at = (p) => `${jira.url}/rest/${p}`;
  const post = (p, body) => fetch(at(p), { method: "POST", body: JSON.stringify(body) });
  const search = async (jql) => {
    const r = await fetch(at(`api/2/search/jql?jql=${encodeURIComponent(jql)}`));
    return (await r.json()).issues.map((i) => i.key);
  };
  const filed = await post("api/2/issue", {
    fields: {
      project: { key: "KI" },
      summary: "proxy stalls",
      description: "seen in ws-a",
      issuetype: { name: "Task" },
    },
  });
  const { key } = await filed.json();
  const open =
    'project = KI AND statusCategory != Done AND text ~ "nothing OR stalls proxy" ORDER BY updated DESC';
  assert.deepEqual(await search(open), [key]);
  assert.ok(jira.calls.includes(`GET /rest/api/2/search/jql ${open}`));
  assert.deepEqual(await search('project = KI AND text ~ "absent" ORDER BY updated DESC'), []);
  const board = await (await fetch(at("agile/1.0/board/7/issue"))).json();
  assert.ok(board.issues.length && board.issues.every((i) => i.key.startsWith("SW-")));
  await post(`api/2/issue/${key}/transitions`, { transition: { id: "4" } });
  assert.deepEqual(await search(open), []);
  assert.deepEqual(await search('project = KI AND text ~ "stalls" ORDER BY updated DESC'), [key]);
});

test("gh pr view: OPEN by default, MERGED with a merge commit on request (SW-482)", () => {
  const view = (world) =>
    JSON.parse(
      run(
        writeFakes(path.join(tmp, `view-${world.prState}`), world).gh,
        "pr",
        "view",
        "u",
        "--json",
        "state",
      ).stdout,
    );
  assert.equal(view({}).state, "OPEN");
  const merged = view({ prState: "MERGED" });
  assert.equal(merged.state, "MERGED");
  assert.equal(merged.mergeCommit.oid.length, 40);
  const mergeSha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(view({ prState: "MERGED", mergeSha }).mergeCommit.oid, mergeSha);
});
