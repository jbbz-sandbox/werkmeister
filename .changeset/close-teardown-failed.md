---
"werkmeister": patch
---

`workspace close` no longer deletes a workspace folder when `docker compose down` fails. It stops with the compose output and keeps the folder (and its `compose.yml`), so closing again tears the containers down. Before, the folder went and the close reported ok while the containers stayed, and came back with the next Docker start.
