# Product-lifecycle workflows for ICM: research and ranking

2026-12-16. werkmeister ships only code work types today (feature, bugfix, refactor and their kin), and the sprint example in `docs/examples/workflows/sprint/` is the first product-lifecycle workflow. This report looks for the next ones. It catalogues the deanpeters/Product-Manager-Skills library as a source of stage prompts and artifact templates, then ranks eight candidate workflows by how well each fits ICM: a folder of numbered stages, each with a contract, a Markdown artifact in `output/` and a human check before the next stage reads it. Nothing here is adopted yet.

## Licensing note

Everything below is paraphrased. No sentence is copied from any source, including the permissively licensed ones; the only verbatim strings are skill, command and file names. The Product-Manager-Skills licence (next section) does not allow its text to be copied into werkmeister, which is Apache-2.0, so any workflow built from these ideas must be written fresh and credit the method, not reuse the files.

## 1. deanpeters/Product-Manager-Skills

Checked through `gh api` on 2026-12-16: 97 skills under `skills/` (the repo's own `catalog/skills-index.yaml` also counts 97) and 6 commands under `commands/`.

**Licence: Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0).** That is the full text of `LICENSE`; GitHub's API reports it as `NOASSERTION` because it is not a software licence it recognises. `LICENSING.md` adds plain-language permissions from the author: using the skills inside a for-profit job is allowed, output you produce with them is yours, and selling or bundling them into a paid product needs written permission. The README says every file carries the same licence and no third-party text is mixed in. No skill has its own licence field; one (`incoming-request-advisor`) restates the repository licence in its body. There is no `NOTICE` file.

What that means for werkmeister: an Apache-2.0 repo cannot vendor or adapt the `SKILL.md` or `template.md` files, because share-alike would force CC BY-NC-SA onto the adaptation and NC conflicts with Apache's commercial-use grant. Safe uses are (a) reimplementing a method in our own words with credit, and (b) a stage contract telling a person who has installed the skills to run one by name.

Each skill declares a `type`, which maps cleanly onto ICM:

- `workflow` (multi-step, chains other skills): a candidate stage list, or one whole stage.
- `component` (ships a `template.md`): an artifact template for a stage's `output/` file.
- `interactive` (guided questions): a prompt used inside one stage's Process.

### Commands (the repo's own multi-skill chains)

| Command | What it does | Licence | ICM mapping |
|---|---|---|---|
| `discover` | chains framing, interview prep, opportunity mapping and probe choice | CC BY-NC-SA 4.0 | stage list for Discovery |
| `write-prd` | chains problem statement, persona, PRD and stories | CC BY-NC-SA 4.0 | stage list for PRD/spec |
| `plan-roadmap` | chains roadmap, epic hypotheses, prioritisation, story map | CC BY-NC-SA 4.0 | stage list for Roadmap planning |
| `prioritize` | picks a ranking method and ranks options | CC BY-NC-SA 4.0 | one stage of Roadmap planning |
| `strategy` | positioning through opportunities to roadmap direction | CC BY-NC-SA 4.0 | upstream input to Roadmap/OKR |
| `leadership-transition` | role-change diagnostics and a 30-60-90 plan | CC BY-NC-SA 4.0 | none (career, not product work) |

### Skills, grouped by the repo's bundles

All rows: licence CC BY-NC-SA 4.0. Type letters: W workflow, C component, I interactive.

