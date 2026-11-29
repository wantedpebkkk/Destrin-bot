import test from "node:test";
import assert from "node:assert/strict";
import { createCommandRegistry, createMessageHandler } from "../src/commands.js";
import { openDatabase } from "../src/database.js";
import { hasPermission, setPermissionGrant } from "../src/permissions.js";

const ids = {
  owner: "100000000000000001",
  extraOwner: "100000000000000002",
  botAdmin: "100000000000000003",
  serverAdmin: "100000000000000004",
  target: "100000000000000005",
  higherTarget: "100000000000000006",
  role: "100000000000000007",
};

function makeClient() {
  return {
    users: {
      async fetch(id) {
        return { id };
      },
    },
    ws: { ping: 1 },
    user: { displayAvatarURL: () => "" },
    guilds: { cache: { size: 1 } },
    generateInvite: () => "https://discord.com/oauth2/authorize",
  };
}

function makeMessage(
  content,
  {
    userId = ids.serverAdmin,
    guildId = "guild-1",
    guildOwnerId = "100000000000000010",
    manageGuild = false,
    userMention = null,
    roleMention = null,
    actorRolePosition = 5,
    targetRolePosition = 2,
    botRolePosition = 10,
    targetMemberPosition = 2,
  } = {},
) {
  const replies = [];
  const guild = {
    id: guildId,
    ownerId: guildOwnerId,
    members: {
      async fetch(id) {
        if (id === "100000000000000010" && guildOwnerId === id) {
          return { id, roles: { highest: { position: 100 } } };
        }
        if (id === userId) {
          return {
            id,
            roles: {
              highest: {
                position: actorRolePosition,
                id: "actor-role",
              },
            },
          };
        }
        if (id === "bot") {
          return { roles: { highest: { position: botRolePosition } } };
        }
        if (id === ids.target) {
          return { id, roles: { highest: { position: targetMemberPosition } } };
        }
        if (id === ids.higherTarget) {
          return { id, roles: { highest: { position: actorRolePosition } } };
        }
        throw new Error("Member not found");
      },
      async fetchMe() {
        return { roles: { highest: { position: botRolePosition } } };
      },
    },
    roles: {
      async fetch(id) {
        if (id !== ids.role) {
          throw new Error("Role not found");
        }
        return { id, position: targetRolePosition };
      },
    },
  };
  return {
    author: {
      id: userId,
      bot: false,
      async send() {},
    },
    content,
    guild,
    member: {
      permissions: { has: (permission) => manageGuild && permission === "ManageGuild" },
      roles: { cache: new Map([["actor-role", {}]]) },
    },
    mentions: {
      users: { first: () => (userMention ? { id: userMention, toString: () => `<@${userMention}>` } : null) },
      roles: { first: () => (roleMention ? { id: roleMention, toString: () => `<@&${roleMention}>` } : null) },
    },
    replies,
    async reply(content) {
      replies.push(content);
    },
  };
}

function setup() {
  const database = openDatabase(":memory:");
  const client = makeClient();
  const registry = createCommandRegistry(client);
  let now = 100;
  const handle = createMessageHandler({
    registry,
    database,
    client,
    ownerId: ids.owner,
    clock: () => now,
  });
  return {
    database,
    handle,
    advanceCooldown() {
      now += 1_100;
    },
  };
}

