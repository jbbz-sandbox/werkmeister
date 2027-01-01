---
"werkmeister": minor
"werkmeister-core": minor
---

`werkmeister standards check` now exits 1 when a relative link in a standard points at nothing or leaves its repo; before, it only warned. In `checkStandards`, the message moves from `warnings` to `errors`. If the check starts to fail for you, pull your standards repo or fix the links it names. It also reads links as GitHub does: URL-encoded targets and targets that start at the repo's root with `/` resolve, and a link after an odd backtick or a code block in a list is no longer missed. Generated `w9r-*` skills now read every relative link from the standard's own folder, and leave `#anchor` and `mailto:` links as they are.
