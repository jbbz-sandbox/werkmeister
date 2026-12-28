---
"werkmeister": patch
---

SW-1643: routed `https://` hosts now use the certificate `machine setup` made and your machine trusts, so browsers and `curl` open them without a certificate error. Before, the proxy always used its own untrusted certificate. A host the setup certificate doesn't cover, or a certificate that is missing, broken or expired, still gets the proxy's own. To pick it up, run `werkmeister infra proxy-reload` once; if you set `ingress.certs_dir` to your own folder, run `werkmeister infra up` first, so the proxy sees that folder. On Linux setup doesn't trust the certificate for you: add `~/.docker/certs/localhost.crt` to your trust store. A proxy reload also checks that Caddy can load the new config first, and keeps the running one if it can't.