test("owner can manage global Extra Owners and Bot Admins; delegated management stays permission-limited", async () => {
  const { database, handle, advanceCooldown } = setup();
  const addExtra = makeMessage(
    `?extraowner add <@${ids.extraOwner}> global:statistics authority:manage_moderator_permissions authority:manage_extra_owner`,
    { userId: ids.owner, userMention: ids.extraOwner },
  );
  await handle(addExtra);
  assert.match(addExtra.replies[0].embeds[0].data.description, /Explicit permissions/);

  const addAdmin = makeMessage(`?admin add <@${ids.botAdmin}>`, {
    userId: ids.owner,
    userMention: ids.botAdmin,
  });
  await handle(addAdmin);
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.extraOwner, "authority:extra_owner"),
  );
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.botAdmin, "authority:bot_admin"),
  );
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.extraOwner, "global:statistics"),
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'permission_granted'")
      .get().count,
    5,
  );
  advanceCooldown();
  const delegatedAdd = makeMessage(
    `?extraowner add <@${ids.target}> authority:manage_moderator_permissions`,
    {
    userId: ids.extraOwner,
    userMention: ids.target,
    },
  );
  await handle(delegatedAdd);
  assert.match(delegatedAdd.replies[0].embeds[0].data.title, /added/i);
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.target, "authority:extra_owner"),
  );
  advanceCooldown();
  const revokeDelegatedPermission = makeMessage(
    `?extraowner remove <@${ids.target}> authority:manage_moderator_permissions`,
    {
      userId: ids.extraOwner,
      userMention: ids.target,
    },
  );
  await handle(revokeDelegatedPermission);
  assert.match(revokeDelegatedPermission.replies[0].embeds[0].data.description, /Removed/);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.target, "authority:manage_moderator_permissions").count,
    0,
  );
  advanceCooldown();
  const escalationAttempt = makeMessage(`?extraowner add <@${ids.botAdmin}> global:maintenance`, {
    userId: ids.extraOwner,
    userMention: ids.botAdmin,
  });
  await handle(escalationAttempt);
  assert.match(escalationAttempt.replies[0].embeds[0].data.description, /do not have it/i);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE guild_id IS NULL AND target_id = ? AND permission = ?")
      .get(ids.botAdmin, "authority:extra_owner").count,
    0,
  );
  const extraOwnerContext = {
    message: {
      author: { id: ids.extraOwner },
      guild: { id: "guild-1", ownerId: "100000000000000010" },
      member: { roles: { cache: new Map() } },
    },
    ownerId: ids.owner,
    database,
  };
  const adminContext = {
    ...extraOwnerContext,
    message: { ...extraOwnerContext.message, author: { id: ids.botAdmin } },
  };
  assert.equal(await hasPermission("global:statistics", extraOwnerContext), true);
  assert.equal(await hasPermission("global:statistics", adminContext), false);
  assert.equal(await hasPermission("authority:bot_admin", adminContext), true);
  assert.equal(await hasPermission("authority:extra_owner", adminContext), false);
  database.close();
});

test("only the actual Bot Owner can manage global authority; owner protection holds", async () => {
  const { database, handle } = setup();
  const deniedExtra = makeMessage(`?extraowner add <@${ids.target}>`, {
    userId: ids.extraOwner,
    userMention: ids.target,
  });
  await handle(deniedExtra);
  assert.match(deniedExtra.replies[0], /not authorized/i);

  const deniedAdmin = makeMessage(`?admin list`, { userId: ids.botAdmin });
  await handle(deniedAdmin);
  assert.match(deniedAdmin.replies[0], /not authorized/i);

  const ownerRemoval = makeMessage(`?extraowner remove <@${ids.owner}>`, {
    userId: ids.owner,
    userMention: ids.owner,
  });
  await handle(ownerRemoval);
  assert.match(ownerRemoval.replies[0].embeds[0].data.description, /cannot be removed/i);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE target_id = ? AND permission = ?")
      .get(ids.owner, "authority:extra_owner").count,
    0,
  );
  database.close();
});

test("server admins can assign scoped permissions below hierarchy; unauthorized and higher targets are denied", async () => {
  const { database, handle, advanceCooldown } = setup();
  const unauthorized = makeMessage(`?modperm set moderation:warn <@${ids.target}>`, {
    userId: ids.target,
    manageGuild: false,
    userMention: ids.target,
  });
  await handle(unauthorized);
  assert.match(unauthorized.replies[0], /not authorized/i);

  const assignment = makeMessage(`?modperm set moderation:warn <@${ids.target}>`, {
    manageGuild: true,
    userMention: ids.target,
  });
  await handle(assignment);
  assert.match(assignment.replies[0].embeds[0].data.title, /updated/i);
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id = ? AND target_id = ? AND permission = ?")
      .get("guild-1", ids.target, "moderation:warn"),
  );

  advanceCooldown();
  const higher = makeMessage(`?modperm set server:manage <@${ids.higherTarget}>`, {
    manageGuild: true,
    userMention: ids.higherTarget,
  });
  await handle(higher);
  assert.match(higher.replies[0].embeds[0].data.description, /at or above/i);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE target_id = ? AND permission = ?")
      .get(ids.higherTarget, "server:manage").count,
    0,
  );
  advanceCooldown();
  const roleAssignment = makeMessage(`?modperm set moderation:ban <@&${ids.role}>`, {
    manageGuild: true,
    roleMention: ids.role,
    targetRolePosition: 2,
  });
  await handle(roleAssignment);
  assert.match(roleAssignment.replies[0].embeds[0].data.title, /updated/i);

  advanceCooldown();
  const higherRole = makeMessage(`?modperm set moderation:kick <@&${ids.role}>`, {
    manageGuild: true,
    roleMention: ids.role,
    targetRolePosition: 7,
  });
  await handle(higherRole);
  assert.match(higherRole.replies[0].embeds[0].data.description, /at or above/i);

  advanceCooldown();
  const botHigherRole = makeMessage(`?modperm set moderation:kick <@&${ids.role}>`, {
    manageGuild: true,
    roleMention: ids.role,
    actorRolePosition: 10,
    targetRolePosition: 7,
    botRolePosition: 5,
  });
  await handle(botHigherRole);
  assert.match(botHigherRole.replies[0].embeds[0].data.description, /my highest role/i);
  database.close();
});

