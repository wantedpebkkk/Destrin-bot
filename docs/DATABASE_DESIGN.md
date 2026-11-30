# Database design

SQLite is used for this initial single-process deployment. WAL mode and foreign-key enforcement are enabled. Discord snowflake identifiers are stored as text to avoid integer precision issues. Existing `guild_settings` tables are updated additively when the new prefix columns are first used.

## Tables

### `guild_settings`

| Column | Type | Purpose |
| --- | --- | --- |
| `guild_id` | `TEXT PRIMARY KEY` | Discord server identifier |
| `command_prefix` | `TEXT NOT NULL` | Per-server prefix; defaults to `?` |
| `additional_prefixes_enabled` | `INTEGER NOT NULL` | Enables the additional-prefix list |
| `additional_prefixes` | `TEXT NOT NULL` | JSON array of extra prefixes |
| `created_at`, `updated_at` | `TEXT NOT NULL` | Row creation and last update timestamps |

### `no_prefix_grants`

| Column | Type | Purpose |
| --- | --- | --- |
| `guild_id` | `TEXT NOT NULL` | Server scope; cascades with server settings |
| `user_id` | `TEXT NOT NULL` | User allowed to invoke registered commands without the prefix |
| `granted_by` | `TEXT NOT NULL` | Granting moderator snowflake |
| `created_at` | `TEXT NOT NULL` | Grant timestamp |

The `(guild_id, user_id)` pair is the primary key. These grants do not grant any command permission.

### `permission_grants`

Stores per-guild user/role grants and global user grants with `permission`, `effect` (`allow`/`deny`), `granted_by`, optional `expires_at`, and `created_at`. Global Extra Owner/Bot Admin labels are stored using `authority:extra_owner` and `authority:bot_admin`; management rights such as `authority:manage_extra_owner` remain separate. Global grants are limited to user targets and owner-protected. The actual Bot Owner is not represented as a grant and cannot be changed through the permission service.

### `audit_log`

Stores `guild_id`, `actor_id`, action name, optional `target_id`, JSON `details`, and timestamp. Prefix/no-prefix changes, trusted-user assignments, and permission/authority changes are audited as grants or revocations.

### `moderation_actions`

Compatibility action history written alongside each completed moderation case, with server, moderator, target, action, reason, and timestamp.

### `moderation_cases`

Each confirmed moderation action receives an autoincremented case ID and stores the guild, target, moderator, action, reason, creation time, optional duration/expiry, and lifecycle status (`active`, `expired`, `revoked`, or `deleted`). Guild/target indexes support history queries. Editing or hiding a case creates a separate audit event; case deletion is a soft-delete so the audit history remains available.

### `temporary_moderation`

One row per temporary ban or timeout links a case to its guild, target, action, immutable punishment reason, expiry, processing status, retry count/backoff, and last error. Status transitions are conditional and persisted (`pending`, `processing`, `completed`, `failed`) to prevent simultaneous workers from claiming the same expiration. Startup polling restores due pending work and reconciles interrupted work with Discord state; transient failures are retried with bounded exponential backoff and eventually marked failed. Discord timeouts expire natively; the worker avoids clearing a newer timeout. Editing a case's display reason does not change the stored punishment reason used for expiry verification.

### `moderation_reports`

Stores user-submitted reports, optional target, details, open/resolved/rejected state, resolver, resolution, and timestamps. Reports are scoped to a guild.

### `moderation_notes`

Stores private moderator notes scoped to a guild and target, with the author and creation timestamp. Additions are also written to `audit_log`.

### AutoMod

- `automod_settings` stores one enabled flag and JSON policy per server. Modules are disabled until explicitly enabled by an authorized server manager.
- `automod_lists` stores unique server-scoped whitelist and blacklist entries. Whitelisted users/roles/channels are exempt; blacklisted terms/domains inform the detectors.
- `automod_events` stores one unique `(guild_id, message_id, module)` claim, action and context-fetch attempt counts, optional retry time/type, outcome certainty, processing stage, original channel/action context, last error, and action result. The unique constraint and conditional transactional claims prevent duplicate event delivery or concurrent retry workers from repeating a Discord action. The retry worker resumes persisted HTTP 429 rejections, which confirm that the attempted action was rejected; bounded context-fetch retries do not issue an enforcement action. Startup recovery safely reschedules pre-action context restoration and marks abandoned external-action claims uncertain without replaying them.
- `automod_message_history` stores rolling message timestamps and SHA-256 content hashes, keyed by server/module/message and indexed by server/user/module/time. This supports restart-persistent spam and duplicate counts without retaining raw message contents. Rows older than one minute are pruned transactionally during AutoMod message handling.

AutoMod retries explicit HTTP 429 rejections up to three enforcement attempts with jittered exponential backoff; the background worker honors Discord's `retry_after` and resumes persisted due jobs after restart. Context fetches have an independent bound. Other action errors are terminal, and ambiguous interrupted requests are marked uncertain rather than confirmed failed or replayed. A confirmed AutoMod action also creates a `moderation_cases` row and compatibility `moderation_actions` row. See [AutoMod](AUTOMOD.md) for commands, behavior, privacy, recovery guarantees, and limitations.

### Security and logging

- `security_settings` stores the per-server enable flag, JSON module thresholds/windows, and last updater. `security_whitelist` stores unique server/user exemptions.
- `security_events` stores unique `(guild_id, event_id)` observations, target/actor IDs, attribution certainty, outcome, and JSON context. Message content is not persisted here. The actor is populated only from a unique audit-log match; unavailable or ambiguous matches remain unknown. The actor/window index supports threshold checks.
- `security_lockdowns` stores the original everyone-overwrite values before lockdown permissions are changed. The snapshot is written before Discord edits and retained after partial failures so `unlockdown` can attempt recovery.
- `security_quarantines` stores the actor, prior timeout timestamp, and quarantine expiration before the Discord timeout request. If the action outcome or later audit write is uncertain, the durable row blocks duplicate quarantine attempts and supports manual `unquarantine` recovery.
- `logging_settings` stores one category/channel/enable/content-privacy row per server. `logging_events` uses a primary key on guild/category/source to suppress duplicate delivery. A failed delivery is recorded and is not automatically retried; logging failures do not roll back Discord actions.
- Logging event claims and security observations older than 90 days are pruned on database initialization. The database does not store raw message content for security detections; optional message logging content is sent to the configured Discord destination only.

## Operational notes

- Database writes use prepared statements and transactions for related state/audit changes.
- Keep authorization decisions out of the help renderer: command dispatch performs the same permission policy independently.
- Schema compatibility is handled through additive column migrations for existing prefix settings and temporary-moderation retry metadata. Add explicit versioned migrations before further schema changes.
- AutoMod tables are initialized idempotently for both new and existing SQLite databases.
- Define retention and privacy policies for audit and moderation records before deploying to production.
