# Configurable logging

Logging destinations are configured independently for `messages`, `members`, `moderation`, `roles`, `channels`, `voice`, `server`, `security`, and `bot`. Settings are stored per server in SQLite. Configuration commands require server-management permission.

## Commands

- `?logging` lists all destinations and message-content privacy state.
- `?logging setup <category> #channel` sets and enables a destination.
- `?logging set <category> #channel` changes a destination without changing its enabled state.
- `?logging enable <category>` and `?logging disable <category>` control delivery.
- `?logging config messages content on|off` enables or disables optional content capture; it is off by default.
- `?logging test <category>` sends a test embed to an enabled destination.

## Behavior and limitations

Selected message create/edit/delete events, member join/leave, bans, role/channel changes, voice activity, server updates, security events/actions, bot startup, and gateway errors are sent as Midnight Indigo embeds. Message content is included only when explicitly enabled and is truncated before delivery. The security event table does not retain message text.

Log events have per-server/category/source deduplication claims. A Discord send failure is recorded as failed, not automatically retried, and should not affect the action that emitted it. Failed log claims remain deduplicated; use a new test event or inspect the configured channel rather than assuming delivery succeeded. Missing or inaccessible channels are reported as delivery failures. Log claim rows older than 90 days are pruned during database initialization.

This is not yet a complete audit log: all Discord event types, actor enrichment, failed command/moderation actions, and guaranteed delivery recovery are not implemented. Ensure the bot can view and send embeds in each configured channel, restrict channel access appropriately, and apply server privacy/retention policies before enabling message content.
