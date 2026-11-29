# Destrin

Destrin is a Discord bot foundation for server management, moderation, security, tickets, community features, and utilities. The current implementation covers prefix and no-prefix management, a permission-aware command registry/help menu, and general information commands. It is **not yet a complete moderation, security, or ticket bot**.

## Requirements

- Node.js 22 or newer
- A Discord application and bot token
- The **Message Content** and **Server Members** privileged intents enabled in the Discord Developer Portal
- Bot permissions to read messages and send messages/embeds in the channels where it is used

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

`help` is the only help entry point. It privately sends a personalized menu and refreshes the caller's permissions on each component interaction. `translate` is registered but deliberately unavailable until a privacy-reviewed provider is selected; Destrin does not send user text to an unconfigured third-party service. The help menu hides it from regular users.

Prefix changes, no-prefix access, user/role permission grants, authority assignments, and audit events are stored in SQLite. No-prefix access only removes the prefix requirement; all command authorization and cooldown checks still apply.

The actual Discord application owner is immutable. Only that owner can add/remove global Extra Owner and Bot Admin assignments by default; an Extra Owner or Bot Admin can manage those assignments only if explicitly granted the corresponding `authority:manage_extra_owner` or `authority:manage_bot_admin` permission. Authority labels grant no other permissions. Global authority assignments are user-only. `modperm set server:manage @user|@role` creates a server-scoped Server Administrator grant; other `modperm set` choices are `moderation:warn`, `moderation:kick`, `moderation:ban`, `moderation:timeout`, and `moderation:purge`. Server admins can assign only to users/roles below their hierarchy and below the bot's highest role. Trusted labels do not imply permissions.

The moderation commands, AutoMod/security controls, ticket management, logging destinations, and community features remain unimplemented and are not advertised as available commands. `modperm` configures authorization grants for the planned moderation commands, but does not perform moderation actions. Configuration is managed in Discord where commands exist; no web dashboard is included.

## Project documents

- [Architecture](docs/ARCHITECTURE.md)
- [Implementation roadmap](docs/ROADMAP.md)
- [Database design](docs/DATABASE_DESIGN.md)
