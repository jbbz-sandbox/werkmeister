---
"werkmeister-core": patch
---

The plugin's stop guard no longer asks about a `status: proposed` stage file while the session has background work running (a shell command, a subagent); it asks once that work ends, or once every running task has held it back for an hour. An item that waited is no longer skipped when a draft PR file was approved first. Its message now also says to leave a review the person parked as `proposed` and stop again (SW-1556).
