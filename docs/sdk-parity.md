# SDK parity: MCP tools and CLI commands

Every MCP tool and every CLI command, and the [`werkmeister-core/sdk`](../apps/docs-site/sdk-index.md) export that does the same job (SW-748). A row either names the exports or says why it has none. `pnpm run docs:check` fails when a tool or command has no row, or when a row names an export the SDK doesn't have.

werkmeister's own apps (the MCP server and the CLI) import internal entries, not the SDK. This table maps what they *offer*, not how they're built. Any tool is also reachable through `callTool`, with the arguments the [SDK reference](../apps/docs-site/sdk-index.md) lists.

## MCP tools

| Tool | SDK export | Note |
| --- | --- | --- |
| `up` | `runWorkspaceAction` | action `"up"` |
| `down` | `runWorkspaceAction` | action `"down"`; `removeVolumes` only through `callTool("down")` |
| `stop` | `runWorkspaceAction` | action `"stop"` |
| `pause` | `runWorkspaceAction` | action `"pause"` |
| `resume` | `runWorkspaceAction` | action `"resume"` |
| `restart` | `runWorkspaceAction` | action `"restart"` |
| `detect` | `planFragment`, `planSummary`, `collectQuestions`, `applyAnswers`, `renderFragment`, `validateFragment`, `writeFragment` | |
| `services` | `featureServices` | |
| `logs` | `streamLogs` | |
| `remove-service` | `removeService` | |
| `test` | `runFeatureTests` | |
| `proxy-reload` | `reloadProxy` | |
| `close-out` | `closeOut` | |
| `init-workspace` | `initWorkspace` | |
| `skills` | `strategyFor` | its `check` / `sync` |
| `standards` | `checkStandards` | |
| `hooks` | `strategyFor`, `harnessLayoutFor` | its `refresh` |
| `notes` | `listNotes`, `parseNote`, `graduateNoteByPr`, `graduateNote` | |
| `connect` | `infraUp`, `infraHealth`, `connectK8s` | |
| `open-feature` | `openFeatureBrowser` | |
| `intercept` | `startIntercept`, `leaveIntercept` | |
| `create-workspace-form` | `getFormSchema`, `fetchIssueFormData` | |
| `create-workspace` | `createWorkspace` | |
| `workspaces_pane_fill_create_form` | | excluded: answered by the plugin's /workspaces pane, which holds the form (SW-1568) |
| `workspace-form-schema` | `getFormSchema`, `fetchIssueFormData` | |
| `issue-form-data` | `fetchIssueFormData` | |
| `refine-prompt` | `refinePrompt`, `buildRefinePrompt` | |
| `list-workspaces` | `listWorkspaces` | |
| `open-workspaces-ui` | | excluded: opens the dashboard in a browser for a person; a UI builds on `listWorkspaces` and `getWorkspaceStatuses` |
| `open-workspace` | `openWorkspace` | |
| `workspace-prs` | `getWorkspacePRs` | |
| `issue-statuses` | `getIssueStatuses` | |
| `open-prs` | `getOpenPrs` | |
| `pr-approve` | `approvePr` | |
| `ask-pr-review` | `postSlackReviewRequest` | |
| `issue` | `fetchIssueCard` | |
| `pr-reconcile` | `launchPrReconcile` | |
| `workspace-pr` | `gatePrs`, `openPrs`, `refreshPrStatus` | |
| `status` | `getWorkspaceStatuses`, `statusSnapshot`, `interceptsSnapshot` | |
| `check-in` | `checkInTriage` | |
| `workspace-usage` | `getWorkspaceUsage` | |
| `docker-ui` | `getDockerUi` | |
| `k8s-forwards-status` | `getK8sForwardsHealth` | |
| `kube-context` | `getKubeContext` | |
| `kube-switch` | `switchKubeContext` | |
| `project-list` | | excluded: machine config (`projects:` in config.yaml), not in the SDK; reachable through `callTool` |
| `project-add` | | excluded: machine config (`projects:` in config.yaml), not in the SDK; reachable through `callTool` |
| `project-remove` | | excluded: machine config (`projects:` in config.yaml), not in the SDK; reachable through `callTool` |
| `project-default` | | excluded: machine config (`projects:` in config.yaml), not in the SDK; reachable through `callTool` |
| `clean` | `planClean`, `runClean` | |
| `stats` | `runCollection`, `containerStats` | |
| `optimize` | `optimizeReport` | |
| `metrics` | `metricsReport` | |
| `metrics-trends` | `metricsTrends` | |
| `cache` | `pruneCaches` | |
| `registry` | `syncRegistry` | |
| `resources` | `getWorkspaceResources` | |
| `budget` | `waitingQueue` | the slot and budget figures are scheduler internals |
| `intercepts` | `interceptsSnapshot` | |
| `scheduler` | `schedulerOp`, `waitingQueue` | |
| `claude-transcript` | `getClaudeTranscript`, `listSessions` | |
| `relay-check` | `getClaudeTranscript`, `relayPickedUp` | |
| `claude-send` | `sendToClaudeSession` | |
| `claude-turn-status` | `getClaudeTurnStatus` | |
| `claude-resume` | `resumeClaudeInTerminal` | |

