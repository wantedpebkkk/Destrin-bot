# DESTRIN — Master Requirements

This document consolidates requirements supplied for Destrin in the project requests. Requirements not described in those requests are not inferred here. Later feature families whose detailed behavior was not supplied remain high-level requirements pending a more detailed specification.

## 1. Product and operating principles

Destrin is a premium, advanced, all-in-one Discord bot for server management, moderation, security, automation, ticket management, community features, and utilities. It must be professional, reliable, secure, customizable, and easy to use.

- Default prefix: `?`; allow independently configured server prefixes.
- Support short and full command names, and individually configurable No-Prefix access.
- Use a dynamic, permission-based help system.
- Persist server configuration, authority/permission grants, moderation state, and audit history.
- Support multiple servers with independent configuration.
- Perform configuration and management inside Discord. Do not build a website or external dashboard.
- Do not add casino, betting, gambling, or wagering features.
- Use Discord-native embeds, buttons, dropdowns, selectors, modals, confirmations, and pagination where appropriate.
- Every interactive component must handle expired interactions and recheck permissions before sensitive operations.
- Never expose secrets or bot tokens. Do not claim a command or feature complete if it is only registered or partially implemented.
- Preserve compatibility between modules, update documentation, and test implemented functionality.

## 2. Branding and Discord presentation

Use the Midnight Indigo identity:

| Purpose | Color |
| --- | --- |
| Primary | `#151B2B` |
| Secondary | `#303B63` |
| Accent | `#A9B8F5` |
| Slate | `#20283D` |

Use supporting charcoal and neutral colors. Embeds should have clear titles/descriptions, consistent Destrin branding, appropriate success/warning/error/information colors, restrained emojis, and well-organized controls without unnecessary clutter.

## 3. Authority hierarchy

Implement seven separate levels:

1. **Actual Bot Owner** — immutable owner resolved from Discord application ownership; complete authority over Destrin, every registered command, global settings/statistics/security, Extra Owner and Bot Admin management, server management, maintenance, restart/shutdown, blacklist, and protected administrative functions. No one else may remove, replace, or demote this owner.
2. **Extra Owner** — only explicitly delegated permissions. Cannot modify/protectively override the actual owner, access protected secrets, grant themselves authority, or delegate beyond permissions they possess.
3. **Bot Admin** — separate configurable permissions; does not automatically inherit Extra Owner or owner privileges.
4. **Server Administrator** — assigned server-level powers limited to that server.
5. **Moderator** — individually configurable moderation/management powers.
6. **Trusted User** — selected non-administrative privileges only; trusted status alone grants no moderation or administrative authority.
7. **Regular Member** — public commands and individually granted access.

Support role grants, user overrides, per-server scopes, explicit delegation, optional permission expiration, role-hierarchy protection, and audit records of permission changes. Every command independently checks authorization; help visibility is never authorization.

## 4. Prefix and No-Prefix systems

Prefix commands:

- `?prefix` — display current prefix.
- `?prefix set <new_prefix>` — set a server prefix immediately.
- `?prefix reset` — restore `?`.
- `?prefix add <prefix>` / `?prefix remove <prefix>` — manage extra prefixes when multi-prefix is enabled.

Validate prefixes (non-empty and not excessively long), persist per server, log updates, and ensure the previous prefix stops working unless configured as an extra prefix. Only an authorized server administrator or actual Bot Owner may change prefixes.

No-Prefix commands:

- `<prefix>noprefix @user`
- `<prefix>noprefix remove @user`
- `<prefix>noprefix list`
- `<prefix>noprefix check @user`
- `<prefix>noprefix reset`

No-Prefix access is granted per user and per server unless explicitly configured otherwise. It removes only the prefix requirement; it never bypasses authorization, cooldowns, or security checks. Log grants and removals.

## 5. Command registry and aliases

Use one canonical registry entry per command. A command definition includes canonical name, aliases, category, description, usage, examples, required permissions, cooldown, scope, interaction requirements, and availability. Aliases use the same handler, permissions, cooldown, case records, and canonical help entry. They cannot bypass authorization and must not appear as duplicate help entries.

Supplied alias examples include:

- `p` → `purge`; `pb` → `purgebots`
- `vcm`, `vcmute` → `voicemute`
- `vcum`, `vunmute` → `voiceunmute`
- `vck` → `voicekick`

## 6. Help

The only help entry point is `<current-prefix>help`. Do not implement `help all`, `help search`, `help permissions`, `help myaccess`, or `help <command>`. Build a personalized menu dynamically from the canonical registry and the viewer's actual current permissions.

