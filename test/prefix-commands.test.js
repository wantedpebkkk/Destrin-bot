import test from "node:test";
import assert from "node:assert/strict";
import { createCommandRegistry, createMessageHandler } from "../src/commands.js";
import { openDatabase } from "../src/database.js";

function message(content, { guildId = "guild-1", userId = "admin-1", canManage = true } = {}) {
  const replies = [];
  return {
    author: { id: userId, bot: false, send: async () => {} },
    content,
    guild: { id: guildId, ownerId: "guild-owner" },
    member: {
      permissions: { has: (permission) => canManage && permission === "ManageGuild" },
      roles: { cache: new Map() },
    },
    mentions: {
      users: { first: () => null },
      roles: { first: () => null },
      channels: { first: () => null },
    },
    replies,
    async reply(content) {
      replies.push(content);
    },
  };
}

test("prefix changes are immediate and extra prefixes are opt-in", async () => {
  const database = openDatabase(":memory:");
  const client = {
    ws: { ping: 8 },
    user: { displayAvatarURL: () => "https://example.com/avatar.png" },
    guilds: { cache: { size: 1 } },
    generateInvite: () => "https://discord.com/oauth2/authorize",
  };
  const registry = createCommandRegistry(client);
  let now = 100;
  const handle = createMessageHandler({ registry, database, client, clock: () => now });

  const changed = message("?prefix set !");
  await handle(changed);
  assert.match(changed.replies[0].embeds[0].data.description, /New Prefix: `!`/);

  const oldPrefixPing = message("?ping");
  await handle(oldPrefixPing);
  assert.deepEqual(oldPrefixPing.replies, []);

  now += 1_100;
  const newPrefixPing = message("!ping");
  await handle(newPrefixPing);
  assert.equal(newPrefixPing.replies[0].embeds[0].data.title, "Pong!");

  now += 1_100;
  const addExtra = message("!prefix add ?");
  await handle(addExtra);
  now += 3_000;
  const extraPrefixPing = message("?ping");
  await handle(extraPrefixPing);
  assert.equal(extraPrefixPing.replies[0].embeds[0].data.title, "Pong!");

  const setting = database.prepare("SELECT * FROM guild_settings WHERE guild_id = ?").get("guild-1");
  assert.equal(setting.command_prefix, "!");
  assert.equal(setting.additional_prefixes_enabled, 1);
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM audit_log").get().count,
    2,
  );
  database.close();
});

test("no-prefix grants are per-user and retain permission checks", async () => {
  const database = openDatabase(":memory:");
  const client = {
    ws: { ping: 8 },
    user: { displayAvatarURL: () => "https://example.com/avatar.png" },
    guilds: { cache: { size: 1 } },
    generateInvite: () => "https://discord.com/oauth2/authorize",
  };
  const registry = createCommandRegistry(client);
  const handle = createMessageHandler({ registry, database, client });

  await handle(message("?noprefix <@100000000000000002>"));
  const noPrefixUserPing = message("ping", {
    userId: "100000000000000002",
    canManage: false,
  });
  await handle(noPrefixUserPing);
  assert.equal(noPrefixUserPing.replies.length, 1);

  const unauthorizedPrefixChange = message("prefix set .", {
    userId: "100000000000000002",
    canManage: false,
  });
  await handle(unauthorizedPrefixChange);
  assert.match(unauthorizedPrefixChange.replies[0], /not authorized/i);
  assert.equal(
    database.prepare("SELECT command_prefix FROM guild_settings WHERE guild_id = ?").get("guild-1")
      .command_prefix,
    "?",
  );

  const otherServerUser = message("ping", {
    guildId: "guild-2",
    userId: "100000000000000002",
    canManage: false,
  });
  await handle(otherServerUser);
  assert.deepEqual(otherServerUser.replies, []);
  database.close();
});
