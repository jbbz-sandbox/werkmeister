# Browser

Open any workspace in the browser you already use: a cookie picks which workspace's containers answer.

## Pick a workspace

Open `/__werkmeister` on any routed host, such as `https://frontend.local.werkmeister.io/__werkmeister`, and choose a feature. That sets the `X-Feature` cookie for 30 days. The address stays the same for every feature; only the containers behind it change.

Clear the choice on the same page to go back to the baseline.

## What the cookie does

The Caddy proxy on your machine reads the cookie on each request:

- The feature runs that service: its container answers.
- It doesn't: the shared baseline answers.

So a feature that changes one service needs only that one running.

## Two features side by side

A browser profile holds one cookie, so it shows one feature at a time. To see two, open a window for each:

```bash
werkmeister feature open checkout-retry
werkmeister feature open search-filter
```

Each command starts a separate Chrome window with the cookie set and the feature's name in its title. In an agent session, the `open-feature` MCP tool does the same.

## Without a browser

Send the choice as a header:

```bash
curl -H "X-Feature: checkout-retry" https://frontend.local.werkmeister.io/
```

`werkmeister feature test` runs a repo's Playwright tests against a feature: see [Browser tests](../tasks/browser-tests.md).

## Related

- [Feature selector UI](../concepts.md#feature-selector-ui)
- [Browser tests](../tasks/browser-tests.md)
- [How routing works](../werkmeister-architecture.md#1-reverse-proxy-caddy)
