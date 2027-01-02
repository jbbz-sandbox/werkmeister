---
"werkmeister": patch
"werkmeister-core": patch
"werkmeister-vscode": patch
---

In VS Code, a resume link for one of a workspace's two sessions now shows the right terminal in three rare cases. A session running in the workspace's tmux session is attached to, even when the other session's tab is open. A session silent for over a day is still recognised, so its own tab is shown, and a link for the other one brings the "not opened" warning. That warning no longer appears by mistake when a crashed session's process id was reused by another program.
