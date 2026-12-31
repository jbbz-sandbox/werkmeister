---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1644: `werkmeister internal acp` now sends the daemon the conversation of a session inside a workspace, not only a status line: prompts, replies, tool call titles and states, and permission requests with their options. File contents, tool input and tool output are not sent. The daemon keeps it in memory only, up to 512 kB per session and 32 MB in all, and serves it on `GET /api/acp/conversation`, so a client that joins late sees the conversation so far. A workspace token reads only its own workspace. To turn it off, set `acp_conversation: false` in `~/.werkmeister/config.yaml`. The VS Code cards are unchanged. The daemon also no longer quotes a request body that is not valid JSON in its log or its reply.