test("trusted-user assignments are server-scoped and convey no administrative permissions", async () => {
  const { database, handle } = setup();
  const assignment = makeMessage(`?trust add <@${ids.target}>`, {
    manageGuild: true,
    userMention: ids.target,
  });
  await handle(assignment);
  assert.match(assignment.replies[0].embeds[0].data.description, /does not grant/i);
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id = ? AND target_id = ? AND permission = ?")
      .get("guild-1", ids.target, "authority:trusted_user"),
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE target_id = ? AND permission LIKE 'moderation:%'")
      .get(ids.target).count,
    0,
  );
  database.close();
});

test("explicit moderator-permission managers can configure only server-scoped grants", async () => {
  const { database, handle, advanceCooldown } = setup();
  await database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by) VALUES (NULL, 'user', ?, ?, ?)",
    )
    .run(ids.extraOwner, "authority:manage_moderator_permissions", ids.owner);

  const assignment = makeMessage(`?modperm set moderation:warn <@${ids.target}>`, {
    userId: ids.extraOwner,
    userMention: ids.target,
  });
  await handle(assignment);
  assert.match(assignment.replies[0].embeds[0].data.title, /updated/i);
  assert.ok(
    database
      .prepare("SELECT 1 FROM permission_grants WHERE guild_id = ? AND target_id = ? AND permission = ?")
      .get("guild-1", ids.target, "moderation:warn"),
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE target_id = ? AND guild_id IS NULL AND permission LIKE 'moderation:%'")
      .get(ids.target).count,
    0,
  );

  advanceCooldown();
  const serverAdminGrant = makeMessage(`?modperm set server:manage <@${ids.target}>`, {
    userId: ids.extraOwner,
    userMention: ids.target,
  });
  await handle(serverAdminGrant);
  assert.match(serverAdminGrant.replies[0].embeds[0].data.title, /updated/i);
  database.close();
});

test("delegated authority-manager grants cannot outlive the grantor's access", async () => {
  const { database } = setup();
  const expiresAt = "2099-12-31T23:59:59.000Z";
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by, expires_at) VALUES (NULL, 'user', ?, ?, ?, ?)",
    )
    .run(
      ids.extraOwner,
      "authority:manage_moderator_permissions",
      ids.owner,
      expiresAt,
    );
  const actorContext = {
    message: {
      author: { id: ids.extraOwner },
      guild: { id: "guild-1", ownerId: "100000000000000010" },
      member: { roles: { cache: new Map() } },
    },
    ownerId: ids.owner,
    database,
  };

  await assert.rejects(
    setPermissionGrant({
      database,
      actorContext,
      guildId: null,
      targetType: "user",
      targetId: ids.target,
      permission: "authority:manage_moderator_permissions",
    }),
    /cannot outlast your own access/i,
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE target_id = ? AND permission = ?")
      .get(ids.target, "authority:manage_moderator_permissions").count,
    0,
  );
  database.close();
});

test("modperm user reports direct grants and reset removes scoped grants with an audit record", async () => {
  const { database, handle, advanceCooldown } = setup();
  const assigned = makeMessage(`?modperm set moderation:warn <@${ids.target}>`, {
    manageGuild: true,
    userMention: ids.target,
  });
  await handle(assigned);
  advanceCooldown();

  const inspect = makeMessage(`?modperm user <@${ids.target}>`, {
    manageGuild: true,
    userMention: ids.target,
  });
  await handle(inspect);
  assert.match(inspect.replies[0].embeds[0].data.description, /moderation:warn/);
  advanceCooldown();

  const reset = makeMessage(`?modperm reset <@${ids.target}>`, {
    manageGuild: true,
    userMention: ids.target,
  });
  await handle(reset);
  assert.match(reset.replies[0].embeds[0].data.description, /Removed 1/);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM permission_grants WHERE guild_id = ? AND target_id = ? AND permission = ?")
      .get("guild-1", ids.target, "moderation:warn").count,
    0,
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'permission_revoked' AND target_id = ?")
      .get(ids.target).count,
    1,
  );
  database.close();
});
