// Every read-only tool's structuredContent against its outputSchema (SW-229). The SDK
// client validates only after tools/list, which is how container agents call: SW-184's
// strict `status` schema rejected every result there while tests that skip the list passed.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  useDockerEngine,
  withFakeGh,
  withSandboxHome,
} from "../../packages/werkmeister-core/test/fixtures.mjs";

useDockerEngine();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-output-schema-"));
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME);

// A fake Engine with no containers, so `status` never needs a real daemon.
const sock = path.join(tmp, "docker.sock");
const engine = http.createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end("[]");
});
await new Promise((resolve) => engine.listen(sock, resolve));
process.env.DOCKER_HOST = `unix://${sock}`;

after(() => {
  engine.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const { createServer } = await import("./dist/main.js");

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "output-schema.test", version: "0" });
  await client.connect(clientSide);
  return client;
}

// Fixture values for required or workspace-scoped arguments; which tools run comes from tools/list.
const ARGS = {
  issue: { ref: "none" },
  "issue-form-data": { ref: "none" },
  "issue-statuses": { refs: [] },
  "workspace-usage": { workspace: "alpha" },
  "claude-transcript": { workspace: "alpha" },
  "claude-turn-status": { workspace: "alpha" },
  "relay-check": { workspace: "alpha", sentAt: "2026-11-02T13:56:26Z", text: "continue" },
};

test("every tool says whether it is read-only", async () => {
  const { tools } = await (await connect()).listTools();
  for (const t of tools) {
    assert.equal(typeof t.annotations?.readOnlyHint, "boolean", `${t.name}: set readOnlyHint`);
  }
});

test("workspace-pr's outputSchema has every field of gatePrs's gates (SW-1491)", async () => {
  const { tools } = await (await connect()).listTools();
  const { outputSchema } = tools.find((t) => t.name === "workspace-pr");
  const gate = outputSchema.properties.gates.items;
  assert.deepEqual(Object.keys(gate.properties), ["pr", "ok", "checks"]);
  const check = gate.properties.checks.items;
  assert.deepEqual(Object.keys(check.properties), ["name", "ok", "detail", "retry"]);
  assert.deepEqual(check.required, ["name", "ok", "detail"]);
  assert.ok(!outputSchema.required.includes("gates"));
});

test("every read-only tool's structuredContent matches its outputSchema after tools/list", async () => {
  const root = path.join(tmp, "ws");
  fs.mkdirSync(path.join(root, "alpha"), { recursive: true });
  await withSandboxHome(
    () =>
      withFakeGh({}, async () => {
        // A transcript, so workspace-usage's session rows are checked against the schema too.
        const projects = path.join(process.env.HOME, ".claude", "projects");
        const proj = path.join(projects, path.join(root, "alpha").replace(/[^a-zA-Z0-9]/g, "-"));
        fs.mkdirSync(proj, { recursive: true });
        const turn = (ts) =>
          JSON.stringify({
            type: "assistant",
            timestamp: ts,
            message: { model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1 } },
          });
        fs.writeFileSync(
          path.join(proj, "s1.jsonl"),
          `${turn("2026-11-20T10:00:00.000Z")}\n${turn("2026-11-20T10:02:00.000Z")}\n`,
        );
        const client = await connect();
        const { tools } = await client.listTools();
        const covered = tools.filter((t) => t.outputSchema && t.annotations?.readOnlyHint);
        for (const name of ["status", "resources", "intercepts"]) {
          assert.ok(
            covered.some((t) => t.name === name),
            `${name} is covered`,
          );
        }
        for (const { name } of covered) {
          // callTool rejects with -32602 when structuredContent doesn't match the schema.
          const r = await client
            .callTool({ name, arguments: ARGS[name] ?? {} })
            .catch((e) => assert.fail(`${name}: ${e.message}`));
          // The SDK skips validation on an error result, so an error would hide drift.
          assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
          if (name === "workspace-usage") {
            assert.equal(r.structuredContent.activeMinutes, 2);
            assert.equal(r.structuredContent.sessions[0].activeMinutes, 2);
          }
        }
      }),
    {
      config: `paths:\n  workspaces_root: ${root}\nprojects:\n  acme:\n    tracker: { id: github, org: acme }\n    default: true\n`,
    },
  );
});

