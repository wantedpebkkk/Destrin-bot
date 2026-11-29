# Architecture

> **Provisional:** `DESTRIN_MASTER_PROMPT.md` and the referenced source documents were not included in the repository. This design is an initial foundation based only on the high-level repository request and must be checked against the actual requirements before expanding it.

## Runtime and boundaries

- **Runtime:** Node.js 22+ with ECMAScript modules.
- **Discord API:** discord.js 14. Message-prefix commands require the Message Content privileged intent to be enabled in the Discord Developer Portal as well as requested by the client.
- **Entry point:** `src/index.js` owns the Discord client lifecycle and wires events to the command handler.
- **Configuration:** `src/config.js` reads secrets and runtime settings from environment variables. Tokens are not stored in files or logged.
- **Commands:** `src/commands.js` contains the command registry. `?help` renders the registry so it cannot announce unregistered features.
- **Persistence:** `src/database.js` initializes SQLite tables; future feature modules should use parameterized database operations and explicit migrations.

Keep Discord event handling, permission checks, domain logic, and persistence separable as features are added. Destructive or privileged actions should be permission-gated, auditable, and tested before they are exposed as commands.

## Initial structure

```text
src/
  commands.js       Command registry and message dispatch
  config.js         Validated environment configuration
  database.js       SQLite initialization
  index.js          Discord client startup and shutdown
test/               Node built-in test runner tests
docs/               Architecture, roadmap, and database design
```

This is a scaffold, not a complete moderation/security/ticket implementation. Missing source requirements must be supplied before assigning detailed feature behavior or declaring completion.
