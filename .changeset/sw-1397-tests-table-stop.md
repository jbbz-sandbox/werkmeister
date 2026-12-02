---
"werkmeister": patch
---

`werkmeister pr gate --tests` now stops on a failed exercise or review table check before any lint or test row, as `pr gate` does. Before, it ran every row (about 15 min) and only then failed on the table (SW-1397).
