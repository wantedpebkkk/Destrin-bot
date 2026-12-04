import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCommandRegistry, createMessageHandler } from "../src/commands.js";
import { openDatabase } from "../src/database.js";
import { startModerationExpiryWorker } from "../src/moderation-commands.js";

const actorId = "100000000000000001";
const targetId = "100000000000000002";
const guildId = "100000000000000010";
const ownerId = "100000000000000011";

function role(position) {
  return {
    position,
    comparePositionTo(other) {
      return this.position - other.position;
    },
  };
}

function setup({ targetPosition = 3, dmFails = true, kickFails = false, banFetchFailures = 0 } = {}) {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run(guildId);
  for (const permission of ["moderation:kick", "moderation:ban", "moderation:timeout", "moderation:purge", "moderation:cases"]) {
    database
      .prepare("INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by) VALUES (?, 'user', ?, ?, ?)")
      .run(guildId, actorId, permission, ownerId);
  }

  const actions = [];
  const deletedMessages = [];
  const dmPayloads = [];
  const activeBans = new Map();
  let banFetchFailuresRemaining = banFetchFailures;
  const target = {
    id: targetId,
    user: { bot: false },
    roles: { highest: role(targetPosition) },
    async kick(reason) {
      actions.push(["kick", reason]);
      if (kickFails) throw new Error("Discord rejected kick");
    },
    async timeout(duration, reason) {
      actions.push(["timeout", duration, reason]);
      this.communicationDisabledUntilTimestamp = duration === null ? null : Date.now() + duration;
    },
  };
  const actor = { id: actorId, roles: { highest: role(10) } };
  const botMember = { roles: { highest: role(20) } };
  const guild = {
    id: guildId,
    name: "Test server",
    ownerId,
    members: {
      async fetch(id) {
        if (id === actorId) return actor;
        if (id === targetId) return target;
        throw new Error("Unknown member");
      },
      async fetchMe() {
        return botMember;
      },
      async unban(id) {
        actions.push(["unban", id]);
        activeBans.delete(id);
      },
    },
  };
  const client = {
    user: { id: "100000000000000020" },
    users: {
      async fetch(id) {
        return {
          async send() {
            if (dmFails) throw new Error("DM closed");
          },
        };
      },
    },
    guilds: { cache: new Map([[guildId, guild]]) },
  };
  client.users.fetch = async (id) => ({
    id,
    async send(payload) {
      dmPayloads.push(payload);
      if (dmFails) throw new Error("DM closed");
    },
  });
  guild.members.ban = async (id, options) => {
    actions.push(["ban", id, options]);
    activeBans.set(id, { user: { id }, reason: options.reason });
  };
  guild.bans = {
    async fetch(id) {
      if (banFetchFailuresRemaining > 0) {
        banFetchFailuresRemaining -= 1;
        throw new Error("temporary Discord outage");
      }
      return activeBans.get(id) ?? null;
    },
  };
  const channel = {
    id: "100000000000000030",
    messages: {
      async fetch() {
        return new Map([
          ["m1", { id: "m1", author: { bot: false }, content: "a" }],
          ["m2", { id: "m2", author: { bot: false }, content: "b" }],
        ]);
      },
    },
    async bulkDelete(messages) {
      deletedMessages.push(...messages);
      return { size: messages.length };
    },
  };
  const registry = createCommandRegistry(client);
  let now = Date.now();
  const handle = createMessageHandler({ registry, database, client, ownerId, clock: () => now });
  return {
    actions,
    registry,
    deletedMessages,
    dmPayloads,
    client,
    database,
    handle,
    advanceCooldown() {
      now += 10_000;
    },
    message(content, userId = actorId) {
      const replies = [];
      return {
        author: { id: userId, bot: false },
        content,
        guild,
        channel,
        member: { roles: { cache: new Map() } },
        mentions: {
          users: {
            first: () => ({ id: targetId, toString: () => `<@${targetId}>` }),
          },
        },
        replies,
        async reply(value) {
          replies.push(value);
        },
      };
    },
  };
}