## CLI commands

| Command | SDK export | Note |
| --- | --- | --- |
| `feature up` | `runWorkspaceAction` | action `"up"` |
| `feature down` | `runWorkspaceAction` | action `"down"` |
| `feature restart` | `runWorkspaceAction` | action `"restart"` |
| `feature pause` | `runWorkspaceAction` | action `"pause"` |
| `feature resume` | `runWorkspaceAction` | action `"resume"` |
| `feature stop` | `runWorkspaceAction` | action `"stop"` |
| `feature services` | `featureServices` | |
| `feature logs` | `streamLogs` | |
| `feature drop` | `removeService` | |
| `feature test` | `runFeatureTests` | |
| `feature open` | `openFeatureBrowser` | |
| `feature status` | `statusSnapshot`, `getWorkspaceStatuses` | |
| `workspace prompt` | `startArgs` | its `prompt` |
| `workspace new` | `createWorkspace` | |
| `workspace list` | `listWorkspaces` | |
| `workspace code` | `openWorkspace` | |
| `workspace serve` | | excluded: a foreground server for an agent's browser check, a static folder (SW-963) or the seeded dashboard (SW-1092) |
| `workspace context` | | excluded: the post-mortem's read of what close-out writes to `context.json` (SW-1090) |
| `workflow export` | | excluded: writes a workflow folder from a workspace's rendered stages, a one-off for a person (SW-1079) |
| `workspace init` | `initWorkspace` | |
| `workspace close` | `closeOut` | |
| `workspace abandon` | `closeOut` | with `abandon: <reason>` |
| `pr` | | excluded: a group; its verbs are the rows below |
| `pr gate` | `gatePrs` | |
| `pr open` | `openPrs` | |
| `pr push` | `pushPrs` | |
| `pr autosquash` | `autosquash` | |
| `pr rebase` | `rebasePrs` | |
| `pr thread` | | excluded: a woken workspace session's reply to one review thread on its own PR, run from the CLI the stage contracts pre-approve; not in the SDK |
| `pr hold` | | excluded: as `pr thread`, a woken workspace session's own step on its own PR |
| `pr status` | `refreshPrStatus` | |
| `pr adopt` | `adoptPr` | |
| `pr watch` | `watchPrs` | |
| `pr new` | `newPr` | |
| `issue` | | excluded: a group; its verbs are the rows below |
| `issue view` | `issueTracker` | its `getIssue` |
| `issue update` | `issueTracker` | its `updateIssue` |
| `issue create` | `issueTracker` | its `createIssue`, then `linkIssue`, `updateIssue` (component, group comment), `listOpen` and `rankIssue`; the placement rules themselves are not in the SDK |
| `issue start` | `startIssue` | |
| `issue ready` | `issueTracker` | its `listReady` |
| `issue search` | `issueTracker` | its `searchOpen` |
| `issue assign` | `issueTracker` | its `assignIssue` |
| `project` | | excluded: a group; its verbs are the rows below |
| `project list` | | excluded: machine config (`projects:` in config.yaml), like `machine config` |
| `project add` | | excluded: machine config (`projects:` in config.yaml), like `machine config` |
| `project remove` | | excluded: machine config (`projects:` in config.yaml), like `machine config` |
| `project default` | | excluded: machine config (`projects:` in config.yaml), like `machine config` |
| `project env` | | excluded: prints shell exports for a person's scripts |
| `infra intercept` | `startIntercept`, `leaveIntercept` | |
| `infra connect` | `infraUp`, `infraHealth`, `connectK8s` | |
| `infra proxy-reload` | `reloadProxy` | |
| `infra up` | `infraUp` | |
| `infra down` | `infraDown` | |
| `infra restart` | `infraRestart` | |
| `infra stop` | `infraStop` | |
| `infra status` | `getK8sForwardsHealth` | |
| `skills` | `strategyFor` | |
| `standards` | `checkStandards` | its `check`; `edit` and `pr` are for an agent editing files in a workspace |
| `notes` | `listNotes`, `parseNote`, `graduateNoteByPr`, `graduateNote` | |
| `machine detect` | `planFragment`, `planSummary`, `collectQuestions`, `applyAnswers`, `renderFragment`, `validateFragment`, `writeFragment` | |
| `machine clean` | `planClean`, `runClean` | |
| `machine tokens` | `staleTokens`, `revokeWorkspaceToken` | |
| `machine ingest-login` | | excluded: a person enters a code on github.com (device flow), once per machine (SW-1382) |
| `machine stats` | `runCollection`, `containerStats` | |
| `machine optimize` | `optimizeReport` | |
| `machine setup` | | excluded: an interactive wizard that prompts a person at each step |
| `machine config` | | excluded: an interactive wizard that prompts a person at each step |
| `machine migrate` | `migrate` | |
| `cache` | `pruneCaches` | |
| `registry` | `syncRegistry` | |
| `budget` | | excluded: a group; its verb is the row below |
| `budget status` | `waitingQueue`, `sessionsFull` | `sessionsFull` gives the session count only when a start would go over the limit; the slot and budget figures are scheduler internals |
| `budget fits` | | excluded: a scheduler check for scripts that start sessions; it reserves room in the scheduler's files |
| `budget starts` | `sessionStarts` | `sessionStarts` reads the list; changing it is next-wave's and a person's, through the CLI |
| `daemon` | | excluded: a group; its verbs are the rows below |
| `daemon status` | `daemonStatus` | |
| `daemon install` | | excluded: installs this machine's launchd agent or systemd unit, a setup step |
| `daemon uninstall` | | excluded: removes this machine's launchd agent or systemd unit, a setup step |
| `daemon restart` | | excluded: restarts the daemon process the SDK talks to |
| `daemon ahp-url` | | excluded: prints a secret address for a person to paste |
| `metrics rebuild` | | excluded: a one-off backfill of this machine's event log, a setup step |
| `eval` | | excluded: a group; its verbs are the rows below |
| `eval run` | | excluded: a paid test of werkmeister itself; it runs the built CLI and its bundled suite |
| `eval compare` | | excluded: reads the files `eval run` writes |
| `start-args` | `startArgs` | |
| `internal wait-load` | | excluded: the throttle `with-temp-home` runs before a command |
| `internal gate` | | excluded: a Claude Code hook; reads hook JSON on stdin |
| `internal pr-guard` | | excluded: a Claude Code hook; reads hook JSON on stdin |
| `internal agent-state` | `clearNotice` | a Claude Code hook; `clearNotice` clears what it records |
| `internal session-end` | | excluded: a Claude Code hook; reads hook JSON on stdin |
| `internal session-live` | | excluded: a launcher probe for the `start-rest.sh` of older plugins; the core `sessionLive` it calls is internal |
| `internal acp` | | excluded: an ACP relay an editor launches; speaks ACP on stdio |
| `internal reap` | | excluded: the daemon's scheduled idle sweep across every workspace |
| `internal dashboard` | | excluded: runs the dashboard server process |
| `internal mcp` | | excluded: the stdio transport to the daemon; the SDK calls the daemon with `callTool` |

Hidden aliases (each runs the command it names, so it has the same row): `up`, `down`, `restart`, `pause`, `resume`, `stop`, `status`, `services`, `logs`, `remove` (`feature drop`), `test`, `open` → `feature <verb>`; `starting-prompt` → `workspace prompt`; `list-workspaces`, `code`, `init-workspace` → `workspace <verb>`; `close-out` → `workspace close`; `remove-workspace` → `workspace abandon`; `intercept`, `connect`, `proxy-reload` → `infra <verb>`; `detect`, `clean`, `stats`, `optimize`, `setup`, `config`, `migrate` → `machine <verb>`; `wait-load` → `internal wait-load`; `hooks` → `internal gate`, `internal pr-guard`, `internal agent-state`; `dashboard` → `internal dashboard`; `mcp` → `internal mcp`.
