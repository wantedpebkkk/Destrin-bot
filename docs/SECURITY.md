# Security monitoring

The current security implementation is a partial, opt-in, alert-only system. It does not automatically punish actors. The actual Discord server owner is protected from manual quarantine; server-management permission is required for configuration and security actions.

## Configuration and commands

- `?security` or `?security status` displays the global state and module thresholds.
- `?security enable` and `?security disable` toggle monitoring for the current server.
- `?security config <module> enabled true|false` toggles one module.
- `?security config <module> threshold <1-100>` and `window <1-3600>` configure supported values.
- `?security whitelist add|remove @user` and `?security whitelist list` manage exemptions. `?whitelist` is also available.
- `?securitylogs [page]` displays persisted event observations.
- `?securitytest <module>` records a test-only event and attempts a test alert; it does not enforce a rule.
- `?quarantine @user` applies a 28-day Discord timeout and stores the prior timeout; `?unquarantine @user` attempts to restore it.
- `?lockdown --confirm` snapshots up to 200 eligible text-channel everyone overwrites and denies sending messages/reactions. `?unlockdown` restores the saved values.

## Current detection coverage

Selected gateway events cover bans, kick-like member removals, channel create/delete, role create/delete, role and channel-overwrite permission changes, webhook-update notifications, bot joins, and member joins. Message detectors observe repeated messages, excessive mentions, invite links, and a limited set of suspicious URL patterns. Recent account creation is recorded as a risk signal only; it is not proof of an alternate account.

For destructive audit events, Destrin waits briefly and fetches audit logs. It assigns an actor only if exactly one entry has the expected target, an executor, and a timestamp within the matching window. Missing permissions, API failures, delays, or ambiguous entries produce unknown attribution. Ordinary member departures are stored as unattributed observations, not asserted to be kicks. Bot inviters and webhook actors are not inferred.

Security observations are unique by server/event key and persisted. Threshold alerts are recorded and sent to the configured security log destination when available. Channel overwrite events are intentionally not attributed to an actor because the gateway target and audit-log target cannot be reliably correlated by the current implementation. Logging failure does not reverse or block a successful manual security action. No automatic quarantine/ban/kick/rollback policy is implemented for detections. Module coverage, event attribution, thresholds for every module, false-positive handling, and recovery are not yet production-complete.

## Discord permissions and staging

The bot needs the relevant gateway intents, `View Audit Log` for audit correlation, and channel/member moderation permissions for the manual actions used. Set up isolated staging channels and test accounts before testing. Do not execute lockdown, quarantine, permission-abuse, or mass-join tests on a production server. Live Discord staging is **NOT RUN** in this environment.

See [testing](TESTING.md) for test coverage and the safe staging checklist.
