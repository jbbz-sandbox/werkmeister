# Debug a service

```bash
# Tail logs for a specific service
werkmeister feature logs my-feature frontend

# Check service endpoints
werkmeister feature services my-feature

# Access the service directly (bypassing Caddy)
curl http://localhost:11101/  # frontend at slot 1, offset 1

# Access via Caddy with feature header
curl -H "X-Feature: my-feature" https://frontend.local.werkmeister.io/

# Check container status
werkmeister feature status -v

# Restart after fixing
werkmeister feature restart my-feature
```
