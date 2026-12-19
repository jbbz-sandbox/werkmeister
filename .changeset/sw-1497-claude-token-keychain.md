---
"werkmeister-core": patch
---

SW-1497: when `CLAUDE_CODE_OAUTH_TOKEN` is empty, `with-temp-home --claude-token` now reads the token from the macOS Keychain item `claude-code-oauth-token` for `$USER`. It does this only from the person's own terminal, never inside a Claude session, and never prints the token. When neither has a token, the error now also names the item and the command that stores it. The host-script rule's real-claude hand-off is now one `sh <absolute path>` line, with the `pbpaste` lines kept as the fallback.
