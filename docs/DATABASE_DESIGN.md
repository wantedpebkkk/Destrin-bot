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

Reserved persistent action record with server, moderator, target, action, optional reason, and timestamp. No moderation commands currently write to this table.

## Operational notes

- Database writes use prepared statements and transactions for related state/audit changes.
- Keep authorization decisions out of the help renderer: command dispatch performs the same permission policy independently.
- Add explicit versioned migrations before further schema changes. The current schema code includes only additive compatibility for the two new prefix columns.
- Define retention and privacy policies for audit and moderation records before deploying those feature sets.
