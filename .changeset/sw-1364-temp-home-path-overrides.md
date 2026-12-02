---
"werkmeister-core": patch
"werkmeister": patch
---

The generated `.werkmeister/bin/with-temp-home` now unsets the caller's werkmeister path overrides: `WERKMEISTER_CONFIG_FILE`, `_CACHE_FILE`, `_SERVICES_YAML`, `_PORTS_YAML`, `_MODEL_PRICING_YAML`, `_CERTS_DIR`, `_WORKSPACES_ROOT`, `_REPOS_ROOT` and `_WORKSPACE_CONFIG`. `configPath()` reads `WERKMEISTER_CONFIG_FILE` before HOME. So when a caller exported it (a test helper or a shell), a temp-HOME run used to resolve `~/.werkmeister` to the real one; the overrides `env.sh` exports had the same effect. Now the command's config and home are under its temp HOME. Existing workspaces get the new wrapper at their next `werkmeister machine migrate` or `workspace init` (SW-1364).
