# DESTRIN: An All-in-One Discord Bot

Destrin is a Discord bot for server management, moderation, security, tickets, community features, and utilities. The current implementation includes prefix and no-prefix management, a permission-aware command registry/help menu, general information commands, authority delegation, a broad Discord moderation command set, opt-in per-server AutoMod, an initial alert-only security system, and configurable event logging.

Destrin — More Control. More Security. One Bot.

## Requirements

- Node.js 22 or newer
- A Discord application and bot token
- The **Message Content** and **Server Members** privileged intents enabled in the Discord Developer Portal
- Bot permissions to read messages and send messages/embeds in the channels where it is used
- Moderation actions additionally require the corresponding Discord bot permissions and a bot role above targets. Configure moderation grants in Discord with `modperm`.

## Setup

1. Install dependencies with `npm install`.
2. Set `DISCORD_TOKEN` in the process environment. Never commit the token.
3. Optionally set `DATABASE_PATH` (defaults to `data/destrin.sqlite`) and `SUPPORT_URL` (must use HTTPS).
4. Run `npm start`.

The default prefix is `?`. Each server can change its own prefix in Discord. Run `npm test` for the automated tests.

## Implemented command surface

- **General:** `help`, `ping`, `uptime`, `invite`, `support`
- **Information:** `botinfo`, `userinfo`, `serverinfo`, `avatar`, `banner`, `servericon`, `serverbanner`, `roleinfo`, `channelinfo`, `emojiinfo`, `membercount`, `permissions`
- **Utilities:** `calculate`
- **Server management:** `prefix`, `noprefix`, `trust`, `modperm`
- **Bot administration:** `extraowner`, `admin`
- **Moderation:** `ban`, `unban`, `kick`, `softban`, `tempban`, `hackban`, `unhackban`, `massban`, `masskick`, `warn`, `warnings`, `clearwarnings`, `timeout`, `untimeout`, `mute`, `unmute`, `tempmute`, `purge` (`p`), `purgebots` (`pb`), `slowmode`, `lock`, `unlock`, `hide`, `unhide`, `lockall`, `unlockall`, `nick`, `resetnick`, `role`, `massrole`, voice controls, case/history/statistics, reports, and moderator notes.
- **AutoMod:** `automod enable|disable|config|whitelist|blacklist|test|status`; configurable message detection and warn/delete/timeout responses. Spam and duplicate counters persist as per-server/user/module hashes. A transactional background worker resumes only confirmed Discord rate-limit rejections, with bounded context recovery; ambiguous outcomes are marked uncertain and never replayed to avoid duplicate punishments. See [AutoMod documentation](docs/AUTOMOD.md) for limitations.
- **Security (initial, alert-only):** `security`, `antinuke`, `antiraid`, `whitelist`, `quarantine`, `unquarantine`, `securitylogs`, `securitytest`, `lockdown`, and `unlockdown`. Configuration and security event history persist per server. Audit-log actor attribution requires one unique target/time match; uncertain actors are never assumed. Automated punitive responses and complete audit-event coverage are not implemented. See [Security documentation](docs/SECURITY.md).
- **Logging:** `logging`, `logging setup`, `logging set`, `logging enable|disable`, `logging config`, and `logging test` configure independent message, member, moderation, role, channel, voice, server, security, and bot destinations. Message content is omitted unless explicitly enabled. See [Logging documentation](docs/LOGGING.md).

`help` is the only help entry point. It privately sends a personalized menu and refreshes the caller's permissions on each component interaction. `translate` is registered but deliberately unavailable until a privacy-reviewed provider is selected; Destrin does not send user text to an unconfigured third-party service. The help menu hides it from regular users.

Prefix changes, no-prefix access, user/role permission grants, authority assignments, and audit events are stored in SQLite. No-prefix access only removes the prefix requirement; all command authorization and cooldown checks still apply.

The actual Discord application owner is immutable. Only that owner can add/remove global Extra Owner and Bot Admin assignments by default; an Extra Owner or Bot Admin can manage those assignments only if explicitly granted the corresponding `authority:manage_extra_owner` or `authority:manage_bot_admin` permission. Authority labels grant no other permissions. Global authority assignments are user-only. `modperm set server:manage @user|@role` creates a server-scoped Server Administrator grant. Moderation permission values include `moderation:warn`, `moderation:kick`, `moderation:ban`, `moderation:timeout`, `moderation:purge`, `moderation:channels`, `moderation:nicknames`, `moderation:roles`, `moderation:voice`, `moderation:cases`, and `moderation:reports`. Server admins can assign only to users/roles below their hierarchy and below the bot's highest role. Trusted labels do not imply permissions.

Moderation cases, audit records, reports, notes, warnings, and temporary-ban/timeout expiration jobs are persisted in SQLite. Punishment notifications omit moderator identity, and a failed DM does not reverse a successful action. Mass actions require `--confirm` and are bounded; softban also requires confirmation. Tempban durations are limited to one year and Discord timeouts to 28 days. Temporary expiration jobs are claimed once and reconcile persisted state after a restart.

The moderation handlers and aliases are registered in the dynamic help system. Case records are created only after the relevant Discord API operation succeeds. The project remains under active development: the new security and logging systems are partial and have not received live Discord verification; automated security response, full audit-log coverage, tickets, and most community features remain incomplete. The moderation command matrix has not been exhaustively verified against Discord. Live Discord staging is **NOT RUN** in this environment. Configuration is managed in Discord where commands exist; no web dashboard is included.

## Project documents

- [Master requirements](DESTRIN_MASTER_PROMPT.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation roadmap](docs/ROADMAP.md)
- [Database design](docs/DATABASE_DESIGN.md)
- [AutoMod](docs/AUTOMOD.md)
- [Security](docs/SECURITY.md)
- [Logging](docs/LOGGING.md)
- [Testing and staging](docs/TESTING.md)
- [Phase 3 moderation test matrix and staging procedure](docs/MODERATION_TEST_MATRIX.md)
