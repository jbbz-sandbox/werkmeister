---
"werkmeister": patch
"werkmeister-core": patch
---

`pr open` / `pr gate` / `feature up --service` (SW-1431): when a start that waited for capacity cannot bring back the containers the wait stopped, the error now names the service it waited to start. When some are still stopped, it lists them and says the cause is capacity, not the change, so a rerun retries. When all are running again but `docker compose up --wait` did not report them ready, it says so (not "still stopped: none") and asks to check their health with `werkmeister feature logs` before rerunning.
