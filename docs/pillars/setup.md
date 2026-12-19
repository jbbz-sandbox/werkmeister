# The right setup for every task

A workspace's work type and each service's type and archetype pick its setup, so an agent starts with what the task needs and nothing more.

- The work type picks the ICM stages and the contract each one follows: [ICM workflows](../icm-workflows.md).
- Each service's archetype (`node-web`, `react-19`, `node-service`, `node-tool`, `mcp-client`) supplies its default `test:`, `validate:` and stage text: [Registry fragments](../registry-fragments.md).
- Archetypes also pick the MCP servers a workspace's `.mcp.json` gets: [Configuration](../configuration.md). The standards that apply are matched to the files a change touches: [`werkmeister standards`](../cli-reference.md#werkmeister-standards).
- `.werkmeister/werkmeister-context.md` tells the agent how to test and validate each service: [Architecture](../werkmeister-architecture.md#routing-applies-only-to-front-door-services).

The rules of the code standards arrive here as part of the setup, and the checks they set are [gates](gates.md).
