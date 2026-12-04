# Testing and staging

## Automated checks

Run the existing test suite with:

```sh
npm test
```

Tests use Node's built-in test runner and mocked Discord objects. The security/logging tests cover settings and authorization, module thresholds, audit-log match ambiguity, whitelist behavior, duplicate security events, spam and risk signals, content privacy, concurrent log deduplication, delivery errors, quarantine restoration/database rollback, lockdown confirmation/recovery, and command registration. These tests do not establish live Discord behavior or prove complete coverage of every security module or logging event.

There is no configured lint or build script. `npm audit` is the package manager dependency audit. Secret scanning and CodeQL must be run separately as part of release verification.

## Safe staging checklist

Use an isolated Discord server with a test bot, dedicated log channels, disposable test accounts, and no production users or data:

1. Enable the required Developer Portal intents and grant only necessary channel permissions plus `View Audit Log` if actor correlation is being tested.
2. Configure separate destinations using `?logging setup <category> #channel`; verify each with `?logging test <category>`.
3. Keep `?logging config messages content off` unless explicit test consent exists. If testing opt-in content, use non-sensitive content and disable it immediately afterward.
4. Run `?security enable`, configure a test module threshold, and use `?securitytest <module>` to verify the test-only alert path.
5. Test audit attribution using controlled channel/role actions by a known test moderator; include cases where audit access is missing or results are ambiguous and verify the actor stays unknown.
6. Exercise quarantine and release only on a disposable account. Test lockdown only in a dedicated server after recording the current channel permissions, then run `?lockdown --confirm` and `?unlockdown`; verify restoration manually.
7. Review persisted `?securitylogs`, the security log destination, audit records, and log-delivery failure behavior.
8. Revoke test permissions, remove test settings/data, and record exact results.

Live Discord staging is **NOT RUN** in this environment. Full security-module coverage, full command-by-command testing, dependency audit, secret scan, and CodeQL status must be stated separately; do not infer them from mocked tests.