test("authorized kick confirms Discord success, persists a case, and reports failed DMs", async () => {
  const { database, handle, actions, message, dmPayloads } = setup();
  const request = message(`?kick <@${targetId}> repeated spam`);
  await handle(request);

  assert.equal(actions[0][0], "kick");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases WHERE action = 'kick'").get().count, 1);
  assert.match(request.replies[0].embeds[0].data.description, /DM: could not be delivered/);
  assert.match(request.replies[0].embeds[0].data.description, /Case: #1/);
  assert.doesNotMatch(JSON.stringify(dmPayloads), new RegExp(actorId));
  database.close();
});

test("ban, aliases, purge, and mass-action confirmation use canonical handlers safely", async () => {
  const { database, handle, actions, deletedMessages, dmPayloads, message, advanceCooldown } = setup({ dmFails: false });
  const ban = message(`?ban <@${targetId}> rule violation`);
  await handle(ban);
  assert.equal(actions[0][0], "ban");
  assert.equal(database.prepare("SELECT action FROM moderation_cases ORDER BY case_id DESC LIMIT 1").get().action, "ban");

  const purge = message("?p 2");
  await handle(purge);
  assert.equal(deletedMessages.length, 2);
  assert.equal(database.prepare("SELECT action FROM moderation_cases WHERE action = 'purge_all'").get().action, "purge_all");

  const refusedMassban = message(`?massban <@${targetId}> --reason coordinated abuse`);
  await handle(refusedMassban);
  assert.equal(actions.filter(([name]) => name === "ban").length, 1);
  assert.match(refusedMassban.replies[0].embeds[0].data.description, /--confirm/);
  advanceCooldown();

  const confirmedMassban = message(`?massban <@${targetId}> --confirm --reason coordinated abuse`);
  await handle(confirmedMassban);
  assert.equal(actions.filter(([name]) => name === "ban").length, 2);
  assert.match(confirmedMassban.replies[0].embeds[0].data.description, /1 of 1/);
  assert.match(confirmedMassban.replies[0].embeds[0].data.description, /1 delivered, 0 failed/);
  assert.doesNotMatch(JSON.stringify(dmPayloads), new RegExp(actorId));
  database.close();
});

test("member reports can be submitted publicly while report review remains permission-gated", async () => {
  const { database, handle, message } = setup();
  const submitted = message(`?report <@${targetId}> repeated harassment`, targetId);
  await handle(submitted);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_reports").get().count, 1);

  const view = message("?report view 1", targetId);
  await handle(view);
  assert.match(view.replies[0], /not authorized/i);
  database.close();
});

test("case revocation cannot bypass the permission required for the punishment", async () => {
  const { database, handle, actions, message, advanceCooldown } = setup();
  database.prepare("DELETE FROM permission_grants WHERE target_id = ? AND permission = 'moderation:ban'").run(actorId);
  database.prepare("INSERT INTO moderation_cases (guild_id, target_id, moderator_id, action, reason) VALUES (?, ?, ?, 'ban', 'test ban')")
    .run(guildId, targetId, ownerId);

  const revoke = message("?case revoke 1");
  await handle(revoke);

  assert.equal(actions.filter(([name]) => name === "unban").length, 0);
  assert.match(revoke.replies[0].embeds[0].data.description, /moderation:ban/);
  assert.equal(database.prepare("SELECT status FROM moderation_cases WHERE case_id = 1").get().status, "active");

  database.prepare("INSERT INTO moderation_cases (guild_id, target_id, moderator_id, action, reason) VALUES (?, ?, ?, 'warn', 'test warning')")
    .run(guildId, targetId, ownerId);
  advanceCooldown();
  const revokeWarning = message("?case revoke 2");
  await handle(revokeWarning);
  assert.match(revokeWarning.replies[0].embeds[0].data.description, /moderation:warn/);
  assert.equal(database.prepare("SELECT status FROM moderation_cases WHERE case_id = 2").get().status, "active");
  database.close();
});

test("unauthorized and higher-role targets never reach Discord punishment APIs", async () => {
  const unauthorized = setup();
  const denied = unauthorized.message(`?kick <@${targetId}> reason`, "100000000000000099");
  await unauthorized.handle(denied);
  assert.equal(unauthorized.actions.length, 0);
  assert.match(denied.replies[0], /not authorized/i);
  unauthorized.database.close();

  const elevated = setup({ targetPosition: 10 });
  const blocked = elevated.message(`?kick <@${targetId}> reason`);
  await elevated.handle(blocked);
  assert.equal(elevated.actions.length, 0);
  assert.match(blocked.replies[0].embeds[0].data.description, /at or above yours/i);
  assert.equal(elevated.database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
  elevated.database.close();
});

test("failed Discord punishment does not create a successful case", async () => {
  const { database, handle, actions, message } = setup({ kickFails: true });
  const request = message(`?kick <@${targetId}> reason`);
  await handle(request);

  assert.equal(actions.length, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
  assert.match(request.replies[0].embeds[0].data.title, /failed/i);
  database.close();
});

test("temporary timeout persists an expiry and the worker restores and applies it", async () => {
  const { database, handle, actions, message, client } = setup({ dmFails: false });
  const request = message(`?timeout <@${targetId}> 30m repeated spam`);
  await handle(request);

  const scheduled = database.prepare("SELECT case_id, action, status FROM temporary_moderation").get();
  assert.equal(scheduled.action, "timeout");
  assert.equal(scheduled.status, "pending");
  assert.equal(database.prepare("SELECT duration_ms FROM moderation_cases").get().duration_ms, 30 * 60_000);

  database.prepare("UPDATE temporary_moderation SET expires_at = '2000-01-01 00:00:00'").run();
  database.prepare("UPDATE temporary_moderation SET status = 'processing'").run();
  database.prepare("UPDATE moderation_cases SET expires_at = '2000-01-01 00:00:00'").run();
  const stop = startModerationExpiryWorker(client, database, { intervalMs: 60_000 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();

  assert.equal(actions.filter(([name]) => name === "timeout").length, 1);
  assert.equal(database.prepare("SELECT status FROM temporary_moderation").get().status, "completed");
  assert.equal(database.prepare("SELECT status FROM moderation_cases").get().status, "expired");
  database.close();
});

test("temporary bans retain immutable expiry metadata across case edits and retry after restart", async () => {
  const { database, handle, actions, message, client, advanceCooldown } = setup({ dmFails: false, banFetchFailures: 1 });
  const request = message(`?tempban <@${targetId}> 1d repeated abuse`);
  await handle(request);

  assert.equal(database.prepare("SELECT action FROM temporary_moderation").get().action, "ban");
  assert.equal(database.prepare("SELECT action FROM moderation_cases").get().action, "tempban");
  assert.equal(database.prepare("SELECT punishment_reason FROM temporary_moderation").get().punishment_reason, "repeated abuse");
  const editReason = message("?reason 1 corrected display reason");
  await handle(editReason);
  assert.equal(database.prepare("SELECT reason FROM moderation_cases").get().reason, "corrected display reason");
  assert.equal(database.prepare("SELECT punishment_reason FROM temporary_moderation").get().punishment_reason, "repeated abuse");
  advanceCooldown();
  database.prepare("UPDATE temporary_moderation SET expires_at = '2000-01-01 00:00:00'").run();

  let stop = startModerationExpiryWorker(client, database, { intervalMs: 60_000 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();
  assert.equal(actions.filter(([name]) => name === "unban").length, 0);
  assert.equal(database.prepare("SELECT status FROM temporary_moderation").get().status, "pending");
  assert.equal(database.prepare("SELECT attempt_count FROM temporary_moderation").get().attempt_count, 1);
  database.prepare("UPDATE temporary_moderation SET retry_after = '2000-01-01 00:00:00'").run();

  stop = startModerationExpiryWorker(client, database, { intervalMs: 60_000 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();
  assert.equal(actions.filter(([name]) => name === "unban").length, 1);
  assert.equal(database.prepare("SELECT status FROM temporary_moderation").get().status, "completed");
  database.close();
});

test("all required moderation entry points and short aliases resolve to registered canonical commands", () => {
  const { registry, database } = setup();
  const required = [
    "ban", "unban", "kick", "softban", "tempban", "hackban", "unhackban", "massban", "masskick",
    "warn", "warnings", "clearwarnings", "timeout", "untimeout", "mute", "unmute", "tempmute",
    "purge", "purgebots", "slowmode", "lock", "unlock", "hide", "unhide", "lockall", "unlockall",
    "nick", "resetnick", "role", "massrole", "vcm", "vcmute", "voicemute", "vcum", "vunmute",
    "voiceunmute", "vck", "voicekick", "deafen", "undeafen", "move", "disconnect", "modlogs",
    "case", "cases", "reason", "history", "modhistory", "activecases", "modstats", "topmods",
    "report", "reports", "note", "notes", "modnote", "modnotes",
  ];
  for (const name of required) {
    assert.ok(registry.get(name), `${name} should resolve`);
  }
  assert.equal(registry.get("p"), registry.get("purge"));
  assert.equal(registry.get("pb"), registry.get("purgebots"));
  assert.equal(registry.get("voicemute"), registry.get("vcmute"));
  assert.equal(registry.get("voiceunmute"), registry.get("vcunmute"));
  database.close();
});

test("the documented verification matrix includes every registered moderation name and alias", () => {
  const { registry, database } = setup();
  const matrix = readFileSync(
    fileURLToPath(new URL("../docs/MODERATION_TEST_MATRIX.md", import.meta.url)),
    "utf8",
  );
  const rows = new Map(
    [...matrix.matchAll(/^\| `([^`]+)` \| ([^|]+) \|/gm)].map(([, canonical, aliases]) => [
      canonical,
      aliases,
    ]),
  );
  for (const command of registry.canonicalCommands().filter(({ category }) => category === "Moderation")) {
    assert.ok(rows.has(command.name), `${command.name} should have a checklist row`);
    const documentedAliases = rows.get(command.name);
    for (const alias of command.aliases) {
      assert.ok(documentedAliases.includes(`\`${alias}\``), `${alias} should be listed for ${command.name}`);
    }
  }
});

test("every registered moderation command and alias reaches its handler and validates missing arguments", async () => {
  const { database, handle, message, registry, advanceCooldown } = setup();
  const commands = registry.canonicalCommands().filter(({ category }) => category === "Moderation");

  for (const command of commands) {
    for (const name of [command.name, ...command.aliases]) {
      const request = message(`?${name}`);
      await handle(request);
      assert.ok(request.replies.length > 0, `${name} should execute or report validation feedback`);
      advanceCooldown();
    }
  }
  database.close();
});

test("every protected moderation command and alias rejects an ungranted member", async () => {
  const { database, handle, message, registry } = setup();
  const commands = registry.canonicalCommands().filter(({ category }) => category === "Moderation");

  for (const command of commands) {
    for (const name of [command.name, ...command.aliases]) {
      if (!command.requiredPermissions?.length) continue;
      const request = message(`?${name}`, targetId);
      await handle(request);
      assert.match(String(request.replies[0]), /not authorized/i, `${name} should enforce its permission`);
    }
  }
  database.close();
});

test("invalid temp durations and over-limit mass actions stop before Discord calls", async () => {
  const { database, handle, actions, message, advanceCooldown } = setup();
  const duration = message(`?tempban <@${targetId}> forever reason`);
  await handle(duration);
  assert.match(duration.replies[0].embeds[0].data.description, /duration/i);
  assert.equal(actions.length, 0);

  advanceCooldown();
  const targets = Array.from({ length: 6 }, (_, index) => `<@${`10000000000000010${index}`}>`).join(" ");
  const mass = message(`?massban ${targets} --confirm --reason test`);
  await handle(mass);
  assert.match(mass.replies[0].embeds[0].data.description, /one and five/i);
  assert.equal(actions.length, 0);
  database.close();
});

test("case editing and reason updates are scoped, audited, and permission-gated", async () => {
  const { database, handle, message, advanceCooldown } = setup();
  database.prepare("INSERT INTO moderation_cases (guild_id, target_id, moderator_id, action, reason) VALUES (?, ?, ?, 'warn', 'old')")
    .run(guildId, targetId, ownerId);
  const edit = message("?case edit 1 replacement reason");
  await handle(edit);
  assert.equal(database.prepare("SELECT reason FROM moderation_cases WHERE case_id = 1").get().reason, "replacement reason");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'moderation_case_edited'").get().count, 1);
  advanceCooldown();
  const reason = message("?reason 1 corrected reason");
  await handle(reason);
  assert.equal(database.prepare("SELECT reason FROM moderation_cases WHERE case_id = 1").get().reason, "corrected reason");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'moderation_case_reason_updated'").get().count, 1);
  advanceCooldown();
  const unauthorized = message("?case edit 1 unauthorized replacement", targetId);
  await handle(unauthorized);
  assert.match(unauthorized.replies[0], /not authorized/i);
  assert.equal(database.prepare("SELECT reason FROM moderation_cases WHERE case_id = 1").get().reason, "corrected reason");
  database.close();
});