| Skills | What they do | ICM mapping |
|---|---|---|
| `discovery-process` (W) | runs one discovery cycle from hypothesis to validated idea | Discovery: the whole stage list |
| `problem-framing-canvas` (I), `problem-statement` (C) | sharpen and write down the problem before solutions | Discovery stage 1 prompt + artifact; PRD stage 1 |
| `discovery-interview-prep` (I), `survey-design-advisor` (I), `discovery-habits-advisor` (I) | plan interviews or surveys, set a steady customer-contact rhythm | Discovery stage 2 prompts |
| `research-synthesis` (W), `usage-data-investigation` (W) | turn notes or analytics into themes and labelled findings | Discovery synthesis stage; Postmortem analysis (fact vs inference labels) |
| `opportunity-solution-tree` (I), `assumption-mapping` (C) | map outcome to opportunities to tests; rank risky assumptions | Discovery stage 4 artifact; Experiment stage 1 |
| `customer-journey-map` (C), `customer-journey-mapping-workshop` (I) | map stages, touchpoints and feelings of a customer | Discovery artifact template |
| `pol-probe` (C), `pol-probe-advisor` (I), `derisk-measurement-advisor` (I) | pick and define a cheap test for a risky belief | Experiment stages 1-2 |
| `epic-hypothesis` (C), `lean-ux-canvas` (I), `recommendation-canvas` (C) | frame work as a testable bet with outcome and measure | Experiment design; Roadmap epic artifact |
| `positioning-statement` (C), `positioning-workshop` (I), `competitive-matrix` (C), `battle-card-builder` (W) | who it is for, why it differs, how to win against rivals | Launch/GTM positioning stage |
| `prd-development` (W) | builds a PRD linking problem, users, solution, success measures | PRD/spec: the core stage and template |
| `proto-persona` (C), `jobs-to-be-done` (C) | a working persona; customer jobs, pains and gains | PRD stage 1 inputs; Discovery artifacts |
| `user-story` (C), `user-story-splitting` (C), `epic-breakdown-advisor` (I) | stories with acceptance criteria; split big items | PRD final stage; sprint `refine` |
| `user-story-mapping` (C), `user-story-mapping-workshop` (I), `storyboard` (C) | lay out a user journey and slice it into releases | PRD or Release scope stage |
| `press-release` (C) | a future press release that states customer value first | PRD stage 0 (working-backwards option); Launch input |
| `roadmap-planning` (W), `now-next-later-roadmap` (C), `prioritization-advisor` (I) | sequence initiatives, choose a ranking method, outcome roadmap | Roadmap planning stages |
| `sprint-planning` (W), `backlog-refinement-advisor` (I) | plan a sprint on goal and capacity; ready backlog items | the sprint example's `plan` and `refine` stages |
| `release-readiness` (C) | checks tests, rollout, monitoring, rollback and support before shipping | Release planning go/no-go stage template |
| `agent-orchestration-advisor` (I), `context-engineering-advisor` (I), `ai-shaped-readiness-advisor` (I) | design agent workflows and context; rate AI maturity | none as a stage; useful to authors of ICM workflows |
| `launch-plan` (W), `launch-metrics` (C) | tiered launch plan with owners and go/no-go; success measures and 30/90/180-day reviews | Launch/GTM: plan and review stages |
| `message-house` (C), `sales-value-narrative` (C), `buying-journey-enablement` (W), `activation-design` (C) | core messaging, sales story, enablement by buyer stage, first-value path | Launch/GTM messaging and enablement stages |
| `eol-process` (W), `eol-readiness-advisor` (I), `eol-checklist` (C), `eol-stakeholder-sequence` (C), `eol-message` (C), `eol-internal-enablement` (C) | retire a product: go/no-go, phased checklist, who to tell, notice, support FAQ | a possible ninth workflow (sunset); see below |
| `lifecycle-play-advisor` (I), `product-lifecycle-plays` (C) | place a product in its lifecycle and choose extend, replace or retire | Roadmap input |
| `acquisition-channel-advisor` (I), `finance-based-pricing-advisor` (I), `pricing-packaging-tracker` (W), `retention-diagnostic-advisor` (I) | judge growth channels, price changes, rival pricing, churn causes | Experiment or OKR inputs; prompts only |
| `product-strategy-session` (W), `ansoff-matrix` (W), `organic-growth-advisor` (I), `swot-analysis` (W), `porters-five-forces` (W), `pestel-analysis` (C), `pestel-delta-monitor` (W) | strategy and market-structure analyses, some on a quarterly re-scan | Roadmap/OKR stage 1 inputs |
| `market-landscape-scan` (W), `tam-sam-som-calculator` (I), `company-intel` (W), `company-research` (C), `competitive-analysis-process` (W), `competitive-research-snapshot` (W), `competitive-intel-watch` (W), `intel-discipline-advisor` (I), `intelligence-collection-disciplines` (C), `voice-of-customer-miner` (W) | market sizing and competitor research from public sources | research stages; a standalone competitive-review workflow is possible but low priority |
| `business-health-diagnostic` (I), `feature-investment-advisor` (I), `finance-metrics-quickref` (C), `saas-economics-efficiency-metrics` (C), `saas-revenue-growth-metrics` (C) | SaaS health, feature ROI and metric definitions | OKR key-result inputs; reference only |
| `stakeholder-identification` (C), `stakeholder-mapping` (C), `stakeholder-engagement-advisor` (I), `decision-rights-matrix` (C) | list and rank stakeholders; who decides what | Roadmap/Launch alignment stage |
| `incoming-request-advisor` (I) | separates a request's literal ask from the underlying need | Discovery or PRD intake prompt |
| `pm-role-charter` (C), `altitude-horizon-framework` (C), `director-readiness-advisor` (I), `vp-cpo-readiness-advisor` (I), `executive-onboarding-playbook` (W), `product-sense-interview-answer` (C) | PM career and role definition | none |
| `autonomous-investigation` (W), `pm-skills-navigator` (I), `pm-skill-creator` (I), `skill-authoring-workflow` (W), `workshop-facilitation` (I) | the library's own plumbing: research protocol, skill finder and authoring | `autonomous-investigation`'s plan-approval-before-search pattern matches an ICM human check; the rest none |

