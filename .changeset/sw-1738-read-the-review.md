---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1738: rule 5 of the generated PR rules now tells the session to read the automated review's summary comment and the unresolved threads for its commit before it runs the gate. It also says that a green check whose summary reads "stopped before it finished" is not a review. Before, a finding that was only in the summary could go unread.
