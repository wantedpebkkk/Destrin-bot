# Implementation roadmap

## Current foundation

- [x] Single canonical command registry, aliases, metadata, permission checks, and shared cooldowns.
- [x] Per-server `?`-default prefix with persistent set/reset/add/remove and audit logging.
- [x] Per-server no-prefix grants with list/check/remove/reset; no-prefix does not bypass permission checks.
- [x] Persistent role/user permission grant primitives with deny overrides, scope, expiration, and auditing.
- [x] Owner-protected Extra Owner and Bot Admin assignments with separately delegated management permissions.
- [x] Server Administrator, Moderator, and Trusted User/role assignments, with hierarchy validation.
- [x] Discord command workflows for `extraowner`, `admin`, `trust`, and `modperm`.
- [x] Private personalized help with dynamic categories, buttons, pagination, and interaction-time authorization rechecks.
- [x] General/information commands and safe arithmetic calculator.
- [x] Core moderation command families for member punishments, warnings/timeouts, purge, channel controls, nicknames/roles, voice, cases, reports, and notes.
- [x] Persistent cases/audits, anonymous punishment DMs, bounded confirmed mass actions, and temporary ban/timeout expiration processing.
- [x] Opt-in per-server AutoMod detection, configurable actions/thresholds, exemptions and blacklist entries, persistent hashed spam/duplicate counters, unique event claims, restart-safe retry worker for explicit rate-limit rejections, moderation cases, and audit history.
- [ ] Select and implement a privacy-reviewed translation provider; do not send text to a third party by default.

## Remaining work

1. Extend permission management for additional feature-specific permissions as those features are implemented. Keep Extra Owner, Bot Admin, Server Administrator, Moderator, Trusted User, and Regular Member rights distinct and protected.
2. Complete exhaustive moderation command-by-command testing and live Discord validation, and resolve any remaining edge cases in role hierarchy, error handling, and interrupted expiration processing.
3. Validate AutoMod against staging and add safe manual review/reconciliation procedures for uncertain interrupted Discord requests; then implement Anti-Nuke/security configuration and incident response.
4. Implement Discord-native tickets using channel/category configuration, buttons, user/role selectors, modals, access controls, and closure transcripts.
5. Add configurable logging and the requested community/utility features.
6. Add end-to-end tests for every moderation command, concurrent expiration workers, partial mass actions, and restart/recovery flows in a test guild.
7. Define deployment, retention, recovery, and privacy procedures; verify each feature against the complete master prompt before marking it complete.

Phase 3 has substantial registered moderation functionality, but is not complete until the full required test matrix and live Discord verification pass. AutoMod now has an initial tested implementation but lacks live staging and several advanced configuration/recovery features. Anti-Nuke/security, ticketing, configurable log destinations, and community features remain unimplemented. All configuration workflows should remain inside Discord; no dashboard is planned.