Gaps the library does not cover: incident postmortems and OKR setting have no skill; release planning has only a readiness check, not versioning or notes.

## 2. Ranked candidate workflows

Ranked by ICM fit: one repeating unit of work, a natural stop for a person between steps, and each step's artifact feeding the next. Long waits inside a run (for data, or for a calendar date) count against a candidate, though the sprint example's `enter:` marker shows they can be handled.

### 1. Incident postmortem (type `postmortem`)

Best fit. Each incident is one bounded run with a clear trigger, the steps are strictly ordered, and both SRE sources insist on a review before publishing. Today the built-in `incident` type gets the bugfix stages, which fix the code; this workflow writes the learning record and can run beside it.

| Stage | Output |
|---|---|
| `timeline` | `timeline.md`: timestamped facts from alerts, chat and deploys, impact and duration |
| `analysis` | `analysis.md`: contributing causes, each labelled fact or inference, blameless wording |
| `actions` | `actions.md`: follow-ups with owner, priority and optional tracker key |
| `review` | `review.md`: notes from the review meeting; gate `status: decided` |
| `publish` | `postmortem.md`: the final shared write-up |

Sources: Google SRE ch. 15, Atlassian incident handbook, PagerDuty postmortem guide; `usage-data-investigation` for the fact/inference labelling idea.

### 2. PRD / spec (type `prd`)

Strong fit. One feature idea is the unit, the document grows in clear layers, and each layer is worth a review before the next builds on it. Its last artifact is exactly what werkmeister's feature workflow wants as input, so it chains into code work.

| Stage | Output |
|---|---|
| `frame` | `problem.md`: problem statement, users, evidence; optional press release |
| `requirements` | `prd.md`: goals, non-goals, success measures, requirements, open questions |
| `slice` | `story-map.md`: journey and release slices |
| `stories` | `stories.md`: stories with acceptance criteria, ready for `refine` or a feature workspace |

Sources: Atlassian PRD guide, Amazon PR/FAQ, Design Docs at Google, Cagan's four risks (as a checklist in `requirements`); `prd-development`, `problem-statement`, `user-story-mapping`, `user-story`, `press-release`.

