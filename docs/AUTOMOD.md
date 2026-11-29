# AutoMod

AutoMod is implemented as a server-scoped, opt-in message filter. It runs for non-command guild messages after the command dispatcher has had a chance to recognize commands. It ignores bot messages and configured whitelist entries. Each matched message/rule pair is claimed once in SQLite, so duplicate gateway delivery does not repeat the Discord action.

## Setup and controls

All controls require server-management permission and are scoped to the current server:

- `?automod enable` / `?automod disable`
- `?automod status`
- `?automod config <module> enabled true|false`
- `?automod config <module> action warn|delete|timeout`
- `?automod config <module> <threshold> <value>`
- `?automod whitelist add|remove user|role|channel <mention-or-ID>`
- `?automod whitelist list [page]`
- `?automod blacklist add|remove term|domain <value>`
- `?automod blacklist list [page]`
- `?automod test <module> <sample text>`

Modules are disabled by default. Enable the server filter and each selected module explicitly. Supported modules: `bad_words`, `spam`, `duplicate`, `caps`, `emoji`, `mass_mentions`, `invites`, `suspicious_links`, `advertisements`, and `attachments`.

Supported thresholds include spam count/window/timeout duration, duplicate count/window, caps minimum length/ratio, emoji and mention maximum counts, maximum attachment size in MiB, and attachment extension allowlists (comma-separated, such as `png,jpg,pdf`). Values are range-checked. List output is paginated in groups of 25; each list is bounded to 1,000 entries.

Detection rules cover configured blocked terms, repeated messages, burst message counts, excessive uppercase text, Unicode/custom emoji volume, mass mentions, Discord invites, suspicious URL patterns (IP hosts, punycode, URL credentials, and known shorteners), a conservative set of advertisement phrases, and oversized or disallowed-extension attachments. `whitelist` exempts selected users, roles, and channels. `blacklist` accepts terms and domains. `automod test` simulates text rules and takes no action.

## Actions, privacy, and recovery

Each enabled module has a configurable `warn`, `delete`, or `timeout` action. If multiple rules match one message, only the strongest configured action is taken (timeout before delete before warn); every matched rule is recorded. Discord action errors are persisted as failed results and do not create a successful moderation case. Confirmed actions create a moderation case, compatibility action row, and audit event. AutoMod notifications attempt a direct message containing the server, action, rule, duration when applicable, and case number; they never identify a moderator. DM failure is retained in the event/audit result and does not reverse the action.

AutoMod configuration, lists, event claims/results, cases, and audit records persist in SQLite. A unique guild/message/module key prevents a repeated action after restart. A process interrupted after recording an event claim but before completing the Discord request will not automatically retry that claim; this favors duplicate-action prevention over at-least-once enforcement and should be considered during incident review.

AutoMod currently uses in-memory short-window history for spam and duplicate detection, so those counters restart empty after a bot restart. It does not provide warning thresholds/escalation, custom configurable keyword patterns beyond the term blacklist, or a dedicated AutoMod staff-log channel. The heuristics can produce false positives; begin with conservative thresholds, use `test`, and exempt trusted channels/users where needed.

## Validation status

Automated tests cover all detector modules, configuration persistence and authorization, whitelist exemptions, simulated rules, duplicate event suppression, successful-case/audit creation, failed Discord actions, and failed DMs. Tests use mocks; live Discord staging is not claimed here. Use a separate staging server before enabling the system in production.
