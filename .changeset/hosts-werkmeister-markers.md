---
"werkmeister": patch
---

The ingress block in `/etc/hosts` is now marked `# BEGIN werkmeister ingress` / `# END werkmeister ingress`. An existing `sandbox` block is read as the same block: `machine setup --check` reports it as stale, and the next `machine setup` rewrites it in place with the new markers.
