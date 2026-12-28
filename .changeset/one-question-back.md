---
"werkmeister": minor
---

Esc goes back one question in the terminal wizards: `machine setup`, `workspace new`, `project add` and `machine config --write`. Your earlier answer is offered again. Keep it and the later answers stay as defaults; change it and the questions after it start fresh. Esc stops at a step that already took effect, such as a project you added. Ctrl-C still aborts, and piped input works as before.
