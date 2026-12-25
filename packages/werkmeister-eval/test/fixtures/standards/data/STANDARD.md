---
domain: data
applies_to:
  - "**/pipelines/**"
  - "**/*.py"
phase: [implement, review]
summary: Data standard — epoch-ms timestamps, 0 when missing.
---
# Data

Timestamps are epoch milliseconds; a missing one is `0`.
