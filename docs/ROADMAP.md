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
- [ ] Select and implement a privacy-reviewed translation provider; do not send text to a third party by default.

## Remaining work

1. Extend permission management for additional feature-specific permissions as those features are implemented. Keep Extra Owner, Bot Admin, Server Administrator, Moderator, Trusted User, and Regular Member rights distinct and protected.
2. Implement all requested moderation commands and alias families, with hierarchy checks, persistent case records, and audit events.
3. Implement AutoMod, anti-raid/security configuration, and incident logging with safe defaults and independent per-server settings.
4. Implement Discord-native tickets using channel/category configuration, buttons, user/role selectors, modals, access controls, and closure transcripts.
5. Add configurable logging and the requested community/utility features.
6. Add complete tests for permission delegation and expiry, Discord interactions, role hierarchy, concurrent events, and end-to-end flows in a test guild.
7. Define deployment, retention, recovery, and privacy procedures; verify each feature against the complete master prompt before marking it complete.

No moderation, security, or ticket feature should be advertised before its implementation and tests are complete. All configuration workflows should remain inside Discord; no dashboard is planned.
