# Database design

> **Provisional:** This schema is only a starting point because the authoritative master prompt and supporting documents are absent. Review it against those requirements before treating it as the final data model.

SQLite is used for the initial single-process deployment. WAL mode and foreign-key enforcement are enabled. Store Discord snowflake identifiers as text to avoid integer precision and range issues across runtimes.

## Initial tables

### `guild_settings`

| Column | Type | Purpose |
| --- | --- | --- |
| `guild_id` | `TEXT PRIMARY KEY` | Discord server identifier |
| `command_prefix` | `TEXT NOT NULL` | Per-server prefix; initially defaults to `?` |
| `created_at` | `TEXT NOT NULL` | Row creation timestamp |
| `updated_at` | `TEXT NOT NULL` | Last settings update timestamp |

### `moderation_actions`

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY` | Internal action identifier |
| `guild_id` | `TEXT NOT NULL` | Owning server; references `guild_settings` |
| `moderator_id` | `TEXT NOT NULL` | Actor snowflake |
| `target_id` | `TEXT NOT NULL` | Target snowflake |
| `action` | `TEXT NOT NULL` | Action type |
| `reason` | `TEXT` | Optional reason |
| `created_at` | `TEXT NOT NULL` | Action timestamp |

Additional feature schemas, retention periods, privacy requirements, and indexes must be decided after the missing requirements are available. Add forward-only schema migrations before evolving existing deployments; avoid destructive schema changes without a reviewed migration.
