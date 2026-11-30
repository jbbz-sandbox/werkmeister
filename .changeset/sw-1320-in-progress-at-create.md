---
"werkmeister": minor
"werkmeister-core": minor
---

SW-1320: creating a workspace (`werkmeister workspace new`, the create form, the MCP `create-workspace` tool, `/next-wave`) now moves its issue, and each `group:` member, to In Progress as the last step, with the comment `Workspace <name> created on <machine>.`, so a second machine's next wave no longer picks up the same ticket. A create that fails moves nothing. `werkmeister issue start` then leaves the status alone, and cycle time still starts there. `werkmeister issue ready` for a project without a board lists only issues not yet started: Jira `statusCategory = "To Do"`, GitHub open issues without the project's `in_progress` or `in_review` label; the `/next-wave` skill's no-projects query matches. `werkmeister workspace abandon --keep-open` on GitHub now removes the issue's `status:` labels, so the parked issue shows up in later waves. A GitHub Projects board still lists a claimed issue in its ready column until its card is moved (follow-up SW-1323).
