---
"werkmeister": patch
---

A question that was still open when a workspace's Claude session ended is asked again when the session resumes (SW-1582). Claude Code marks such an `AskUserQuestion` call as interrupted and starts no turn, so the run waited until the person typed. The werkmeister plugin now prompts the session once, within about 15 seconds of the resume. A question that was answered or dismissed is not asked again.
