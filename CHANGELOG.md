# Changelog

## Unreleased

- Added opt-in, server-specific AutoMod policies with message detectors, configurable actions, whitelist/blacklist controls, audit records, and persistent duplicate-event claims.
- Persisted confirmed AutoMod actions as moderation cases, including temporary timeout schedules and anonymous target notifications.
- Added AutoMod automated tests and setup/limitations documentation.
- Persisted spam and duplicate message history per server/user/module using content hashes, with transactional deduplication and one-minute retention cleanup.
- Added bounded retries for explicit Discord HTTP 429 rejections, persisted retry/error metadata, and startup recovery that records uncertain claims without replaying punishments.
- Added AutoMod restart, concurrency, retry-exhaustion, interrupted-claim, scope-isolation, and database-failure tests.
- Added a persistent AutoMod retry worker that atomically claims due jobs, honors Discord rate-limit delays, adds jittered bounded backoff, and distinguishes confirmed rejection from uncertain outcomes.
- Added startup recovery and per-server recent retry/failure/uncertain-state observability in `automod status`.
- Added persistent per-server security configuration, whitelist, event history, quarantine, and lockdown state.
- Added initial conservative security monitoring for selected moderation, channel, role, webhook, join, and message events; uncertain audit-log actors remain unknown and automated detections are alert-only.
- Added manual timeout quarantine/release and confirmed reversible channel lockdown with saved-state recovery.
- Added independent message/member/moderation/role/channel/voice/server/security/bot log destinations, privacy-default message logging, duplicate event claims, and best-effort delivery.
- Added focused security/logging tests and deployment limitations documentation. Live staging remains NOT RUN; the full security and logging specifications remain incomplete.
- Expanded the master requirements to include the feature families and acceptance criteria supplied in the current project request.
