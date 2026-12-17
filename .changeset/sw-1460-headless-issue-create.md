---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1460: an autonomous workspace with no issue now gets a pre-approved `werkmeister issue create --project <KEY>:*` rule, so a headless run can file a follow-up without a permission prompt. `<KEY>` is the one project `issue create` accepts there: workspace.yml `project:`, else the default project, else the only one. If none of those resolves, there is no rule. The rule is generated only when the workspace's own workspace.yml is autonomous, never for a person's workspace that `pr watch` wakes. In an autonomous workspace, `issue create` now also refuses a `--body-file` under a dot-path (`.env.<service>`, which holds secrets, `.werkmeister/`, `.git/`; symlinks included), and a `--relates` key outside the workspace's own project. The autonomous deny list adds `Read(/.env.*)`, so a run can't copy those secrets into an issue some other way.
