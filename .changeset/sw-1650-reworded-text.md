---
"werkmeister-core": patch
"werkmeister": patch
---

When a change rewords text a program prints or a value it exports, the stage contracts now say to search the tests for the old text and for readers of that value before the gate run (SW-1650). The rule it sharpens was only in the bugfix workflow's fix stage; the feature and refactor implement stages and the w9r-extension build stage now carry it too.
