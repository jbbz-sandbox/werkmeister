---
name: w9r-research
description: "Begin the research/planning phase in a workspace. Use when exploring the codebase, investigating a bug, or planning an approach — any read-only work BEFORE code will be written or edited."
---

# w9r-research — enter the research phase

- **Step 0 — start the issue, then read workspace notes.** Run `werkmeister issue start` alone,
  as its own Bash call: no `cd`, pipe, redirect or other command around it (the cwd is already
  the workspace), so its allow rule matches. If the call is denied anyway (a permission or
  auto-mode refusal), do not carry on: write the denial and its message into an `attempt` note,
  stop, and tell the person to run `werkmeister issue start` before anything is drafted. It moves the workspace's issue, and each `group:`
  member, to In Progress the first time, and does nothing once
  it is past that or when the tracker refuses. It also fetches each code worktree's base and
  fast-forwards a branch with no commits of its own; read its `Worktree:` lines. Also read its `CLI:` line: if the installed werkmeister is
  stale, never run the fix it prints (it changes the shared checkout). Put that command on its own line in your
  reply, then ask through AskUserQuestion before going on, with two options: "you run it in your own terminal"
  (from outside this workspace) and "proceed on the stale CLI and re-check before you change code". After the person
  has run it, re-run `werkmeister issue start` the same way and ask again if it still reads stale. If it could not
  check, carry on, but re-run `werkmeister issue start` the same way before you change code; stop there if it still
  could not check, and ask the same way if it reads stale. Read relevant `finding` and `attempt` notes in
  `.werkmeister/notes/` (skip `status: superseded`); never redo answered
  questions or failed approaches. Continue if empty.
- Skip code standards (`w9r-*-standard`, `w9r-ponytail`); they govern writing.
- **Establish scope before spawning.** Settle these — ask the user (AskUserQuestion)
  for any the task leaves ambiguous:
  - **In scope vs. out** — which repos/services may be touched.
  - **Spike or ship-ready** — feasibility spike vs. buildable design.
  - **The givens** — assumptions held constant. Workspace `decision` notes are binding.
  - **Deliverable shape** — options analysis (default), ADR, or research story.
- **Spawn the workspace's `w9r-researcher` agent** (`.claude/agents/w9r-researcher.md`)
  with task, scope, givens, and deliverable shape. It carries the investigation method,
  cannot edit source files, and writes findings to `.werkmeister/notes/NNN-finding-*.md`
  with a summary and note path. If unavailable, research inline under the same
  rules (read, search, reason only) and write the `finding` note yourself.
- **Read what you reason against.** Delegate broad searches whose dumps are throwaway
  ("who imports X"); read inline anything a correctness claim rests on (`decision`
  notes, function behavior); verify delegated conclusions firsthand before they become
  load-bearing for shipped code.
- **A command proposed for an allow rule lists its reach** — its arguments, the files
  and env vars it reads, the files it writes, the processes it starts, and the later
  commands that read what it writes. A command that runs the branch's own code, or
  reaches the docker socket or the real `~/.werkmeister`, is not pre-approved.
- **Learn a generated `~/.werkmeister` file from its generator** (`env.sh`, `config.yaml`,
  the Caddyfile …): read its generator in the werkmeister source (for `env.sh`, `_ENV_MAP`
  in `packages/werkmeister-core/src/global_config.ts`) or generate one under a temp HOME;
  never read the person's real file. A code comment or release note (a changeset, in
  changesets repos) that says what such a file holds cites the generator's file:line.
- Relay the summary **and note path**; resolve OPEN QUESTIONS / AMBIGUITIES with
  the user (AskUserQuestion) **before** the next phase.

## Exit by work type

Read Work type in AGENTS.md; none → architectural.

- **architectural**: spec deliverable. Present the design in chat (scope,
  approach, what's out); explicit yes → write `NNN-decision-<slug>.md`,
  `status: decided`, recording the answers and approved design. Never
  without yes; never re-ask; unsure → ask.
- **bounded**: root cause in a `finding` note; confirm the fix direction in
  one sentence.
- **spike**: findings only, no `w9r-implement`
- **Ratchets up, never down**: design change → architectural; decision
  note first

Once the exit note exists and you turn to code, invoke `w9r-implement`
first; spikes don't.
