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

## 11. AutoMod

Implement per-server configurable detection for bad words, spam, duplicate messages, excessive capitals/emojis, mass mentions, invite links, suspicious links, advertisements, and attachment restrictions. Support warning, deletion, timeout, and other permitted responses; whitelist/blacklist and exemption rules; false-positive handling; logging; persistent configuration; and protection from bypasses and repeated execution.

Commands: `automod`, `automod enable`, `automod disable`, `automod config`, `automod whitelist`, `automod blacklist`, `automod test`, and `automod status`. Only advertise and document actual implemented behavior.

Persist rolling spam/duplicate counters per server, user, and detection module while avoiding raw message-content retention. Retry only API outcomes known to have been rejected, with bounded attempts and backoff. Record abandoned or ambiguous external requests as uncertain and do not replay them unless their outcome can be safely reconciled; exact-once external actions cannot be assumed from a database claim alone.

## 12. Anti-Nuke and server security

Provide configurable detection and response for unauthorized bans/kicks, channel/role create or delete, webhook and bot abuse, administrator/permission changes, raids, spam, mass mentions, invite spam, suspicious links, and alt-account risk signals. Alt-account signals must not be presented as certainty. Support security whitelists, quarantine, emergency lockdown, alerts, automated responses, security audit logs, recovery procedures, and commands `security`, `antiraid`, `antinuke`, `whitelist`, `quarantine`, `unquarantine`, `securitylogs`, `securitytest`, `lockdown`, and `unlockdown` with the supplied enable/disable/config operations.

## 13. Logging

Support independent persistent destinations and enable/disable controls for messages, members, moderation, roles, channels, voice, server, security, and bot events. Include log setup/configuration/testing, structured embeds, error handling, and privacy controls for optional message-content logging.

Commands: `logging`, `logging setup`, `logging set`, `logging disable`, `logging enable`, `logging config`, and `logging test`.

## 14. Discord-native ticket system

Do not build an external website/dashboard. Use original Destrin branding; do not add priority levels or priority selectors. Support multiple configurable panels with titles, descriptions, colors, footers, emojis, buttons or dropdowns, ticket categories/questions, support and notification roles, channel naming, transcript destinations, preview, and publication. `ticket panel create` must provide a Discord-native interactive setup wizard (embeds, controls, selectors, and modals) including confirmation and selected-channel publishing.

Support the specified panel/category/staff commands and ticket lifecycle commands: claim/unclaim, add/remove users, rename, close/reopen/delete, and transcript. Tickets require unique IDs, private creator/staff access, optional close reasons, HTML transcripts and delivery, logs, limits/cooldowns, inactivity reminders, optional auto-close, statistics, and optional feedback. Persist panels, configuration, tickets, and transcript references across restarts. Recheck permissions for every component interaction.

## 15. Server management and community

Implement in-Discord configuration for welcome/goodbye messages, autoroles, reaction/button/self roles, verification, invite tracking, member counters, announcements and schedules, sticky messages, temporary text/voice channels, embed building, and server settings.

Community features include suggestions and staff review/voting, polls with configurable durations, giveaways with transparent random winner selection and rerolls (never gambling/betting), starboard, and leaderboards.

## 16. General, owner, persistence, and presentation

Complete the named public utilities and information commands, including reminder/shard/status commands. Avatar and banner support the caller and mentioned users. Translation remains unavailable unless a suitable provider is configured and privacy reviewed.

Implement protected Actual Bot Owner commands: `owner`, `authority`, `globalconfig`, `globalstats`, `servers`, `blacklist add|remove|list`, `maintenance`, `shutdown`, and `restart`. Extra Owner and Bot Admin actions must stay within separately delegated permission boundaries. Audit all global administrative actions.

Persist server prefixes, No-Prefix grants, authority, permission configuration, moderation state, tickets, AutoMod/security/logging settings, server configuration, announcements, reminders, giveaways, and community data. Provide safe additive/versioned migrations, backups, validation, recovery, duplicate-job prevention, indexing, and transaction safety. Never store secrets in public configuration.

Use the Midnight Indigo palette specified above and consistent, restrained Discord-native embeds, interactions, confirmations, pagination, and clear success/failure states.

## 17. Project-wide security, quality, and acceptance

Validate all input, enforce authorization server-side, respect Discord role hierarchy, handle API/database failures, prevent escalation and duplicate execution, apply cooldowns/rate limits, protect private data, handle missing permissions, and keep bulk actions bounded and confirmed. Never report success before Discord confirms it. Never show ordinary users internal stack traces.

Test every command and alias for success, invalid input, unauthorized access, permission/hierarchy/API/database errors, interaction expiration, restart recovery, and relevant concurrency. Add integration and migration tests. Run full tests, dependency audit, secret scanning, CodeQL, startup/build validation, and prepare safe separate-server staging tests. Mark live tests **NOT RUN** when credentials or a staging server are unavailable; never fabricate verification.

Maintain README, this specification, CHANGELOG, CONTRIBUTING, and individual documentation for architecture, branding, permissions, prefixes, help, registry, moderation/notifications, security, AutoMod, logging, server management, tickets, community, database, reliability, testing, and deployment. Keep documents synchronized with actual functionality and explicitly list incomplete features and limitations.

Destrin is not complete because commands merely exist or mocks pass. Completion requires all specified feature families, permissions, integrations, persistence, interactive workflows, tests, security checks, synchronized documentation, and live staging where available. If work cannot be completed within the execution limit, report implemented and verified work, incomplete scope, exact test/security results, and the next tasks without claiming production readiness.

## 18. Implementation status snapshot

The current repository has an AutoMod implementation with persistent hashed spam/duplicate counters, unique event claims, and a transactional background worker that resumes only persisted HTTP 429 rejections. Backoff is jittered and bounded, while Discord `retry_after` is honored. Pre-action message-context restoration has a separate bounded safe retry. Ambiguous interrupted outcomes are recorded as uncertain, not confirmed failures, and are never replayed automatically. This does not provide external-action reconciliation or live staging verification.

An initial, opt-in security monitor and configurable event-logging system are now registered and integrated for selected gateway events. Security detections are alert-only; actor attribution requires one unique audit-log match, and uncertain actors remain unknown. Manual timeout quarantine and reversible lockdown are persisted. These implementations do not yet meet the complete requirements above: automated responses, complete audit-event coverage, robust production recovery, all event handlers, exhaustive command verification, and live staging are outstanding. Live Discord staging is **NOT RUN**.

The complete Discord-native ticket system, most server/community features, and the full owner/global command family remain incomplete. The moderation command matrix remains partially verified; mocks do not establish live Discord behavior. Consult `README.md`, `docs/ROADMAP.md`, `docs/AUTOMOD.md`, `docs/SECURITY.md`, `docs/LOGGING.md`, `docs/TESTING.md`, and `docs/MODERATION_TEST_MATRIX.md` for current implementation detail and verification status. Update this snapshot as work proceeds; do not treat it as a substitute for the requirements above.
