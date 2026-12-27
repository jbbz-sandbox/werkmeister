---
"werkmeister": patch
---

`werkmeister pr open`'s closing `pr watch:` line now says what will wake a terminal session: the 10-minute schedule, pushed GitHub events, both or neither (SW-1593). It looked at the schedule only, so on a machine that receives events it said nothing would wake the session. The daemon's `/api/status`, and `daemonStatus` in the SDK, report the events side as `receivingEvents`: true while its last poll of the queue succeeded.
