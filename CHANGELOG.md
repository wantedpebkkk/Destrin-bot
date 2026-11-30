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
- Expanded the master requirements to include the feature families and acceptance criteria supplied in the current project request.
