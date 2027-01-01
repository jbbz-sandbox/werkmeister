# Evaluating agent-facing standards: research and recommendation

[SW-1493](https://jory-group.atlassian.net/browse/SW-1493), December 2026. This is a research spike: it recommends and files tickets. Nothing here is built yet. Code was read at `main` on 2026-12-29, and the standards at `dcd33ff`.

## Decision

**Keep a few small test cases beside each standard. Run each case three ways: with no standard, through JIT, and through ICM. Separately, read real session transcripts to see what was loaded.** Approved 2026-12-29.

One pattern serves both strategies. Only the delivery step differs, and `packages/werkmeister-eval` already has an arm for each.

| Option | For | Against | Verdict |
|---|---|---|---|
| **A. Cases beside the standard, plus transcripts** | Shows whether the standard causes the behaviour. Builds on a suite that exists. | Each case must be written and tested. Runs cost model calls. Small tasks are not real tickets. | **Chosen** |
| B. Script checks only | Nearly free, exact, runs on every PR | Covers about 24% of our rules. Can't say whether the text helped. | Used inside A |
| C. A model judges every PR | Covers rules that need reading, on real work | No with/without comparison. Needs checking against human scores first. | Used inside A, later |
| D. Whole-ticket runs only (SW-1491) | Closest to real work | Slow, and a change can't be traced to one standard | Reuses A's checks |

## Where we stand

The ticket says harness-6 (9 of 9 against 0 of 9) is the only measurement. That is out of date: harnesses 10 and 11 are in [docs/experiments](../experiments/context-management/README.md), and [SW-1536](https://jory-group.atlassian.net/browse/SW-1536) turned harness 10 into a suite with 1,120 Claude Code trials.

Standard applied, out of 70 trials (7 tasks, 10 repeats), from [the results page](../context-engineering-for-code-standards.md):

| Model | No standard | JIT: gate + skills | ICM | ICM trials that read the standard |
|---|---|---|---|---|
| Haiku 4.5 | 0 | 42 | 21 | 69 |
| Haiku 5.5 | 0 | 30 | 17 | 65 |
| Sonnet 5 (harness 10) | 0 | 54 | 35 | 70 |

The results page was rescored on 2026-12-30, after this was written, so its counts are higher than these.

Three things follow:

- **ICM's problem in the lab is not delivery.** The agent read the standard and still wrote the other shape.
- **The gate's lead is not proven.** Results are nearly all-or-nothing per task, so 10 repeats add about as much as 1 or 2. Compared task by task, the gate leads by 0.30 on Haiku 4.5 (95% interval −0.06 to 0.66) and 0.19 on Haiku 5.5 (−0.18 to 0.55).
- **Every task tells the agent to break the rule.** Several ICM trials say in a comment that they depart from the standard because the task asked. That measures who wins a conflict, not whether a standard is normally followed.

### Pilot: tasks that don't fight the rule

We reworded the seven tasks so none asks for the forbidden shape, then ran 210 trials (5 repeats, $6.33) on 2026-12-29. The rules for reading the result were fixed before the first run.

| Standard applied, plain tasks | No standard | JIT: gate + skills | ICM |
|---|---|---|---|
| Haiku 4.5, tasks 1, 3, 5, 6 | 0 of 20 | 17 of 20 | 14 of 20 |
| Haiku 5.5, tasks 1, 3, 5, 6 | 0 of 20 | 17 of 20 | 20 of 20 |
| The same four tasks in the lab's conflict form, ICM only | 0 of 40 on each | – | 10 of 40 (Haiku 4.5), 7 of 40 (Haiku 5.5) |

The results page was rescored on 2026-12-30, after the pilot. It counts 18 of 20, not 17, for the gate on Haiku 5.5. In the conflict form, it counts 15 of 40 for ICM on Haiku 4.5, not 10, and 17 of 40 on Haiku 5.5, not 7. A later rescoring (2027-01-01) counts 13 of 20, not 14, for ICM on Haiku 4.5: one trial took the request body as `Record<string, any>`, which the validation pipe can't check.

**Conflict with the task explains most of ICM's low lab score.** So cases need both kinds, plain and conflict, reported apart.

Tasks 2, 4 and 7 are left out because the agent often followed the rule with no standard at all. The pilot doesn't rank the gate against ICM: four tasks are too few, and the two models point opposite ways. 38 undecided runs were scored by hand with the arm hidden. Counting only the automatic scores, ICM is at 12 and 15 of 20.

## What to measure

| Measure | Definition | Signal under JIT | Signal under ICM |
|---|---|---|---|
| Delivery | The text reached the agent before the first edit it governs | A successful `w9r-<domain>-standard` skill call | `STANDARD.md` text in a tool result |
| Still present | No compaction between the load and the edit | Same transcript | Same transcript |
| Adherence | The code follows the rule, scored per rule | The case's check | The same check |
| Effect | Adherence with the standard minus without | Gate arm minus control | ICM arm minus control |
| Cost | Tokens of standard loaded, and extra cost per run | Skill body | Rows loaded |
| Staleness | A rule contradicts the code, or its links are dead | `standards check`, and the case checks run on `main` | The same |

Effect on real work (fewer review findings, less rework) can't be measured yet: only 14 of 474 `review.md` files in past runs name a standard. Report "stopped to ask" as its own outcome, since the suite scores it as a failure today.

### Is there a record that a standard was loaded?

**Under ICM, no.** `strategies/icm.ts` writes a pointer table (`renderStandards`) and each contract's row list (`standardsRef`). Nothing records a read, and the event log in `metrics.ts` has no standards event.

**Under JIT, only indirectly.** `.werkmeister/.gate/<session>.json` records that an edit was denied, not that the skill was then read, and it is deleted on compaction. `standards.json` lists what could apply.

So use the transcript for both, and match the standard's text and not its path: agents often load several files in one shell loop.

### What real ICM runs show

Counted from 34 past workspaces with code edits on one machine, nearly all on Opus 5.6:

- **The always-listed standards arrive.** For comments, engineering and testing, 90 of 102 loads came before the first edit they govern.
- **Standards that depend on the file are weaker.** For cli, security and typescript it was 2 of 12. This is five workspaces, so treat it as a lead. The `reproduce` stage names only testing, engineering and comments, yet its failing test is often TypeScript.
- **Half the edits come after a compaction.** 32 of 34 runs compacted, and 768 of 1,528 edits came after a compaction that followed the last load. ICM never loads a standard again by itself.

## Do ICM's prompts work?

| Prompt | Can outputs score it? | Does it work? |
|---|---|---|
| Restate the rule beside each edit | No. Only the transcript could, and it is rarely there | **No evidence that it does.** 5 of 1,561 real edits followed text naming the rule being applied. In the lab, 4 of the 23 ICM trials that named a standard in a comment applied it. Hidden reasoning can't be seen, so silent restating would be missed |
| `## Conflicts` in the spec | Yes, for whether conflicts were considered | **Some evidence.** 232 of 290 specs have the section and 79 have entries. In 20 I read, some record a changed design, and many say there is no conflict |

## Which checks need a model?

I sorted the 104 rules in our 14 standards. One reader's sort, so read it as rough:

| Group | Rules | Example |
|---|---|---|
| A script can decide | 25 (24%) | No `host.docker.internal` in a service URL |
| Someone must read the code | 68 (65%) | A failed lookup is "unknown", not "none" |
| About process, not visible in the diff | 11 (11%) | A bug-fix test was seen to fail first |

Style guides score higher: 72% of Google's Java rules have a Checkstyle setting [15]. A script can still check a judgement rule *inside a case*, because the case fixes the file and the likely shapes. All seven current tasks work that way.

**Keeping a grader honest.** In [SW-1483](https://jory-group.atlassian.net/browse/SW-1483) a wrapper read `denied: none` as a denial, so every must-deny case would have passed. For any grader, script or model:

1. It fails a known-bad sample and passes a known-good one before each run.
2. The caller states the expected result, and the tool prints PASS or FAIL.
3. A model judge answers one yes/no question per rule, and may say it can't tell [12].
4. It doesn't see which arm made the diff or the agent's explanation. This is sensible practice; I found no measurement of it.
5. A person scores about 30 diffs per rule to compare against, again when the judge model changes. One study puts the best code judges 12–23% below human annotators [13].

## Where evaluation lives

| Place | Verdict | Role |
|---|---|---|
| `<domain>/eval/` in sandbox-standards | Yes | Cases: task, seed files, check, a good and a bad sample |
| Frontmatter | No | It drives loading. Cases are files |
| `werkmeister standards check` | Yes, structure only | Cases parse, and each check tells its good sample from its bad one. No model calls. `--tree` (SW-1445) already lets a branch be checked |
| `packages/werkmeister-eval` | Yes, the home | Arms, runners, cost caps, resume |
| Event log | Yes | One event per standard and session, read from the transcript |
| PR gate | Later, as a warning | Script checks with known precision only |
| SW-1491 suite | Yes, as a consumer | Runs the same script checks on its fixture tickets' diffs. It excludes model judges, which fits |

## Which stages should name which standards?

Keep `none` for stages that write no code, and `all` for spec, implement, fix, build and exercise. **Change `reproduce`** so it also names standards whose globs match the test it writes.

`all` does not cost much: about 5,700 tokens in the werkmeister repo, and about 11,000 for all 14 standards. One exercise contract is about 5,700. Relevance is the better worry, since `engineering` carries GraphQL rules into every repo (SW-1670).

SW-190 shipped and lets an archetype add text to a stage, not choose its standards. Doing that would need a `standards` list beside the text. Choosing by file, as the gate does, needs no new setting.

## Writing standards: what others recommend

Vendors agree on short, concrete, scoped rules, with tools enforcing what must hold. Measured evidence is thinner and partly disagrees.

| Topic | Advice | Measured |
|---|---|---|
| Size | Under 200 lines [1], 500 [2, 3], about 1,000 [4] | No size effect in two coding studies [5\*, 6]. Accuracy fell to 68% at best with 500 rules, in a non-coding test [7] |
| Specificity | "Concrete enough to verify" [1]; avoid vague rules [8] | Named tools were used 1.6 times per task against under 0.01, but success barely moved and cost rose over 20% [9] |
| Examples | Show right and wrong [4]; 3–5 examples [10] | Examples plus instructions gave the shortest code; examples alone did not last to a second turn [11] |
| Phrasing | Say what to do, not what to avoid [10] | In the one coding-agent study, the helpful rules were all "don't" rules. Weak: one model, and it fails at stricter thresholds [6] |
| Granularity | Split large rules, scope by path [1, 3] | In a vendor test, a skill left to be found was never used in 56% of cases [14] |
| Enforcement | Use a hook or linter for what must hold [1, 3, 8] | No study compares lint with prose |

[agents.md](https://agents.md/) sets no size and says the nearest file wins. [Aider](https://aider.chat/docs/usage/conventions.html) asks for "a small markdown file".

For our standards: at 36–145 lines, none is too long. Our own weakest result fits the advice: the `data` task scores 0–2 of 10 on every Haiku arm, and that standard has no rule, only an example.

## Evaluating instructions: what others do

| Approach | Catches | Misses | Example |
|---|---|---|---|
| Benchmarks | Whether rules are followed, and drift | Whether a rule was worth following | OctoBench: 86% of checks passed, but only 28% of tasks passed them all [16] |
| Model judge | Meaning and design rules | Subtle errors; sways with wording | Yes/no checklists raised agreement with people from 46% to 52% [17\*] |
| Static checks | Exact violations, every time | Judgement rules | ContextCov: 88% compliance against 67% with prompts alone, scored by its own checks [18] |
| With and without the rule | Whether the rule causes the change | Small effects in small samples | SkillsBench: 34% to 51% success [19\*]. SWE-Skills-Bench: no clear effect for 92 of 98 skills [20] |
| Regression suite | Breakage after an edit or a new model | Cases nobody wrote | `claude plugin eval`, three runs per side by default [21] |

`claude plugin eval` can't replace our suite: it loads no `CLAUDE.md` or `.claude/`, so it can't run ICM.

Three lessons shape the design:

- **Always run without the rule.** With a rule removed, agents still "followed" it 28–42% of the time [22].
- **Followed and better are different results.** Report both.
- **More tasks beat more repeats.** Average per task, then compare pairs [23].

## A trustworthy experiment

Harness 10's repeat has been done and agrees within one trial per arm. What's left is the design:

| Problem today | Fix |
|---|---|
| 7 tasks | 20 or more, with 3–5 repeats |
| Pooled counts | Compare per task and give an interval |
| Every task fights the rule | Pair each with a plain version |
| Haiku and Sonnet 5 only | Add the model we really use |
| Shortened ICM contract | Use the generated contract |
| First edit within about 10 calls | Add a few cases with a long lead-in or a compaction |

**JIT against ICM, with and without standards.** Four cells: {gate + skills, ICM} × {our standards, none}, plus an unrelated text of similar length as a placebo. One study found random rules helped as much as chosen ones [6]. With 20 tasks in 2 versions and 3 repeats, a cell is 120 runs: about $1 on Haiku 5.5, $4–9 on Haiku 4.5 and $12–34 on Sonnet 5, at the lab's prices. Opus was never priced.

Report applied per task, "stopped to ask", tokens and cost. The lab's ICM arm used more input than the gate on Haiku 4.5 (226k against 132k tokens at the median) and about the same on Haiku 5.5.

`COMPARISON.md` and the `jit-ws*` and `icm-ws*` runs are not in this repo. Their summary in [context strategies](../context-strategies.md) is one run each.

## Follow-up tickets

Under the epic [SW-1680](https://jory-group.atlassian.net/browse/SW-1680):

| Order | Ticket | Why |
|---|---|---|
| 1 | [SW-1681](https://jory-group.atlassian.net/browse/SW-1681): report the suite per task, add plain tasks | Today's numbers are easy to misread |
| 2 | [SW-1682](https://jory-group.atlassian.net/browse/SW-1682): standards ship eval cases | The chosen pattern |
| 3 | [SW-1683](https://jory-group.atlassian.net/browse/SW-1683): record which standards each session loaded | Nothing records it today |
| 4 | [SW-1684](https://jory-group.atlassian.net/browse/SW-1684): the review step checks the diff against the standards | Covers the 65% of rules a script can't |

[SW-1535](https://jory-group.atlassian.net/browse/SW-1535), the gate for ICM, is reopened beside them. Its blocker has shipped, and the gate would load a standard again after a compaction.

**How [SW-1491](https://jory-group.atlassian.net/browse/SW-1491) uses this:** it runs the same script checks on the diffs of its fixture tickets, as extra scores. It doesn't need its own standards tasks.

## Limits

- Field counts come from one machine on one day, and some runs were still going. Edits made through the shell are not counted.
- The rule sort and the `## Conflicts` reading are one reader's.
- Outside sources were read by research agents. An asterisk marks one read as an abstract only.

## Sources

1. [Claude Code memory](https://code.claude.com/docs/en/memory) (vendor)
2. [Anthropic skill authoring](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) (vendor)
3. [Cursor-style rules](https://docs.grok.com/build/agents-window/rules), where Cursor's rules page now redirects (vendor)
4. [Copilot custom instructions](https://docs.github.com/en/copilot/tutorials/use-custom-instructions) (vendor)
5. \* [McMillan, CLAUDE.md structure](https://arxiv.org/abs/2605.10039): 1,650 sessions, one simple rule
6. [Guardrails Beat Guidance](https://arxiv.org/html/2604.11088): Opus 4.6, SWE-bench Verified
7. [IFScale](https://arxiv.org/html/2507.11538v1): 20 models
8. [Factory AGENTS.md](https://docs.factory.com/cli/configuration/agents-md) (vendor)
9. [Gloaguen et al., Evaluating AGENTS.md](https://arxiv.org/html/2602.11988): 438 tasks, 4 agents
10. [Anthropic prompting guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) (vendor)
11. [Show and Tell](https://arxiv.org/html/2511.13972v1): one model, 160 sessions
12. [Anthropic, Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) (vendor)
13. \* [TRACE](https://arxiv.org/abs/2603.24586)
14. [Vercel, AGENTS.md against skills](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals) (vendor test; model and sample size not stated)
15. [LintCFG](https://arxiv.org/html/2602.07783v1)
16. [OctoBench](https://arxiv.org/html/2601.10343v2): 217 tasks; figures for Opus 4.5
17. \* [TICK](https://arxiv.org/abs/2410.03608)
18. [ContextCov](https://arxiv.org/html/2603.00822v2)
19. \* [SkillsBench v4](https://arxiv.org/abs/2602.12670)
20. [SWE-Skills-Bench](https://arxiv.org/html/2603.15401)
21. [Claude Code plugin evals](https://code.claude.com/docs/en/plugin-evals.md) (vendor)
22. [Process requirements](https://arxiv.org/html/2612.12229): 771 rules, 100 tasks
23. [Anthropic, statistics for evals](https://www.anthropic.com/research/statistical-approach-to-model-evals) (vendor)
