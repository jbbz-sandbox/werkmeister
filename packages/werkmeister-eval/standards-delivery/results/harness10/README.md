# Harness 10 results (imported)

Harness 10 is this suite's predecessor: one Python script that ran arms A–H × baits 1–7 × 10 valid
trials on `claude-haiku-4-5` and `claude-sonnet-5`, 1,120 counted trials, in December 2026.

- **Source:** `docs/experiments/new-context-management/harness10_unified.py` at dc0a0a899 (branch
  `multi-feature`) and the `results/` folder beside it, in the developer-sandbox repo.
- **Imported by:** `node dist/standards.mjs import-harness10 <that results dir>` (SW-1536).
- **Files:** `harness10.json` (the counted trials, with each record's `applied_final`: the locked
  scorer plus a person's hand scores of its `manual` verdicts), `harness10-smoke.json` (the smoke
  trials, not counted), `harness10.md` (harness 10's own report).
- **Scrubbed:** every `/Users/<name>` path is now `~`. Each record's `init_skills`, the list of skills
  installed on the machine that ran it, is now `init_skills_count`. The report's list of those skills
  keeps only their count. Nothing else changed, so the records still use harness 10's names
  (`tr-*` skills, the old product name) and its tool names (`Write`, `Skill:…`).
- **Added:** `harness: "claude"`, `harness_version: "unknown (harness 10)"`, `standards_commit: "unknown"`.
- **Left out:** `harness10.pre-recompute.json` (the copy before two evaluator fixes), `files/` and
  `files-all/` (each trial's changed files, rebuilt from the streams), and `raw/` (the streams).
