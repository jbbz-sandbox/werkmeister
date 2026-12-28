---
"werkmeister": patch
---

The icm stage contracts now ask for a trial of a host script after its review, before a person gets it (SW-1647). Once the review's Must fix findings are fixed, the agent runs the script in the container with a temporary HOME, from a copy of the files it needs with no `node_modules`, as on a host worktree, and reads what it wrote. A step that can't run there, such as a browser or a login, is named in the hand-off. The review now also lists the absolute paths, Docker calls and host processes the script reaches.
