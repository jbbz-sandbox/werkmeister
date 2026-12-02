---
"github-ingest": patch
---

The github-ingest stack adds the infrastructure for many users: a provisioned Subscriptions table (repo → user, with TTL and a byUser index), an `AllowedUserIds` parameter, a broker Lambda behind its own function URL, and a poller role that only the broker can assume and whose keys reach only `werkmeister-ingest-<github user id>`. The broker answers 501 until POST /session lands, and the single-user queue and IAM user are unchanged.
