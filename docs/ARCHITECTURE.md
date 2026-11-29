# Architecture

The implementation follows the supplied Destrin prompt's Midnight Indigo visual identity and Discord-native interaction requirement. It does not include a website or dashboard.

## Runtime and boundaries

- **Runtime:** Node.js 22+ with ECMAScript modules.
- **Discord API:** discord.js 14. Message-prefix parsing requires the Message Content privileged intent. Current-member rechecks for private help interactions require the Server Members intent.
- **Entry point:** `src/index.js` owns the Discord client lifecycle, resolves the Discord application owner, and wires message events to the command handler.
- **Configuration:** `src/config.js` reads the bot token, SQLite path, and optional HTTPS support link from environment variables. The token is never logged. The default command prefix is `?`; server prefixes are changed in Discord.
- **Registry and dispatch:** `src/registry.js` keeps one canonical command entry per command and maps aliases back to it. `src/commands.js` resolves guild prefixes, checks authorization, and enforces a cooldown keyed by canonical name.
- **Command modules:** `src/general-commands.js` implements information/utilities. `src/prefix-commands.js` manages per-server prefixes and no-prefix grants.
- **Authorization:** `src/permissions.js` applies owner, Discord server-management, user-grant, role-grant, denial, and expiration checks. Help visibility is derived from this policy, but execution checks it independently.
- **Help:** `src/help.js` sends the caller a private, interactive category menu. It fetches current guild membership and recalculates allowed commands on every component interaction; the component collector expires and disables controls.
- **Persistence:** `src/database.js` initializes SQLite with WAL and foreign-key enforcement. Use parameterized operations, guild-scoped records, and audit events for configuration changes.
- **Calculator:** `src/calculator.js` parses arithmetic with a bounded grammar; it does not evaluate arbitrary JavaScript.

## Authorization invariants

- The actual Bot Owner is resolved from the Discord application owner/team data. Owner authority is not stored as a mutable grant.
- Extra authority is not implied by server Administrator, moderation permissions, or trusted-user status. Sensitive commands must declare permission requirements or an explicit authorization policy.
- Delegated permissions are scoped to a guild unless an actual Bot Owner explicitly creates a global user grant. Delegators cannot grant themselves authority or delegate beyond their own active grant duration.
- A user-specific grant overrides role grants; role denials win over role allows. Expired grants do not authorize actions.
- No-prefix grants are per-server and never bypass permissions or cooldowns.
- Help is sent by DM to avoid exposing a user's personalized command inventory in a public channel. Current permissions are rechecked during navigation.

## Current gaps

`translate` remains unavailable until a privacy-reviewed provider is selected. Permission grant/revoke services exist, but there is not yet a Discord command workflow for administrators to manage all authority grants. Moderation, AutoMod/security, ticketing, detailed logging destinations, and community commands are not implemented. See the [roadmap](ROADMAP.md).

## Source layout

```text
src/
  calculator.js          Safe arithmetic parser
  commands.js            Registry construction and message dispatch
  config.js              Environment validation
  database.js            SQLite schema and additive compatibility changes
  general-commands.js    Information and utility commands
  help.js                Permission-aware private component menu
  index.js               Discord lifecycle and event wiring
  permissions.js         Authorization and delegation primitives
  prefix-commands.js     Server prefix and no-prefix commands
  registry.js            Canonical command and alias mapping
test/                    Node built-in test runner
docs/                    Architecture, roadmap, and database design
```
