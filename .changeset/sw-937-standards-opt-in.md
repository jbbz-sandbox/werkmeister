---
"werkmeister": minor
"werkmeister-core": minor
---

SW-937: a repo chooses its coding standards in its `.werkmeister/services.yaml`. `repo.standards` replaces the default (`universal:`) set, with `[]` for none, and `repo.standards_remove` drops a standard by name, whether the default set, an archetype or the repo itself brings it in. `werkmeister standards check` reports a name in either key that no standard has, and `werkmeister machine detect` proposes the default set in a new fragment, marked as a guess.

Nothing changes until you edit your fragment. After a change merges, run `werkmeister registry sync`; then run `werkmeister workspace init` in an existing workspace to update its standards table. See "Choosing standards" in `docs/registry-fragments.md`.

Two fixes apply at once. `standards_override.remove` in `workspace.yml` now removes a `universal:` standard too, which it used to ignore. And after a compaction, a JIT workspace is reminded only of the standards active in it.
