# Phase 3 Moderation Verification Matrix

This matrix is tied to the canonical registry. Automated tests use mocked Discord APIs; they do not prove live Discord behavior. **Live staging checks are NOT RUN** because this environment has no `DISCORD_TOKEN` or staging guild ID.

## Per-command and alias checklist

The automated command-matrix test invokes every canonical moderation command and alias and confirms the handler responds to missing/invalid arguments. A separate automated matrix checks that every command with a required permission rejects a user without that grant. These are dispatch/permission smoke checks, not proof that each command's successful Discord operation has been individually tested.

| Canonical command | Aliases | Dispatch/validation | Unauthorized | Successful Discord behavior individually tested |
| --- | --- | --- | --- | --- |
| `kick` | — | [x] | [x] | [x] success, API failure, actor/bot hierarchy, case/audit, DM failure |
| `ban` | — | [x] | [x] | [x] success in a mass-ban flow; direct-ban case path not isolated |
| `unban` | — | [x] | [x] | [ ] |
| `hackban` | — | [x] | [x] | [ ] |
| `unhackban` | — | [x] | [x] | [ ] |
| `softban` | — | [x] | [x] | [ ] ban/unban partial-failure path |
| `tempban` | — | [x] | [x] | [x] persisted schedule, expiry, retry and restart behavior |
| `timeout` | — | [x] | [x] | [x] temporary timeout schedule and expiry |
| `tempmute` | — | [x] | [x] | [ ] |
| `mute` | — | [x] | [x] | [ ] |
| `untimeout` | — | [x] | [x] | [ ] |
| `unmute` | — | [x] | [x] | [ ] |
| `warn` | `w` | [x] | [x] | [ ] |
| `warnings` | — | [x] | [x] | [ ] |
| `clearwarnings` | — | [x] | [x] | [ ] hierarchy/clear/audit |
| `massban` | — | [x] | [x] | [x] confirmation and one successful target; over-limit tested |
| `masskick` | — | [x] | [x] | [ ] confirmed success |
| `purge` | `p` | [x] | [x] | [x] purge success and alias |
| `purgebots` | `pb` | [x] | [x] | [ ] bot-only filter |
| `slowmode` | — | [x] | [x] | [ ] |
| `lock` | — | [x] | [x] | [ ] |
| `unlock` | — | [x] | [x] | [ ] |
| `hide` | — | [x] | [x] | [ ] |
| `unhide` | — | [x] | [x] | [ ] |
| `lockall` | — | [x] | [x] | [ ] confirmation, 25-channel limit and partial failures |
| `unlockall` | — | [x] | [x] | [ ] confirmation, 25-channel limit and partial failures |
| `nick` | — | [x] | [x] | [ ] |
| `resetnick` | — | [x] | [x] | [ ] |
| `role` | — | [x] | [x] | [ ] add/remove/info and role hierarchy |
| `massrole` | — | [x] | [x] | [ ] add/remove/bots/humans, bounds, partial failures |
| `vcmute` | `vcm`, `voicemute` | [x] | [x] | [ ] |
| `vcunmute` | `vcum`, `vunmute`, `voiceunmute` | [x] | [x] | [ ] |
| `deafen` | — | [x] | [x] | [ ] |
| `undeafen` | — | [x] | [x] | [ ] |
| `voicekick` | `vck`, `disconnect` | [x] | [x] | [ ] |
| `move` | — | [x] | [x] | [ ] |
| `cases` | `activecases`, `modlogs` | [x] | [x] | [ ] history/list filtering |
| `case` | — | [x] | [x] | [x] case edit/audit and revoke permission |
| `history` | `modhistory` | [x] | [x] | [ ] |
| `modstats` | — | [x] | [x] | [ ] |
| `topmods` | — | [x] | [x] | [ ] |
| `reason` | — | [x] | [x] | [ ] reason-command behavior |
| `report` | — | [x] | N/A for submission; [x] for review | [x] submission; review/resolve/reject not fully tested |
| `reports` | — | [x] | [x] | [ ] open-report listing |
| `note` | `modnote` | [x] | [x] | [ ] note write/audit |
| `notes` | `modnotes` | [x] | [x] | [ ] note listing |

## Cross-cutting automated checks currently present

- [x] Every canonical moderation command and registered alias reaches the handler and emits a response for missing arguments.
- [x] Every permission-protected canonical command and alias denies a user with no grant.
- [x] `p` and `purge`, `pb` and `purgebots`, and voice aliases resolve to the exact canonical definition.
- [x] A kick success creates a case/action/audit record; failed DMs do not undo it; DM status is reported and payload omits moderator ID.
- [x] A Discord kick failure does not create a success case.
- [x] Actor/bot hierarchy rejection and authorization denial are tested for kick.
- [x] Invalid temp duration and mass-ban target count bounds are tested.
- [x] Temp timeout and temp ban schedules persist; due work expires; transient ban-fetch failures retry; completed jobs are not replayed after worker restart.
- [x] Case edit writes an audit record. Ban case revocation checks the underlying ban permission.
- [x] Database migration of retry metadata and restoration of legacy failed schedules are tested.
- [ ] Individually exercise every valid command/subcommand against a complete mocked Discord API surface, including every individual API error path.
- [ ] Full actor and bot hierarchy matrix for ban, kick, warning, nickname, role, mass-role, and voice actions.
- [ ] Full DM success/failure assertions for every punishment type.
- [ ] Full case/audit assertions for every successful action and partial bulk-operation result.
- [ ] Concurrent worker race test and all bounded retry/exhaustion states.
- [ ] Full mass-kick/mass-role/lockall/unlockall confirmation, target-limit, permission-change, and partial-failure tests.
- [ ] Live Discord staging verification.

## Safe Discord staging procedure

**Status: NOT RUN — no Discord token or staging guild ID was available in the execution environment.**

1. Create a separate non-production Discord test server and use dedicated test accounts only. Do not invite the staging bot to production for destructive verification.
2. Configure a staging-only bot application/token and database. Do not put credentials in the repository or print them in logs. Enable only the privileged intents required by this bot.
3. Create a bot role above test target roles but below the staging server owner. Give the bot only the action permissions under test (including moderation, message management/history, channel/role management, and voice management as required).
4. Grant individual moderation permissions to a staging test moderator using `modperm`; verify a user without grants is denied. Create equal/higher-role targets and verify actor and bot hierarchy rejection before API calls.
5. For each command/alias in the inventory above, verify a safe test action with a disposable test member/message/channel, then inspect the Discord response, DM (without moderator identity), unique case, audit record, and relevant action state.
6. Verify DM-success and DM-disabled test accounts; the punishment must remain successful when DMs fail and the moderator must see delivery status.
7. Use temporary bans/timeouts only on disposable test accounts. Restart the staging bot with a due schedule and verify expiry once; repeat with Discord API access temporarily unavailable and verify persisted retries. Never simulate these failures against production.
8. For mass commands, use only a few disposable test targets, confirm refusal without the exact confirmation flag, and verify limits without applying large destructive batches.
9. Record date, bot build/commit, permission setup, command/alias, expected result, observed result, and pass/fail for each row in the table before marking any unchecked case complete.
