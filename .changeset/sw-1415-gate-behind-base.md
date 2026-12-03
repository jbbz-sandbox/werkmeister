---
"werkmeister": patch
---

`werkmeister pr gate` no longer fails a branch that isn't pushed yet and is behind `origin/<base>` when the rebase would apply with no conflict. It checks with `git merge-tree --write-tree`, which moves no ref or file, and passes the base row with a note that `pr open` rebases the branch and reruns the tests on the result. The lint and test rows then run on HEAD as it is. If the rebase would conflict, or a `linguist-generated` file changed on both sides, the row still fails with the `git -C <repo> rebase origin/<base>` to run. Before, you had to rebase by hand, fix any commit hash the PR file named and rerun the whole gate (SW-1415).
