---
"werkmeister": minor
---

ICM work types also load from the organization repo, `<standards_dir>/.werkmeister/workflows/<type>/`, where `<standards_dir>` is the checkout `overrides.standards_dir` names (SW-1595). A type several repos share now lives in one place. A workspace repo's type and one in `~/.werkmeister/workflows/` still win over it, and it wins over the built-in; init names the folders it shadows. The create form lists these types, and they may ask only for the grants a repo's type may.
