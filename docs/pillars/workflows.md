# Agent workflows

A workspace runs an ICM workflow: a folder of numbered stages, `stages/NN_<name>/`, each with a `CONTEXT.md` contract (one job, its inputs, its outputs and its human check) and an `output/` folder for that run's artifacts. The current stage is the first one whose `output/` is still empty. The work type picks the stages (`feature`, `bugfix`, `refactor`, `spike` and more), and a repo can add workflows of its own.

See [ICM workflows and stages](../icm-workflows.md).
