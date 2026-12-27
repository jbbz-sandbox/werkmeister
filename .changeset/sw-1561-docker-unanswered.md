---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1561: `werkmeister budget status`, `feature up`, `pr gate` and `pr open` say within 5 seconds that Docker isn't answering instead of waiting silently. `budget status` then shows the rest of its output. The others keep trying for 2 minutes and carry on if Docker answers, else exit 75 and suggest restarting Docker.
