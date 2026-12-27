---
"werkmeister": patch
---

On a `harness: cursor` workspace, `claude-transcript`, the session list, usage and the dashboard's live tail now read Grok sessions, and `claude-resume` can open one by id (SW-1538). It reads what Grok 2.x writes under `~/.grok/agent-host/`; sessions from Grok 1.x are not shown. Grok records no cost, so the dollar figure is an estimate from built-in `grok-4.7` rates, which a row in `~/.werkmeister/model-pricing.yaml` overrides. `claude-send` still can't send to Grok, so `werkmeister pr watch` reports that it could not resume the session when a PR needs work.
