---
"werkmeister": patch
"werkmeister-mcp": patch
---

`werkmeister feature open`, the `open-feature` MCP tool and the dashboard's feature browser, given no url, open the first of the workspace's own routed services instead of the first routed host on the machine, which could be another service's or a remote host. When none of the workspace's services is routed they ask for an explicit url and name the services (SW-1451).
