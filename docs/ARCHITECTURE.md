# Architecture

The implementation follows the supplied Destrin prompt's Midnight Indigo visual identity and Discord-native interaction requirement. It does not include a website or dashboard.

## Runtime and boundaries

- **Runtime:** Node.js 22+ with ECMAScript modules.
- **Discord API:** discord.js 14. Message-prefix parsing requires the Message Content privileged intent. Current-member rechecks for private help interactions require the Server Members intent.
- **Entry point:** `src/index.js` owns the Discord client lifecycle, resolves the Discord application owner, and wires message events to the command handler.
- **Configuration:** `src/config.js` reads the bot token, SQLite path, and optional HTTPS support link from environment variables. The token is never logged. The default command prefix is `?`; server prefixes are changed in Discord.
- **Registry and dispatch:** `src/registry.js` keeps one canonical command entry per command and maps aliases back to it. `src/commands.js` resolves guild prefixes, checks authorization, and enforces a cooldown keyed by canonical name.
- **Command modules:** `src/general-commands.js` implements information/utilities. `src/prefix-commands.js` manages per-server prefixes and no-prefix grants.
- **Authority commands:** `src/authority-commands.js` exposes Extra Owner, Bot Admin, trusted-user, and moderator/server permission management through the existing registry.
- **Moderation:** `src/moderation-commands.js` implements member punishments, message/channel/role/voice management, cases, reports, notes, and the temporary-punishment expiration worker.
- **AutoMod:** `src/automod.js` stores per-server message policies, persistent hashed spam/duplicate counters, and unique message/rule event outcomes. Its background worker transactionally resumes only persisted, confirmed Discord rate-limit rejections; uncertain external outcomes are terminalized without replay. `src/index.js` runs startup recovery before starting the worker and stops it during shutdown.
- **Security:** `src/security.js` stores per-server security policy and event history, correlates selected gateway events with a unique audit-log target/time match, and emits alert-only detections. `src/index.js` wires the covered Discord gateway events. Missing or ambiguous audit entries are recorded as unknown; they never identify a guessed actor or trigger automatic punishment. Manual quarantine uses a Discord timeout and persists the previous timeout; lockdown snapshots channel overwrites before applying changes so recovery remains available after partial failure.
- **Logging:** `src/logging.js` configures independent server destinations and privacy-aware embed delivery. `src/index.js` forwards selected message, member, moderation, role, channel, voice, server, and bot events. Delivery claims are keyed by guild/category/source, and delivery failures are recorded without changing the outcome of the originating action.
- **Authorization:** `src/permissions.js` applies immutable application-owner, Discord server-management, explicit user/role grants, denial, and expiration checks. Help visibility is derived from this policy, but execution checks it independently.
- **Help:** `src/help.js` sends the caller a private, interactive category menu. It fetches current guild membership and recalculates allowed commands on every component interaction; the component collector expires and disables controls.
- **Persistence:** `src/database.js` initializes SQLite with WAL and foreign-key enforcement. Use parameterized operations, guild-scoped records, and audit events for configuration changes.
- **Calculator:** `src/calculator.js` parses arithmetic with a bounded grammar; it does not evaluate arbitrary JavaScript.

## Authorization invariants

- The actual Bot Owner is resolved from the Discord application owner/team data. Owner authority is not stored as a mutable grant.
- Extra Owner, Bot Admin, Server Administrator, Moderator, Trusted User, and Regular Member are distinct. Extra Owner and Bot Admin labels do not imply permissions; each additional permission must be granted explicitly.
- Only the application owner can manage global authority assignments by default. An Extra Owner/Bot Admin can do so only with the separately delegated matching management permission. The Bot Owner cannot be targeted by any assignment or removal.
- Server `modperm` assignments are limited to an allowlisted server-management/moderation permission set. Managers must be above the target user/role in Discord's hierarchy, and role targets must also be below the bot's highest role.
- Each moderation command has a specific server permission grant. Targeted actions recheck authorization immediately before Discord calls and enforce both actor and bot role hierarchy where the target is a member. Mass actions are explicit, bounded, and require `--confirm`.
- Delegated permissions are scoped to a guild unless an actual Bot Owner explicitly creates a global user grant. Delegators cannot grant themselves authority or delegate beyond their own active grant duration.
- A user-specific grant overrides role grants; role denials win over role allows. Expired grants do not authorize actions.
- No-prefix grants are per-server and never bypass permissions or cooldowns.
- Help is sent by DM to avoid exposing a user's personalized command inventory in a public channel. Current permissions are rechecked during navigation.
- A moderation case, compatibility action row, and audit event are written transactionally after Discord confirms an action. Punishment DMs contain server/action/reason/duration/case information without moderator identity; DM failure does not roll back a punishment.
- Temporary bans/timeouts are represented by a case and a persistent expiration row. The worker claims due rows atomically; timed-out Discord restrictions expire natively, and persisted jobs reconcile with current ban/timeout state after a process restart.

## Current gaps

`translate` remains unavailable until a privacy-reviewed provider is selected. Permission assignments can be created through the Phase 2 command workflow; management for unrelated global settings is not implemented. AutoMod has persistent hashed counters and a restart-safe worker for confirmed rate-limit rejections; ambiguous interrupted Discord requests are terminalized without replay. Security detection and configurable logging are initial, partial implementations: automated response policies, full webhook/permission/raid coverage, comprehensive event logging, and full command/event verification remain incomplete. Ticketing and most community commands remain unavailable. No live Discord verification has been performed. See [security](SECURITY.md), [logging](LOGGING.md), [testing](TESTING.md), and the [moderation test matrix](MODERATION_TEST_MATRIX.md).

## Source layout

```text
src/
  calculator.js          Safe arithmetic parser
  authority-commands.js  Bot and server authority workflows
  automod.js             Server-scoped AutoMod detection and action handling
  commands.js            Registry construction and message dispatch
  config.js              Environment validation
  database.js            SQLite schema and additive compatibility changes
  general-commands.js    Information and utility commands
  help.js                Permission-aware private component menu
  index.js               Discord lifecycle and event wiring
  moderation-commands.js Moderation workflows, case tracking, expiry jobs
  security.js            Alert-only server security and recovery commands
  logging.js             Per-server logging configuration and event delivery
  permissions.js         Authorization and delegation primitives
  prefix-commands.js     Server prefix and no-prefix commands
  registry.js            Canonical command and alias mapping
test/                    Node built-in test runner
docs/                    Architecture, roadmap, and database design
```
