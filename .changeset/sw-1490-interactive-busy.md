---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1490: a workspace in an interactive run keeps its containers between stage steps. A session mid-turn makes its feature busy for the scheduler whatever an ask left in another session record says, so preemption no longer stops it as waiting on a person. A person's own workspace (no `autonomous: true`) whose question is under 5 minutes old (`STARVE_MS`) ranks as a person's, so a quick answer mid-stage costs no restart. Past that it waits on a person, and a gate's start takes its room. An autonomous workspace's question gets no grace.
