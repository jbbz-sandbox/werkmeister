---
"werkmeister-core": patch
---

Follow-up messages in a Claude PR-reconcile chat now keep the first turn's block on Bash, Edit and Write, whatever mode the chat last ran in, and Continue in Terminal opens the chat with the same limits. Every turn, the first one too, now also blocks NotebookEdit and starts none of your MCP servers, so you can't use your own MCP tools in these chats. The chat holds text written by the PR's author.