### 3. Release planning (type `release`)

Strong fit, and close to werkmeister's own changesets release. One version is the unit; scope, readiness and notes are separate artifacts with a go/no-go between them.

| Stage | Output |
|---|---|
| `scope` | `scope.md`: what is in, version bump by semver rules, known risks |
| `readiness` | `readiness.md`: tests, rollout plan, monitoring, rollback, support briefed |
| `notes` | `CHANGELOG-entry.md`: grouped changes for users |
| `go` | `go-decision.md`: gate `status: decided` |
| `verify` | `post-release.md`: checks after rollout, entered once a `## Rolled out` line exists |

Sources: Google SRE ch. 8, Semantic Versioning 2.0.0, Keep a Changelog; `release-readiness`.

### 4. Experiment / A-B test (type `experiment`)

Good fit with one wait. A single hypothesis is the unit, design must be agreed before launch (changing it afterwards spoils the result), and the decision is a clear gate. The run stage waits for data, handled like the sprint's stand-up with an `enter:` marker.

| Stage | Output |
|---|---|
| `hypothesis` | `hypothesis.md`: belief, riskiest assumption, expected effect |
| `design` | `design.md`: primary and guardrail metrics, sample size, duration, stop rules |
| `run` | `run-log.md`: dated checks, closed with a `## Experiment ended` line |
| `analyze` | `results.md`: effect, confidence, surprises |
| `decide` | `decision.md`: ship, iterate or drop; gate |

Sources: Kohavi, Tang and Xu; Cagan's four risks; `assumption-mapping`, `pol-probe`, `epic-hypothesis`.

### 5. Discovery cycle (type `discovery`)

Fits, with a caveat: Torres frames discovery as continuous, so a run is one cycle against one outcome, not the whole practice. Interview synthesis sits inside it rather than as its own workflow.

| Stage | Output |
|---|---|
| `frame` | `outcome.md`: target outcome and problem framing |
| `plan` | `interview-plan.md`: segment, recruit list, guide |
| `synthesize` | `insights.md`: affinity clusters, themes, opportunity statements |
| `map` | `opportunity-tree.md`: outcome, opportunities, candidate solutions |
| `test-plan` | `assumption-tests.md`: ranked assumptions and cheap tests, which can feed an experiment run |

Sources: Torres (opportunity solution trees, Continuous Discovery Habits), NN/g affinity diagramming, Cagan's four risks; `discovery-process`, `discovery-interview-prep`, `research-synthesis`, `opportunity-solution-tree`.

### 6. Launch / go-to-market (type `launch`)

Fits the planning half well; the review half spans 30 to 180 days, which a workspace is not built to idle through. Split the post-launch review out, or keep it as an `enter:`-gated last stage.

| Stage | Output |
|---|---|
| `tier` | `launch-tier.md`: launch size and which work it requires |
| `position` | `positioning.md`: audience, differentiation, message house |
| `plan` | `launch-plan.md`: owners, dates, enablement, success metrics |
| `readiness` | `readiness.md`: checklist answers; go/no-go gate |
| `review` | `launch-review.md`: metrics against targets after launch |

Sources: Google SRE ch. 27 (launch checklist), Amazon PR/FAQ; `launch-plan`, `launch-metrics`, `positioning-statement`, `message-house`, `release-readiness`.

### 7. Roadmap / quarterly planning (type `roadmap`)

Weaker fit. It repeats each quarter and produces clear artifacts, but the middle is negotiation among many stakeholders, and an agent adds least there. Worth it as a scaffold that keeps the inputs and the final roadmap in one record.

| Stage | Output |
|---|---|
| `inputs` | `inputs.md`: strategy, last quarter's results, customer and market signals |
| `candidates` | `candidates.md`: initiatives framed as outcome bets |
| `prioritize` | `ranking.md`: method chosen and ranked list with trade-offs |
| `roadmap` | `roadmap.md`: Now / Next / Later by outcome |
| `align` | `alignment.md`: stakeholder sign-off; gate |

