# Contributing

## Requirements

- Node.js 22 or newer.
- Install the locked dependencies with `npm ci`.
- Set `DISCORD_TOKEN` only in the local process environment when running the bot. Never commit tokens or credentials.

## Development and validation

- Run the existing automated suite with `npm test` (`node:test`).
- No separate lint or build script is currently defined in `package.json`.
- Add focused tests for behavior and failure paths; use mocked Discord objects for automated tests. Only use a separate staging server for live Discord validation.
- For AutoMod changes, cover persisted counters, duplicate concurrent deliveries, bounded retry exhaustion, database failures, and interrupted claims. Retry only API outcomes known to have been rejected; mark transport/5xx outcomes uncertain and do not replay them.
- For security changes, test disabled/enabled state, server isolation, threshold boundaries, unique/ambiguous/missing audit records, whitelist exemptions, duplicate/concurrent delivery, Discord permission failures, and reversible recovery. Never infer an actor from an absent or ambiguous audit record or claim alert-only detection is enforcement.
- For logging changes, test every category, channel permissions/missing destinations, privacy defaults, concurrent duplicate events, and delivery failures. Log delivery must not interrupt a successfully completed moderation or security action.
- Live Discord tests must use an isolated staging server and test accounts. Keep destructive lock/quarantine tests opt-in and reversible; record unavailable staging access as NOT RUN.
- Keep server data scoped by guild, use prepared SQLite statements and transactions for related writes, and audit permission/configuration changes.
- Preserve the canonical command registry: aliases resolve to one command definition and share its handler, authorization, and cooldown.
- Update the relevant documentation and changelog when behavior changes. Clearly document incomplete behavior and never advertise a placeholder as implemented.
