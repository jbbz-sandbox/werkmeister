---
"werkmeister": minor
---

`overrides.github_org` is gone, and `machine setup` no longer asks "GitHub org for service repos". Each registry repo's owner now comes from its clone's `origin`, so the repos can belong to different orgs: `open-prs` searches every owner among them, a bare `repo#12` issue ref takes that repo's owner, the GitHub tracker spans each repo under its own owner, and standards' canonical-example links point at each repo's real URL. A GitHub board takes its owner from the project's `tracker.org`. Setup drops an existing `github_org` from `config.yaml` the next time it writes it.
