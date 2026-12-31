# Registry fragments

The fields of a repo's registry fragment, `<repo>/.werkmeister/services.yaml`, and how its `test:` and `validate:` are used.

A repo can also ship its own ICM workflows in `<repo>/.werkmeister/workflows/`: see [Adding your own workflow](icm-workflows.md#adding-your-own-workflow).

## Writing a fragment

A fragment is a slice of the registry committed at `<repo>/.werkmeister/services.yaml`. `werkmeister machine detect` writes a first draft of this file for you; see [werkmeister machine detect](cli-reference.md#werkmeister-machine-detect).
For the whole process of adding a repo, with a checklist of common mistakes, see [Setting up a repo](repo-setup.md).
Its JSON Schema is `apps/cli/infra/schemas/services-fragment.schema.json`. `werkmeister machine setup`
offers to map it (and `workspace.schema.json`) in VS Code's user `yaml.schemas` by local
path, which turns on validation through the redhat.vscode-yaml extension. Don't add a
`# yaml-language-server` modeline or a `$schema:` key: the repo is private, so the GitHub
URL 404s, and either one outranks the local mapping (the merge also rejects `$schema:` as
an unexpected top-level key):

```yaml
repo:                             # optional; settings for the whole repo
  standards: [engineering]        # optional; replaces the default coding standards, [] for none. See "Choosing standards"
  standards_remove: [comments]    # optional; standards this repo never gets
  github_ingest:                  # optional; the push events stack `machine setup` signs in to. See github-ingest.md
    broker_url: https://<id>.lambda-url.<region>.on.aws/
    client_id: Iv23...
services:
  my-api:
    path: services/my-api         # within the repo; `.` for the whole repo; a `..` segment fails the merge
    type: api                     # api | web | library | cli | extension
    archetype: node-service       # optional; node-web | react-19 | node-service | node-tool | mcp-client, or one a fragment declares. See "Archetypes"
    test: "npm test"
    validate: "..."               # optional; how a person or agent checks a change by hand (overrides the archetype's). See "Test commands and validation guidance"
    stages:                       # optional; text the matching ICM stage contracts add (overrides the archetype's, per role). See "Stage text"
      research: "..."
    internal_port: 3000           # port the process listens on in-container
    port_offset: 9                # slot-relative host port; unique across ALL repos
    health_endpoint: /health      # or redis | postgres | mysql | "" (TCP-only); unset means /health everywhere
    image: node:22-alpine
    command: "cd services/my-api && exec npm start"
    memory_limit: 1G
    memory_reservation: 256M
    setup_service: my-install     # optional; a key in setup_services: below
    node_modules_volume: node-modules
    feature_router: {}            # optional; opts into Caddy ingress at <service>.<local_domain>
    secrets: [MY_API_KEY]         # optional; keys werkmeister up requires in ~/.werkmeister/secrets.env
setup_services:
  my-install:
    image: node:22-alpine
    command: "npm install"
    node_modules_volume: node-modules
infrastructure: {}                # cluster-forwarded datastores this repo needs (see demo-services)
```

Rules:
- Only `services:`, `setup_services:`, `infrastructure:`, `caches:`, `archetypes:` and a top-level
  `repo:` (settings for the whole repo) may appear. A service's own `repo:` is the checkout's
  directory name, and `repos:` is derived from each service's `path`. An `infrastructure:` entry
  gets the same `repo:`: declare a datastore in the repo that needs it, and only machines that
  develop that repo forward it.
- <code v-pre>{{home}}</code>, <code v-pre>{{repos_root}}</code> and <code v-pre>{{workspaces_root}}</code> expand from the developer's
  `config.yaml`, <code v-pre>{{werkmeister_home}}</code> to the tool's home folder (`~/.werkmeister`, or
  `~/.sandbox` until `werkmeister machine migrate`), and <code v-pre>{{local_domain}}</code> to `ingress.local_domain`; <!-- name-check: ignore -->
  use them instead of absolute paths and hard-coded domains in
  `extra_volumes:` and `environment:`.
- A `secrets:` key resolves from the workspace's `.werkmeister/workspace.yml` `env_vars:` first,
  then `~/.werkmeister/secrets.env` as `<SERVICE>__KEY` (service name uppercased, `-` → `_`,
  e.g. `MY_API__MY_API_KEY`), then plain `KEY`. `WERKMEISTER_MCP_TOKEN` alone falls back to
  `~/.werkmeister/mcp-token`. A value from either file reaches only
  that service, as plain `KEY`, through the git-ignored `<workspace>/.env.<service>`; the
  shared workspace `.env` holds no secrets. An `env_vars:` value also sits in that shared
  `.env`, so every service sees it, and `env_vars:` keys are never namespaced. Namespaced
  keys no service declares (e.g. test logins for agents) reach no container.
  `workspace.yml` is committed to the workspace's record branch and pushed, so keep a secret in
  `secrets.env`. For the same reason `werkmeister workspace init` refuses `env_vars:` in a file
  given with `--config` or `WERKMEISTER_WORKSPACE_CONFIG`; it saves that file's `dev_links:`.
- `unattended_start: <reason>`: an autonomous run gets no pre-approved start or restart
  (`feature up`, `feature up --service`, `docker restart`) for a service whose `extra_volumes` give it the
  docker socket or the werkmeister home, since its `command:` often runs a script the agent can edit. This
  field records why one such service is safe to start anyway. Only the machine registry's value counts
  (synced from the default branch); a branch's own fragment cannot grant it.
- `x-` keys are dropped from the output and exist to hold YAML anchors.
- A duplicate service name, `port_offset` or `k8s_forward_port` across two repos fails the
  merge naming both. `werkmeister registry --check` reports drift.
- Helm charts (`charts/*.values.yaml`) give you `internal_port` (`containerPort`),
  `health_endpoint` (`probePath`) and `k8s_port` (`service.port`); the dev `image`,
  `command`, `port_offset` and the Werkmeister-side `environment` are yours to decide.

Per-machine values (`k8s_context`, a bigger `memory_limit` on your laptop) go in
`~/.werkmeister/services.local.yaml`, which merges last.

## Choosing standards

The standards tree marks some modules `universal:`. They are the default set: a repo gets them until its fragment says otherwise. Two keys on the `repo:` block change that, both lists of `domain:` names:

| Key | What it does |
|---|---|
| `standards` | Replaces the default set. `[]` means no default set. Leave the key out to keep it |
| `standards_remove` | Drops a standard from this repo, whatever asks for it |

To keep everything except the comment rules:

```yaml
repo:
  standards_remove: [comments]
```

**What a repo gets**, in order:

1. `standards`, or the default set when the key is missing.
2. The `standards:` of its services' [archetypes](#archetypes): the services the workspace selects, or all of the repo's when it selects none.
3. The repo's own standards in `.werkmeister/standards/`.
4. Standards whose `task_signatures` match the workspace's task text, only when `standards` is missing.
5. Minus `standards_remove`.

So `standards: []` does not switch off what an archetype asks for. The built-in `node-tool` asks for `engineering`, `testing`, `security`, `typescript` and `cli`. A repo that wants no standards at all removes those by name too, or uses an archetype without `standards:`.

**Several repos in one workspace.** Each repo is resolved on its own and the results are joined, so one repo's opt-out never changes another's rules. A standard that only some of the repos opted out of stays in the workspace's table, and its row names the repos it does not apply to.

**One workspace only.** `standards_override: {add: [...], remove: [...]}` in `.werkmeister/workspace.yml` applies after the repos' choices and can remove any standard.

**Your own standard can't replace a shared one.** A module in `.werkmeister/standards/` with the name of a module in the standards tree is an error in `werkmeister standards check`. Remove the shared one by name and give yours another name. The check also reports a name in either key that no module has.

**When it takes effect.** A workspace reads both keys from its own branch's fragment. For other workspaces, merge the change and run `werkmeister registry sync`. An existing workspace's standards table updates at its next `werkmeister workspace init`. In a JIT workspace the skills and the edit gate update earlier, when its next session starts, so until that init the table can name a skill that is gone.

**Repos from before these keys** need no edit: without the keys they keep the default set. `werkmeister machine detect` writes `standards:` with the default set into a new fragment, marked `# guessed:`, and never adds it to an existing one.

## Archetypes

An archetype is a named set of defaults for one kind of service. A service picks one with `archetype: <name>`. When no built-in one fits, declare your own in the fragment, then run `werkmeister registry sync`:

```yaml
archetypes:
  subgraph:
    standards: [service, testing]
    test: "npm test -w {service}"
    validate: "Query the changed field through the local router and check the response."
    stages:
      implement: "Run supergraph composition and fix its errors before the tests."
services:
  products:
    archetype: subgraph
```

Every field is optional:

| Field | What its services get |
|---|---|
| `standards` | The coding standards to load, by `domain:` |
| `mcp_servers` | MCP servers for the workspace, by their name in the registry's `mcp_servers:`. A fragment can name a server but not define one |
| `test`, `validate` | Defaults for the service's own keys (see "Test commands and validation guidance"). `test: none` is refused here: set it on the service |
| `stages` | Default stage text (see "Stage text") |
| `caches` | Build caches, by their name in `caches:` |
| `skills` | Skills copied into the workspace, by folder name: ones that ship with werkmeister, or your organization's own (see below) |

- **Names** hold lowercase letters, digits and `-`, and are shared by every repo on the machine. Any repo's service can use an archetype another repo declares.
- **A name that is taken fails the sync**, naming both owners, whether a built-in or another repo's fragment has it.
- **An archetype is written whole.** There is no way to extend another one: copy its fields under a new name.
- **An unknown field or a malformed value fails the sync**, naming the file and the field.
- **On one machine only**, put `archetypes:` in `~/.werkmeister/services.local.yaml`. There it may also change fields of an existing archetype, built-in ones included.

**Your organization's own skills** go in the repo that `overrides.standards_dir` points at, one folder each:

```
<standards_dir>/.werkmeister/skills/<name>/SKILL.md
```

List `<name>` in an archetype's `skills:`. `werkmeister workspace init` copies the whole folder into each workspace that has a service of that archetype.

- **A name that also ships with werkmeister is an error.** Init prints both folders, copies neither and carries on. Rename yours.
- **A name found in neither place** is an error too, and init prints both paths it looked at.
- **Names starting `w9r-` or `sb-`** are werkmeister's own and are refused.
- **An edit to a skill** reaches a workspace the next time init runs there. A skill its archetypes no longer list is removed then. A skill of the same name that you installed yourself is left alone.

A new or changed archetype reaches workspaces after its PR merges and the registry is synced. The PR gate doesn't wait for that: it uses the `test:` of the archetypes on the PR's own branch, and re-tests the repo's services whose archetype changed.

## React DevTools for agents

An agent can read a running React app's component tree, props and hooks through `chrome-devtools-mcp`. No built-in archetype turns this on. To opt a repo in:

1. **Declare an archetype** that lists the `chrome-devtools-react` server, and put it on the service. Copy every other field from the archetype the service uses now. For `react-19`:

   ```yaml
   archetypes:
     web-inspect:
       standards: [ui, config, testing, typescript, react-19]
       mcp_servers: [context7, chrome-devtools-react]
       test: "npm test"
       skills: [vercel-react-best-practices]
   services:
     web:
       archetype: web-inspect
   ```

2. **Load the React side in the app, in development only.** Add `react-devtools-cdt-mcp` to `devDependencies` and load it before React. In Next.js that is `instrumentation-client.js`, beside `package.json`:

   ```js
   if (process.env.NODE_ENV === "development") {
     require("react-devtools-cdt-mcp/register");
   }
   ```

   Keep the `NODE_ENV` check: it is what leaves the package out of a production build. To confirm, build and search the output for `react-devtools-cdt-mcp`. A copied `package.json` may name it; no JavaScript file should.
3. **Run** `werkmeister registry sync`, then `werkmeister workspace init` in each open workspace that should get it.

In a Claude Code session on your own machine, the agent then opens the app on its container's own port, `http://localhost:<port>/`, and lists the React tools with `list_3p_developer_tools`. The port is in the workspace's `.werkmeister/werkmeister-context.md`. That address needs no `X-Feature` cookie.

- **The browser** is a separate temporary window of the one in `overrides.browser` or `overrides.browser_path`. With no Chromium browser installed there, the server looks for Chrome.
- **Not in containers.** A session inside a workspace container has no browser to drive.
- **Use test data.** The agent sees every prop and hook value on the page.
- **Server components** are missing from the tree. They show up only in a component's owner stack.
- **Both packages are experimental here.** React tools need `chrome-devtools-mcp` 1.3.0 or later with `--categoryExperimentalThirdParty=true`. The server entry sets both.

## Test commands and validation guidance

Each service can carry two related keys. They do different jobs, and a change needs both.

| | `test:` | `validate:` |
|---|---|---|
| What it is | A shell command, e.g. `pnpm turbo run test --filter=werkmeister-core` | Plain-language instructions, e.g. "Build, then run the built binary against a temp fixture workspace; assert on exit code, stdout/stderr and the files it writes." Never executed. |
| Who uses it | Tooling: the implement stage's test step, `werkmeister pr gate`, `werkmeister feature test`'s fallback message | Whoever exercises the change: an agent in the implement stage, or you |
| Question it answers | Do the automated tests still pass? | Does the change actually do what was asked, seen from outside? |
| Evidence it leaves | The exit code and summary line | A `\| check \| result \|` table of PASS/FAIL rows with the captured output (`exercise.md`) |

**How each is resolved.** A service's own value wins over its archetype's. A `test:` template from an archetype has `{service}` replaced by the service name. When neither is set:

| Missing | What shows up |
|---|---|
| `test:` | The How to validate table shows `—`. The gate fails `test <service>` unless the PR file sets `skip_tests: { <service>: <reason> }`, which skips that service's test and baseline rows, its container up or down. A service that has no tests at all sets `test: none` (or `test: "none: <reason>"`) instead: it beats the archetype's template, the gate reports `test <service>` skipped with that reason, and `werkmeister-context.md` shows `no tests (registry: <reason>)`. A service whose tests another service's `test:` already runs keeps its own `test:` and adds `test_covered_by: <that service>`: when both are rows in one gate, its container is not started and its row reads `covered by <that service>` (docs/workspace-lifecycle.md). |
| `validate:`, service has a `feature_router:` | "URL health check (see Quick Health Checks)": the proxy, cookie and health-check sections of `werkmeister-context.md` are the validation. |
| `validate:`, no `feature_router:` | "No validation guidance registered in services.yaml; say so instead of inventing one". Add a `validate:` value rather than leave agents to guess. |

The shipped archetypes give `node-tool` (libraries) and `mcp-client` (editor extensions) a default `validate:`. A CLI service sets its own, because "run the unit tests" doesn't show that a command does the right thing.

**`regenerate:`**. The command that rewrites the repo's generated files (those `.gitattributes` marks `linguist-generated`), such as a snapshot a test compares against. A rebase that moves such a file under several commits leaves each one stale. `werkmeister pr rebase [repo]` rebases the workspace's branch onto `origin/<base>` and, when the branch touches a generated file, runs `regenerate:` at each commit in the service's container (under `with-temp-home`), amending the result into that commit. `werkmeister pr open` runs it once after its own rebase, when both sides changed a generated file, and amends any diff into the commit that last touched the file. It must rewrite every file the repo marks `linguist-generated` except lockfiles, which `pr open` leaves to you. Give each of those files `merge=union` in `.gitattributes` too, so a rebase doesn't stop on a file the command rewrites. The command runs with the worktree but no git clone, so one that calls git needs its own index. It is read from the machine registry only, never from the branch's own fragment. (The gate's `test:` differs: it reads the branch's fragment first when the repo has one, then the machine registry.) It runs only in a container whose `/app` is this worktree. The command it runs still builds the branch's own code, so `pr rebase` asks before each run, as `pr gate` does.

**`test_timeout:`**. The number of seconds the gate's `test <service>` row may run, default 1800 (30 minutes, the limit every gate command already had). When it runs out, `timeout -k 10` inside the container stops the command and every process it started. The row fails with `<command> → timed out after <N> s and was killed`, says whether the value came from the registry or the default, and shows the log tail as for any red row. It must be a whole number of seconds, 1 or more; any other value fails the row before it runs. The gate reads it from the same entry as the row's `test:`: the branch's own fragment when the repo has one, otherwise the machine registry.

**Where each is used, in order:**

1. **`.werkmeister/werkmeister-context.md`.** The first section, "How to validate", has one row per workspace service: repo, path, test command, validation. Both keys are read from here, not from the registry directly. The test command is prefixed with the workspace's `.werkmeister/bin/with-temp-home`, which `init-workspace` writes: it runs the command with a fresh temporary `HOME` and deletes it on exit, so no test reaches the real `~/.werkmeister`.
2. **Implement stage (ICM)**, or the test phase in JIT (`w9r-test` and the tester agents):
   - The **test step** runs each touched service's test command exactly as `werkmeister-context.md` states it.
   - The **exercise step** reloads the running code, then checks the change the way the service's validation text says. It records the result in `output/exercise.md` as a `| check | result |` table.
   - `test:` catches regressions; `validate:` shows the new behaviour works. Passing tests are not a substitute for the exercise.
   - The **review step** (ICM feature and refactor implement, bugfix/incident exercise) has a fresh subagent run the vendored `w9r-ponytail-review` skill over the change. The change is the uncommitted diff or, in a grouped PR, the PR's commits plus any uncommitted changes. In a workspace initialised before that skill was vendored, the subagent reviews the change by hand with the same Must fix / Should fix / Nice to have grouping. It fixes every Must fix and writes `output/review.md`, which the PR gate checks like `exercise.md`.
3. **PR gate** (`werkmeister pr gate`, re-run by `werkmeister pr open`):
   - It re-runs `test:` for every service the branch touches, inside a running container of that repo. When none runs, it starts one and stops it afterwards, so a workspace with no services listed still passes. compose.yml carries the repo's other services behind the `on-demand` profile for this.
   - It doesn't read `validate:` itself. It checks the exercise evidence: the exercise table must have at least one PASS row and no FAIL row. An ICM workspace keeps it in `stages/*/output/exercise.md` (`verify.md` in workspaces made before the rename); JIT keeps it in `.werkmeister/notes/exercise.md`.
4. **`werkmeister feature test`** runs the Playwright suite if the workspace or one of its repos has one. With no suite, it runs nothing and prints each service's test command and validation text instead, since libraries, CLIs and extensions are checked that way.

**Writing a good `validate:` value:**
- Say what to run and what to observe: a command and the output, files or UI state that proves the change, not "verify it works".
- Don't repeat the test command; `test:` already covers that.
- Name any manual list a person has to walk, e.g. `MANUAL-CHECKLIST.md` for the VS Code extension.
- Keep it to a sentence or two. It shows in a table cell and in tester-agent prompts.

## Stage text

`validate:` tells the exercise how to check a service. `stages:` goes further: it adds a short instruction to the ICM stage contracts of every workspace that covers the service, at the stage that does that kind of work. It suits steps an app needs that the generic stages can't know, such as running schema composition before the tests.

```yaml
services:
  products:
    stages:
      research: "List the entities and @key fields this subgraph owns or extends."
      implement: "Run supergraph composition (rover supergraph compose) and fix its errors before the tests."
```

Keys are roles, the same in every work type:

| Role | Stage it goes into |
|---|---|
| `research` | feature `research`, bugfix `reproduce`, refactor `scope` |
| `spec` | feature `spec` |
| `implement` | feature and refactor `implement`, bugfix `fix` |
| `exercise` | bugfix `exercise`; feature and refactor `implement`, after the implement text |

A role the work type has no stage for (`spec` in a bugfix) is left out, and spike stages take none. A stage in your own workflow takes text when its `workflow.yaml` entry sets `role:` ([ICM workflows](icm-workflows.md#workflowyaml)).

**How it is resolved.** Per role, a service's own text wins over its archetype's. Only the workspace's services count: the ones it selects, else every service of its repos. Init renders the text in a `## For this workspace's services` section of the stage contract, under a `### <service>` heading (with the archetype's name when the text came from it). Services with the same text from the same source share one heading. A workspace with no stage text gets no section. JIT workspaces ignore `stages:`. An edit reaches the stage contracts of an existing workspace with `werkmeister skills sync`; until then `werkmeister skills check` reports them as drift.

**Limits.** Each value is plain text of at most 600 characters. Init fails with an `[err]` line, before it writes `.env` or any stage contract, on a longer value, an unknown role or a value that isn't text. It also fails on a line that starts with `# ` or `## `, which would open a contract section of its own. Put longer guidance in a doc in the repo and link to it from the text.
