---
"werkmeister-core": patch
"werkmeister": patch
---

ICM bugfix reproduce stage: when the fix bounds a hold, step 5 now also lists each caller the bound applies to with its longest legitimate hold and the source line that shows it, and checks the bound against the longest; a bound shorter than a real hold needs a refresh or a different bound (SW-1373).