- Regular Members see only public and authorized commands/categories.
- Moderators see only moderation powers individually assigned to them.
- Server Administrators, Bot Admins, and Extra Owners see only commands their grants permit.
- The actual Bot Owner sees all registered commands/categories.
- Do not reveal inaccessible command names/categories.
- Provide Destrin branding, welcome text, category selection, descriptions, usage/examples, aliases, pagination, back/home navigation, support/invite links.
- Recheck authorization on every interaction; automatically reflect command additions, removals, disabled state, and permission updates.

## 7. General, information, and utility commands

Implement:

`help`, `ping`, `uptime`, `botinfo`, `invite`, `support`, `userinfo [@user]`, `serverinfo`, `avatar [@user]`, `banner [@user]`, `servericon`, `serverbanner`, `roleinfo @role`, `channelinfo #channel`, `emojiinfo :emoji:`, `membercount`, `permissions [@user]`, `calculate <expression>`, and `translate`.

## 8. Phase 2 authority and permission commands

Implement:

- `extraowner add|remove|list|info`
- `admin add|remove|list|info`
- `trust add|remove|list`
- `modperm`
- `modperm set`
- `modperm reset`
- `modperm user`

Authority labels do not imply unlisted permissions. Global owner protection, per-server scoping, user/role hierarchy checks, delegation limits, persistence, authorization checks, and audit logging apply.

## 9. Phase 3 moderation commands

### Member punishments

`ban`, `unban`, `kick`, `softban`, `tempban`, `hackban`, `unhackban`, `massban`, `masskick`.

### Warnings and timeouts

`warn`, `warnings`, `clearwarnings`, `timeout`, `untimeout`, `mute`, `unmute`, `tempmute`.

### Message moderation

`purge` (alias `p`), `purgebots` (alias `pb`), `purge links`, `purge attachments`, `slowmode`.

### Channel moderation

`lock`, `unlock`, `hide`, `unhide`, `lockall`, `unlockall`.

### Nicknames and roles

`nick`, `resetnick`, `role add`, `role remove`, `role info`, `massrole add`, `massrole remove`, `massrole bots`, `massrole humans`.

### Voice moderation

`vcm`, `vcmute`, `voicemute`, `vcum`, `vunmute`, `voiceunmute`, `vck`, `voicekick`, `deafen`, `undeafen`, `move`, `disconnect`.

### Cases and history

`modlogs`, `case`, `cases`, `case edit`, `case revoke`, `case delete`, `reason`, `history`, `modhistory`, `activecases`, `modstats`, `topmods`.

### Reports and notes

`report`, `reports`, `report view`, `report resolve`, `report reject`, `note`, `notes`, `modnote`, `modnotes`.

### Moderation safety and persistence

- Check the relevant existing authority/permission grant before each moderation operation, and check again immediately before sensitive side effects.
- Enforce actor and bot Discord role hierarchy; protect the server owner and actual Bot Owner. Validate IDs, durations, counts, reasons, and arguments.
- Require confirmation for dangerous bulk operations. Do not report success until Discord confirms the action; handle API errors.
- Attempt a DM after each successful punishment. Include server, action, reason, duration, and case reference where applicable. Never disclose moderator username, display name, mention, ID, or identity. A failed DM does not undo the punishment; report delivery status to the moderator.
- Every successful moderation action receives a unique persistent case with case ID, server, target, moderator, action, reason, timestamp, duration, expiry, and status.
- Support case history, editing, revocation, deletion, and auditing.
- Warnings and temporary punishments survive restarts. Restore expiration jobs and prevent duplicate execution.

## 10. Verification and safe rollout

Test every implemented moderation command and alias for dispatch, authorization, valid behavior, invalid arguments, hierarchy, Discord API failures, case/audit creation, DM behavior, and relevant expiration/restart behavior. Test mass-operation confirmation and limits. Use mocks for automated tests and a separate staging server/test accounts for live verification. Never run destructive checks against production servers or members. If staging credentials/server access are unavailable, record live tests as **NOT RUN**.

Run the complete existing test suite, dependency vulnerability checks, secret scanning, and CodeQL after final code changes. Report implemented commands, individually tested commands, automated and live results, security scan results, remaining bugs/limitations, changed files, and commit hashes. Do not mark Phase 3 complete until required checks pass or unavailable external verification is explicitly documented.

## 11. Other named feature families

The supplied project overview requires security/AutoMod, automation, ticket management, logging, and community features, but does not provide their detailed command lists, workflows, or acceptance criteria in the requirements consolidated above. Do not invent those details or represent these feature families as implemented; obtain a detailed specification before implementing them.
