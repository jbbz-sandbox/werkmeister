# Browser tests

```bash
# Make sure the feature is running
werkmeister feature up my-feature

# Run all Playwright tests
werkmeister feature test my-feature

# Run a specific test file
werkmeister feature test my-feature -- tests/checkout.spec.ts

# Run in headed mode for debugging
werkmeister feature test my-feature -- --headed --debug
```

The test command sets `WERKMEISTER_FEATURE` and `WERKMEISTER_SLOT` in the Playwright process environment. Your Playwright config can use these to set the `X-Feature` header on all requests.
