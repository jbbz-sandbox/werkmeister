---
"werkmeister": patch
"werkmeister-ui": patch
---

The browser dashboard takes `?theme=light` or `?theme=dark` on its URL to force that palette, whatever the browser prefers (SW-1253). The MCP App views (Claude Desktop) now take their colours from the host app's theme too, not the OS preference.