test("intercepts without a telepresence binary is not an error and matches its schema", async () => {
  const root = path.join(tmp, "ws-no-tp");
  fs.mkdirSync(root, { recursive: true });
  const emptyBin = fs.mkdtempSync(path.join(tmp, "empty-bin-"));
  const prevPath = process.env.PATH;
  await withSandboxHome(
    async () => {
      const client = await connect();
      await client.listTools(); // the SDK validates a result only after tools/list
      process.env.PATH = emptyBin;
      try {
        const r = await client.callTool({ name: "intercepts", arguments: {} });
        assert.ok(!r.isError, JSON.stringify(r.content));
        assert.equal(r.structuredContent.installed, false);
        assert.deepEqual(r.structuredContent.intercepts, []);
      } finally {
        process.env.PATH = prevPath;
      }
    },
    { config: `paths:\n  workspaces_root: ${root}\n` },
  );
});

test("project-add, project-default and project-remove match their schemas; a Jira site needs the CLI's token", async () => {
  const root = path.join(tmp, "ws-projects");
  fs.mkdirSync(root, { recursive: true });
  await withSandboxHome(
    async () => {
      const client = await connect();
      await client.listTools(); // the SDK validates a result only after tools/list
      const call = (name, args) => client.callTool({ name, arguments: args });
      const jira = await call("project-add", {
        name: "acme",
        jiraSite: "acme.atlassian.net",
        email: "a@acme.com",
      });
      assert.ok(jira.isError);
      assert.match(jira.content[0].text, /werkmeister project add acme --jira-site/);
      for (const [name, args] of [
        ["project-add", { name: "web", githubOrg: "acme", repos: ["acme/web"] }],
        ["project-add", { name: "api", githubOrg: "acme", default: true }],
        ["project-default", { name: "web" }],
        ["project-remove", { name: "api" }],
      ]) {
        const r = await call(name, args);
        assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
      }
      const { structuredContent } = await call("project-list", {});
      assert.deepEqual(structuredContent.projects, [
        { name: "web", tracker: "github", org: "acme", repos: ["acme/web"], default: true },
      ]);
    },
    { config: `paths:\n  workspaces_root: ${root}\n` },
  );
});

test("project-list shows a project's known-issues key (SW-1557)", async () => {
  await withSandboxHome(
    async () => {
      const client = await connect();
      await client.listTools(); // the SDK validates a result only after tools/list
      const r = await client.callTool({ name: "project-list", arguments: {} });
      assert.ok(!r.isError, JSON.stringify(r.content));
      assert.equal(r.structuredContent.projects[0].knownIssues, "KI");
    },
    {
      config:
        "projects:\n  sw: { tracker: { id: jira, site: acme.atlassian.net, email: a@acme.com, project: SW }, known_issues: KI }\n",
    },
  );
});

test("project-add of a shared project needs its name and email, and stores only the email (SW-1597)", async () => {
  await withSandboxHome(async (home) => {
    const org = path.join(home, "standards", ".werkmeister");
    fs.mkdirSync(org, { recursive: true });
    fs.writeFileSync(
      path.join(org, "projects.yaml"),
      "projects:\n  sw: { tracker: { id: jira, site: acme.atlassian.net, project: SW } }\n",
    );
    const client = await connect();
    const add = () =>
      client.callTool({ name: "project-add", arguments: { name: "sw", email: "a@acme.com" } });
    const noToken = await add();
    assert.ok(noToken.isError);
    assert.match(noToken.content[0].text, /acme\.atlassian\.net has no Jira API token/);
    fs.writeFileSync(path.join(home, "secrets.env"), "JIRA_API_TOKEN_ACME_ATLASSIAN_NET=tok1\n");
    // The default first: it leaves an entry with no email, which the add then completes.
    const d = await client.callTool({ name: "project-default", arguments: { name: "sw" } });
    assert.ok(!d.isError, JSON.stringify(d.content));
    const r = await add();
    assert.ok(!r.isError, JSON.stringify(r.content));
    assert.deepEqual(r.structuredContent.projects, [
      {
        name: "sw",
        tracker: "jira",
        site: "https://acme.atlassian.net",
        email: "a@acme.com",
        key: "SW",
        default: true,
      },
    ]);
    const cfg = fs.readFileSync(path.join(home, "config.yaml"), "utf8");
    assert.match(
      cfg,
      /projects:\n {2}sw:\n {4}default: true\n {4}tracker:\n {6}email: a@acme\.com\n$/,
    );
  });
});