Sources: ProdPad Now-Next-Later, Shape Up (betting table as an alternative to ranking), Cagan's four risks; `roadmap-planning`, `now-next-later-roadmap`, `prioritization-advisor`, `stakeholder-mapping`.

### 8. OKR setting (type `okr`)

Weakest of the eight. It is quarterly and ends in a grade, but it overlaps roadmap planning and its last stage waits a full quarter. Better as an extra stage or artifact in `roadmap` unless a team runs OKRs on their own.

| Stage | Output |
|---|---|
| `draft` | `okrs.md`: objectives and three to five measurable key results each |
| `align` | `alignment.md`: links to company and peer-team OKRs |
| `commit` | gate on `okrs.md` |
| `grade` | `grades.md`: scores and lessons at quarter end |

Sources: What Matters OKR guide; `saas-revenue-growth-metrics` for key-result ideas.

Considered and left out: product sunset (well covered by the library's six `eol-*` skills and a good ninth candidate, but rare), competitive review (research-heavy, few human gates), and Shape Up cycles (an alternative to the sprint workflow rather than a new lifecycle).

## 3. Sources

All URLs fetched or checked on 2026-12-16.

- deanpeters, Product-Manager-Skills: https://github.com/deanpeters/Product-Manager-Skills (`LICENSE`, `LICENSING.md`, `catalog/skills-index.yaml`, `commands/`)
- Ken Schwaber and Jeff Sutherland, The Scrum Guide (2020): https://scrumguides.org/scrum-guide.html
- Google, Site Reliability Engineering, ch. 15 Postmortem Culture: https://sre.google/sre-book/postmortem-culture/
- Google, Site Reliability Engineering, ch. 8 Release Engineering: https://sre.google/sre-book/release-engineering/
- Google, Site Reliability Engineering, ch. 27 Reliable Product Launches at Scale: https://sre.google/sre-book/reliable-product-launches/
- Atlassian, Incident Management Handbook, Postmortems: https://www.atlassian.com/incident-management/handbook/postmortems (title confirmed; body not readable by the fetcher)
- PagerDuty, Postmortem Best Practices: https://docs.pagerduty.com/ops-guides/postmortem-best-practices
- Marty Cagan (SVPG), The Four Big Risks: https://www.svpg.com/four-big-risks/
- Teresa Torres, Opportunity Solution Trees: https://www.producttalk.org/opportunity-solution-trees/
- Teresa Torres, Continuous Discovery Habits: https://www.producttalk.org/2021/05/continuous-discovery-habits/
- Working Backwards, The Amazon PR/FAQ Process: https://workingbackwards.com/concepts/working-backwards-pr-faq-process/
- Atlassian, What is a Product Requirements Document: https://www.atlassian.com/agile/product-management/requirements (title confirmed; body not readable by the fetcher)
- Malte Ubl, Design Docs at Google: https://www.industrialempathy.com/posts/design-docs-at-google/
- Semantic Versioning 2.0.0: https://semver.org/
- Keep a Changelog: https://keepachangelog.com/en/1.1.0/
- Ron Kohavi, Diane Tang, Ya Xu, Trustworthy Online Controlled Experiments: https://experimentguide.com/
- Nielsen Norman Group, Affinity Diagramming: https://www.nngroup.com/articles/affinity-diagram/
- Janna Bastow (ProdPad), Why I Invented the Now-Next-Later Roadmap: https://www.prodpad.com/blog/invented-now-next-later-roadmap/
- Ryan Singer, Shape Up: https://basecamp.com/shapeup
- What Matters, What is an OKR: https://www.whatmatters.com/faqs/okr-meaning-definition-example
- Norm Kerth, the Retrospective Prime Directive (for the sprint `retro` stage): https://retrospectivewiki.org/index.php?title=The_Prime_Directive
