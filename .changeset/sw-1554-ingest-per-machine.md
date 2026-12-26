---
"werkmeister": minor
"github-ingest": minor
---

GitHub push events now reach every machine you sign in on. Each machine gets its own queue and its own copy of each event, where before two machines signed in as the same GitHub user competed for one queue. The daemon makes the machine's id (`GITHUB_INGEST_MACHINE_ID` in secrets.env) by itself, so a machine that is already signed in needs no new sign-in: redeploy the github-ingest stack, update werkmeister on each machine and run `werkmeister daemon restart`. A machine that stops connecting gets no new events after 24 hours, and its queue is deleted after 15 days by the next session of another of your machines.
