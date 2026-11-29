import test from "node:test";
import assert from "node:assert/strict";
import {
  getAuthorizedCommands,
  hasPermission,
  setPermissionGrant,
} from "../src/permissions.js";
import { openDatabase } from "../src/database.js";
import { createRegistry } from "../src/registry.js";

function message({ id, guild = true, roleIds = [] }) {
  return {
    author: { id },
    guild: guild ? { id: "guild-1", ownerId: "guild-owner" } : null,
    member: {
      permissions: { has: () => false },
      roles: { cache: new Map(roleIds.map((roleId) => [roleId, {}])) },
    },
  };
}

test("supports role grants, user overrides, expiration, and immutable owner access", async () => {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run("guild-1");
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by) VALUES (?, ?, ?, ?, ?)",
    )
    .run("guild-1", "role", "role-1", "moderation:warn", "owner-1");
  const context = {
    message: message({ id: "member-1", roleIds: ["role-1"] }),
    ownerId: "owner-1",
    database,
  };

  assert.equal(await hasPermission("moderation:warn", context), true);
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, effect, granted_by) VALUES (?, ?, ?, ?, 'deny', ?)",
    )
    .run("guild-1", "user", "member-1", "moderation:warn", "owner-1");
  assert.equal(await hasPermission("moderation:warn", context), false);
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      "guild-1",
      "user",
      "member-2",
      "moderation:ban",
      "owner-1",
      new Date(Date.now() - 60_000).toISOString(),
    );
  assert.equal(
    await hasPermission("moderation:ban", {
      ...context,
      message: message({ id: "member-2", roleIds: [] }),
    }),
    false,
  );
  assert.equal(
    await hasPermission("global:manage", { ...context, message: message({ id: "member-1", guild: false }) }),
    false,
  );
  assert.equal(
    await hasPermission("global:manage", {
      ...context,
      message: message({ id: "owner-1", guild: false }),
    }),
    true,
  );
  database.close();
});

test("records delegated permissions and rejects self-grants or protected owner changes", async () => {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run("guild-1");
  const ownerContext = {
    message: message({ id: "100000000000000010" }),
    ownerId: "100000000000000010",
    database,
  };
  await setPermissionGrant({
    database,
    actorContext: ownerContext,
    guildId: "guild-1",
    targetType: "role",
    targetId: "100000000000000001",
    permission: "moderation:warn",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(
    database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'permission_granted'").get().count,
    1,
  );

  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext: ownerContext,
      guildId: "guild-1",
      targetType: "user",
      targetId: "100000000000000010",
      permission: "moderation:warn",
    }),
    /protected/,
  );
  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext: {
        message: message({ id: "100000000000000011" }),
        ownerId: "100000000000000010",
        database,
      },
      guildId: "guild-1",
      targetType: "user",
      targetId: "100000000000000011",
      permission: "moderation:warn",
    }),
    /yourself/,
  );
  database.close();
});

test("limits delegation to the grantor's active access and current server", async () => {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run("guild-1");
  const grantExpiresAt = new Date(Date.now() + 60_000).toISOString();
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run("guild-1", "user", "100000000000000012", "moderation:warn", "owner-1", grantExpiresAt);
  const actorContext = {
    message: message({
      id: "100000000000000012",
      roleIds: ["100000000000000014"],
    }),
    ownerId: "owner-1",
    database,
  };

  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext,
      guildId: "guild-1",
      targetType: "user",
      targetId: "100000000000000013",
      permission: "moderation:warn",
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    }),
    /outlast your own access/,
  );
  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext,
      guildId: "guild-1",
      targetType: "role",
      targetId: "100000000000000014",
      permission: "moderation:warn",
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    }),
    /role you hold/,
  );
  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext,
      guildId: "guild-2",
      targetType: "user",
      targetId: "100000000000000013",
      permission: "moderation:warn",
    }),
    /current server/,
  );
  database.close();
});

test("filters command help by permission and always shows the complete registry to the owner", async () => {
  const database = openDatabase(":memory:");
  const registry = createRegistry([
    { name: "help", category: "General", description: "Help", execute: async () => {} },
    {
      name: "warn",
      category: "Moderation",
      description: "Warn",
      requiredPermissions: ["moderation:warn"],
      execute: async () => {},
    },
    {
      name: "translate",
      category: "Utilities",
      description: "Unavailable",
      availability: "unavailable",
      execute: async () => {},
    },
  ]);
  const memberContext = {
    message: message({ id: "member-1", guild: false }),
    ownerId: "owner-1",
    database,
  };
  const memberCommands = await getAuthorizedCommands(registry, memberContext);
  const ownerCommands = await getAuthorizedCommands(registry, {
    ...memberContext,
    message: message({ id: "owner-1", guild: false }),
  });

  assert.deepEqual(memberCommands.map(({ name }) => name), ["help"]);
  assert.deepEqual(ownerCommands.map(({ name }) => name), ["help", "warn", "translate"]);
  database.close();
});
