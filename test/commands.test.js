import test from "node:test";
import assert from "node:assert/strict";
import { createMessageHandler } from "../src/commands.js";
import { openDatabase } from "../src/database.js";
import { createRegistry } from "../src/registry.js";

function command(name, execute, { aliases = [], permissions = [] } = {}) {
  return {
    name,
    aliases,
    category: "Test",
    description: name,
    requiredPermissions: permissions,
    execute,
  };
}

function makeMessage(content, {
  guildId = "guild-1",
  userId = "user-1",
  permissions = [],
  ownerId = null,
  bot = false,
} = {}) {
  const replies = [];
  return {
    author: { id: userId, bot },
    content,
    guild: guildId ? { id: guildId, ownerId: "guild-owner" } : null,
    member: {
      permissions: { has: (permission) => permissions.includes(permission) },
      roles: { cache: new Map() },
    },
    mentions: { users: { first: () => null }, roles: { first: () => null }, channels: { first: () => null } },
    replies,
    async reply(content) {
      replies.push(content);
    },
  };
}

test("dispatches aliases through the canonical command and ignores ordinary or bot messages", async () => {
  let executions = 0;
  const registry = createRegistry([
    command("inspect", async () => executions++, { aliases: ["i", "check"] }),
  ]);
  const handle = createMessageHandler({ registry });

  await handle(makeMessage("?i"));
  await handle(makeMessage("?check"));
  await handle(makeMessage("hello"));
  await handle(makeMessage("?inspect", { bot: true }));

  assert.equal(executions, 2);
});

test("uses a guild prefix and rejects unauthorized commands before execution", async () => {
  const database = openDatabase(":memory:");
  let executions = 0;
  const registry = createRegistry([
    command("manage", async () => executions++, { permissions: ["server:manage"] }),
  ]);
  const handle = createMessageHandler({ registry, database });

  await handle(makeMessage("?manage"));
  await handle(makeMessage("?manage", { permissions: ["ManageGuild"] }));
  database.prepare("INSERT INTO guild_settings (guild_id, command_prefix) VALUES (?, ?)").run("guild-2", "!");
  await handle(makeMessage("?manage", { guildId: "guild-2", permissions: ["ManageGuild"] }));
  assert.equal(executions, 1);
  await handle(makeMessage("!manage", { guildId: "guild-2", permissions: ["ManageGuild"] }));

  assert.equal(executions, 2);
  database.close();
});

test("no-prefix grants are server-specific and do not bypass authorization", async () => {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run("guild-1");
  database
    .prepare("INSERT INTO no_prefix_grants (guild_id, user_id, granted_by) VALUES (?, ?, ?)")
    .run("guild-1", "user-1", "admin-1");
  let executions = 0;
  const registry = createRegistry([
    command("public", async () => executions++),
    command("restricted", async () => executions++, { permissions: ["moderation:warn"] }),
  ]);
  const handle = createMessageHandler({ registry, database });

  await handle(makeMessage("public"));
  await handle(makeMessage("public", { guildId: "guild-2" }));
  const restricted = makeMessage("restricted");
  await handle(restricted);

  assert.equal(executions, 1);
  assert.match(String(restricted.replies[0]), /not authorized/);
  database.close();
});

test("aliases share cooldowns", async () => {
  let now = 100;
  let executions = 0;
  const registry = createRegistry([
    {
      ...command("canonical", async () => executions++, { aliases: ["short"] }),
      cooldownMs: 1_000,
    },
  ]);
  const handle = createMessageHandler({ registry, clock: () => now });
  const canonical = makeMessage("?canonical");
  const alias = makeMessage("?short");

  await handle(canonical);
  await handle(alias);
  assert.equal(executions, 1);
  assert.match(String(alias.replies[0]), /wait/);

  now += 1_000;
  await handle(makeMessage("?short"));
  assert.equal(executions, 2);
});
