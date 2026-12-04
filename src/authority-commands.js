import { EmbedBuilder } from "discord.js";
import {
  hasPermission,
  revokePermissionGrant,
  setPermissionGrant,
} from "./permissions.js";

const color = 0x151b2b;
const managementPermissionNames = new Set([
  "server:manage",
  "moderation:ban",
  "moderation:cases",
  "moderation:channels",
  "moderation:kick",
  "moderation:nicknames",
  "moderation:purge",
  "moderation:reports",
  "moderation:roles",
  "moderation:timeout",
  "moderation:warn",
  "moderation:voice",
]);
const permissionDescriptions = new Map([
  ["server:manage", "Server Administrator — manage server configuration and moderation permissions."],
  ["moderation:ban", "Ban members."],
  ["moderation:cases", "View and manage moderation cases and notes."],
  ["moderation:channels", "Manage channel moderation controls."],
  ["moderation:kick", "Kick members."],
  ["moderation:nicknames", "Manage member nicknames."],
  ["moderation:purge", "Purge messages."],
  ["moderation:reports", "Review member reports."],
  ["moderation:roles", "Manage member roles."],
  ["moderation:timeout", "Timeout members."],
  ["moderation:warn", "Warn members."],
  ["moderation:voice", "Manage member voice state."],
]);
const ownerDelegablePermissions = new Set([
  "authority:manage_bot_admin",
  "authority:manage_extra_owner",
  "authority:manage_moderator_permissions",
  "global:manage_settings",
  "global:manage_servers",
  "global:maintenance",
  "global:statistics",
]);

function parseTarget(message, value) {
  const user = message.mentions?.users?.first();
  const role = message.mentions?.roles?.first();
  if (user && value === user.toString()) {
    return { type: "user", id: user.id };
  }
  if (role && value === role.toString()) {
    return { type: "role", id: role.id };
  }
  const roleId = value?.match(/^<@&(\d{15,20})>$/)?.[1];
  if (roleId) {
    return { type: "role", id: roleId };
  }
  const userId = value?.match(/^<?@!?(\d{15,20})>?$/)?.[1] ?? value?.match(/^(\d{15,20})$/)?.[1];
  return userId ? { type: "user", id: userId } : null;
}

function actorContext(message, context) {
  return { message, database: context.database, ownerId: context.ownerId };
}

async function assertServerManager(message, context) {
  const permissions = actorContext(message, context);
  if (
    !(await hasPermission("server:manage", permissions)) &&
    !(await hasPermission("authority:manage_moderator_permissions", permissions))
  ) {
    throw new Error("You need server-management permission to do that.");
  }
}

async function assertTargetBelowActor(message, target, context) {
  if (!message.guild) {
    throw new Error("This operation is only available in a server.");
  }
  const actor = await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!actor) {
    throw new Error("I could not verify your server role hierarchy.");
  }
  const actorTop = actor.roles.highest;
  if (target.type === "role") {
    const role = await message.guild.roles.fetch(target.id).catch(() => null);
    if (!role) {
      throw new Error("That role does not exist in this server.");
    }
    if (
      role.id === message.guild.id ||
      (message.author.id !== message.guild.ownerId &&
        message.author.id !== context.ownerId &&
        role.position >= actorTop.position)
    ) {
      throw new Error("You cannot manage a role at or above your highest role.");
    }
    return;
  }

  if (target.id === message.author.id) {
    throw new Error("You cannot grant yourself server authority.");
  }
  if (target.id === context.ownerId) {
    throw new Error("The actual Bot Owner's authority is protected.");
  }
  const member = await message.guild.members.fetch(target.id).catch(() => null);
  if (!member) {
    throw new Error("That user is not a member of this server.");
  }
  if (member.id === message.guild.ownerId) {
    throw new Error("The server owner cannot be managed through delegated permissions.");
  }
  if (
    message.author.id !== message.guild.ownerId &&
    message.author.id !== context.ownerId &&
    member.roles.highest.position >= actorTop.position
  ) {
    throw new Error("You cannot manage a member whose highest role is at or above yours.");
  }
}

async function assertBotCanManageRole(message, target) {
  if (target.type !== "role") {
    return;
  }
  const botMember = await message.guild.members.fetchMe().catch(() => null);
  if (!botMember || target.id === message.guild.id) {
    throw new Error("I cannot manage that role.");
  }
  const role = await message.guild.roles.fetch(target.id).catch(() => null);
  if (!role || role.position >= botMember.roles.highest.position) {
    throw new Error("That role is at or above my highest role.");
  }
}

function audit(database, guildId, actorId, action, targetId, details) {
  database
    .prepare(
      "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
    )
    .run(guildId, actorId, action, targetId ?? null, JSON.stringify(details));
}

function sendEmbed(message, title, description) {
  return message.reply({
    embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)],
  });
}

async function handleError(message, callback) {
  try {
    await callback();
  } catch (error) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x9b3d58)
          .setTitle("Permission change denied")
          .setDescription(error.message),
      ],
    });
  }
}

function authorityCommand({
  name,
  description,
  usage,
  execute,
  ownerOnly = false,
  permissions = [],
  authorize,
}) {
  return {
    name,
    category: ownerOnly ? "Bot Administration" : "Server Management",
    description,
    usage,
    example: usage,
    execute,
    scope: "guild",
    ownerOnly,
    requiredPermissions: permissions,
    authorize,
    cooldownMs: 1_000,
  };
}

function createGlobalAuthorityCommand(level, label) {
  const permission = `authority:${level}`;
  const global = null;

  async function add(message, context, args) {
    const target = parseTarget(message, args[1]);
    if (!target || target.type !== "user") {
      throw new Error("Mention a user or provide their Discord user ID.");
    }
    if (target.id === context.ownerId) {
      throw new Error("The actual Bot Owner cannot be added, removed, or replaced.");
    }
    await context.client.users.fetch(target.id).catch(() => {
      throw new Error("That Discord user could not be found.");
    });
    const optionalPermissions = args.slice(2);
    for (const delegatedPermission of optionalPermissions) {
      const allowed =
        ownerDelegablePermissions.has(delegatedPermission) &&
        (level === "extra_owner" ||
          delegatedPermission !== "authority:manage_extra_owner");
      if (!allowed) {
        throw new Error(`Unsupported explicitly delegated permission: ${delegatedPermission}`);
      }
      if (message.author.id !== context.ownerId) {
        const requiredPermission =
          delegatedPermission === "authority:extra_owner"
            ? "authority:manage_extra_owner"
            : delegatedPermission === "authority:bot_admin"
              ? "authority:manage_bot_admin"
              : delegatedPermission;
        if (
          !(await hasPermission(
            requiredPermission,
            actorContext(message, context),
          ))
        ) {
          throw new Error(
            `You cannot delegate \`${delegatedPermission}\` because you do not have it.`,
          );
        }
      }
    }
    await setPermissionGrant({
      database: context.database,
      actorContext: actorContext(message, context),
      guildId: global,
      targetType: "user",
      targetId: target.id,
      permission,
    });
    for (const delegatedPermission of optionalPermissions) {
      await setPermissionGrant({
        database: context.database,
        actorContext: actorContext(message, context),
        guildId: global,
        targetType: "user",
        targetId: target.id,
        permission: delegatedPermission,
      });
    }
    await sendEmbed(
      message,
      `${label} added`,
      `<@${target.id}> is now assigned ${label}. The assignment itself grants no other permissions.${
        optionalPermissions.length
          ? `\nExplicit permissions: ${optionalPermissions.map((item) => `\`${item}\``).join(", ")}`
          : ""
      }`,
    );
  }

  async function remove(message, context, args) {
    const target = parseTarget(message, args[1]);
    if (!target || target.type !== "user") {
      throw new Error("Mention a user or provide their Discord user ID.");
    }
    if (target.id === context.ownerId) {
      throw new Error("The actual Bot Owner cannot be removed or demoted.");
    }
    const explicitPermission = args[2];
    if (explicitPermission) {
      if (!ownerDelegablePermissions.has(explicitPermission)) {
        throw new Error("Choose an explicitly delegable global permission.");
      }
      const removedPermission = await revokePermissionGrant({
        database: context.database,
        actorContext: actorContext(message, context),
        guildId: global,
        targetType: "user",
        targetId: target.id,
        permission: explicitPermission,
      });
      if (!removedPermission) {
        throw new Error(`<@${target.id}> does not have \`${explicitPermission}\`.`);
      }
      await sendEmbed(
        message,
        "Explicit permission removed",
        `Removed \`${explicitPermission}\` from <@${target.id}>.`,
      );
      return;
    }
    const removed = await revokePermissionGrant({
      database: context.database,
      actorContext: actorContext(message, context),
      guildId: global,
      targetType: "user",
      targetId: target.id,
      permission,
    });
    if (!removed) {
      throw new Error(`<@${target.id}> does not have the ${label} assignment.`);
    }
    await sendEmbed(
      message,
      `${label} removed`,
      `Removed the ${label} assignment from <@${target.id}>. Separately granted permissions remain until revoked or expired.`,
    );
  }

  async function list(message, context) {
    const assignments = context.database
      .prepare(
        `SELECT target_id, created_at, expires_at
         FROM permission_grants
         WHERE guild_id IS ? AND target_type = 'user' AND permission = ?
         ORDER BY created_at`,
      )
      .all(global, permission);
    const rows = assignments.length
      ? assignments
          .map(({ target_id, created_at, expires_at }) =>
            `• <@${target_id}> — assigned ${created_at}${expires_at ? ` (expires ${expires_at})` : ""}`,
          )
          .join("\n")
      : `No ${label} assignments.`;
    await sendEmbed(message, `${label} assignments`, rows);
  }

  async function info(message, context, args) {
    const target = parseTarget(message, args[1]);
    if (!target || target.type !== "user") {
      throw new Error("Mention a user or provide their Discord user ID.");
    }
    const assignments = context.database
      .prepare(
        `SELECT permission, created_at, expires_at
         FROM permission_grants
         WHERE guild_id IS ? AND target_type = 'user' AND target_id = ?
         ORDER BY permission`,
      )
      .all(global, target.id);
    const assigned = assignments.find((row) => row.permission === permission);
    const explicit = assignments
      .filter((row) => row.permission !== permission)
      .map(({ permission: item }) => `• \`${item}\``);
    const detail = [
      `<@${target.id}>: ${assigned ? `assigned ${label}` : `not assigned ${label}`}`,
      assigned ? `Assigned: ${assigned.created_at}` : "",
      assigned?.expires_at ? `Expires: ${assigned.expires_at}` : "",
      explicit.length ? `Explicit permissions:\n${explicit.join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    await sendEmbed(message, `${label} information`, detail);
  }

  return authorityCommand({
    name: level === "extra_owner" ? "extraowner" : "admin",
    description: `Manage ${label} assignments. Authority labels alone do not add other permissions.`,
    usage: `${level === "extra_owner" ? "extraowner" : "admin"} <add|remove|list|info> [@user] [permission...]`,
    permissions: [
      level === "extra_owner"
        ? "authority:manage_extra_owner"
        : "authority:manage_bot_admin",
    ],
    execute: (message, context, args) =>
      handleError(message, async () => {
        const action = args[0]?.toLowerCase();
        if (action === "add") {
          await add(message, context, args);
        } else if (action === "remove") {
          await remove(message, context, args);
        } else if (action === "list") {
          await list(message, context);
        } else if (action === "info") {
          await info(message, context, args);
        } else {
          throw new Error("Use add, remove, list, or info.");
        }
      }),
  });
}

function createTrustCommand() {
  const permission = "authority:trusted_user";

  return authorityCommand({
    name: "trust",
    description: "Manage server-scoped trusted-user labels. Trust grants no moderator or admin permissions.",
    usage: "trust <add|remove|list> [@user|@role]",
    permissions: ["server:manage"],
    execute: (message, context, args) =>
      handleError(message, async () => {
        await assertServerManager(message, context);
        const action = args[0]?.toLowerCase();
        const guildId = message.guild.id;
        if (action === "list") {
          const trusted = context.database
            .prepare(
              "SELECT target_type, target_id FROM permission_grants WHERE guild_id = ? AND permission = ? ORDER BY target_type, target_id",
            )
            .all(guildId, permission);
          await sendEmbed(
            message,
            "Trusted users and roles",
            trusted.length
              ? trusted.map(({ target_type, target_id }) => `• ${target_type === "role" ? `<@&${target_id}>` : `<@${target_id}>`}`).join("\n")
              : "No users or roles are marked as trusted.",
          );
          return;
        }

        const target = parseTarget(message, args[1]);
        if (!target) {
          throw new Error("Mention a user or role to add or remove.");
        }
        await assertTargetBelowActor(message, target, context);
        await assertBotCanManageRole(message, target);
        if (action === "add") {
          await setPermissionGrant({
            database: context.database,
            actorContext: actorContext(message, context),
            guildId,
            targetType: target.type,
            targetId: target.id,
            permission,
          });
          await sendEmbed(
            message,
            "Trusted assignment added",
            `${target.type === "role" ? `<@&${target.id}>` : `<@${target.id}>`} is marked as trusted. This does not grant moderation or administrative access.`,
          );
        } else if (action === "remove") {
          const removed = await revokePermissionGrant({
            database: context.database,
            actorContext: actorContext(message, context),
            guildId,
            targetType: target.type,
            targetId: target.id,
            permission,
          });
          if (!removed) {
            throw new Error("That user or role is not marked as trusted.");
          }
          await sendEmbed(message, "Trusted assignment removed", "The trusted label was removed.");
        } else {
          throw new Error("Use add, remove, or list.");
        }
      }),
  });
}

async function manageModeratorPermissions(message, context, args) {
  await assertServerManager(message, context);
  const database = context.database;
  const guildId = message.guild.id;
  const action = args[0]?.toLowerCase();

  if (!action) {
    const lines = [...permissionDescriptions].map(([permission, description]) => `• \`${permission}\` — ${description}`);
    await sendEmbed(message, "Configurable server permissions", lines.join("\n"));
    return;
  }

  if (action === "set") {
    const permission = args[1]?.toLowerCase();
    const target = parseTarget(message, args[2]);
    if (!permission || !managementPermissionNames.has(permission)) {
      throw new Error(`Choose a supported permission: ${[...managementPermissionNames].join(", ")}.`);
    }
    if (!target) {
      throw new Error("Mention a user or role to receive the permission.");
    }
    await assertTargetBelowActor(message, target, context);
    await assertBotCanManageRole(message, target);
    await setPermissionGrant({
      database,
      actorContext: actorContext(message, context),
      guildId,
      targetType: target.type,
      targetId: target.id,
      permission,
    });
    await sendEmbed(
      message,
      "Server permission updated",
      `Granted \`${permission}\` to ${target.type === "role" ? `<@&${target.id}>` : `<@${target.id}>`}.`,
    );
    return;
  }

  if (action === "user") {
    const target = parseTarget(message, args[1]);
    if (!target || target.type !== "user") {
      throw new Error("Mention a user or provide their user ID.");
    }
    const member = await message.guild.members.fetch(target.id).catch(() => null);
    const roleIds = [...(member?.roles?.cache?.keys?.() ?? [])];
    const roleFilter = roleIds.length
      ? ` OR (target_type = 'role' AND target_id IN (${roleIds.map(() => "?").join(",")}))`
      : "";
    const grants = database
      .prepare(
        `SELECT target_type, target_id, permission, effect, expires_at
         FROM permission_grants
         WHERE guild_id = ? AND ((target_type = 'user' AND target_id = ?)${roleFilter})
         ORDER BY permission`,
      )
      .all(guildId, target.id, ...roleIds);
    const lines = grants.map(
      ({ target_type, target_id, permission, effect, expires_at }) =>
        `• \`${permission}\` — ${effect} (${target_type === "role" ? `<@&${target_id}>` : "direct"})${expires_at ? ` (expires ${expires_at})` : ""}`,
    );
    await sendEmbed(
      message,
      `Server permissions for <@${target.id}>`,
      lines.join("\n") || "No direct permission assignments.",
    );
    return;
  }

  if (action === "reset") {
    const target = args[1] ? parseTarget(message, args[1]) : null;
    if (args[1] && !target) {
      throw new Error("Mention a user or role, or omit the target to reset all server permissions.");
    }
    if (target) {
      await assertTargetBelowActor(message, target, context);
      await assertBotCanManageRole(message, target);
    }
    const grants = database
      .prepare(
        `SELECT id, target_type, target_id, permission FROM permission_grants
         WHERE guild_id = ? AND permission IN (${[...managementPermissionNames].map(() => "?").join(",")})
           ${target ? "AND target_type = ? AND target_id = ?" : ""}`,
      )
      .all(
        guildId,
        ...managementPermissionNames,
        ...(target ? [target.type, target.id] : []),
      );
    if (!target) {
      const checkedTargets = new Set();
      for (const grant of grants) {
        const key = `${grant.target_type}:${grant.target_id}`;
        if (checkedTargets.has(key)) {
          continue;
        }
        checkedTargets.add(key);
        const grantTarget = { type: grant.target_type, id: grant.target_id };
        await assertTargetBelowActor(message, grantTarget, context);
        await assertBotCanManageRole(message, grantTarget);
      }
    }
    database.transaction(() => {
      for (const grant of grants) {
        database.prepare("DELETE FROM permission_grants WHERE id = ?").run(grant.id);
        audit(database, guildId, message.author.id, "permission_revoked", grant.target_id, {
          permission: grant.permission,
          targetType: grant.target_type,
          reset: true,
        });
      }
    })();
    await sendEmbed(message, "Server permissions reset", `Removed ${grants.length} permission assignment(s).`);
    return;
  }

  throw new Error("Use `modperm`, `modperm set <permission> <@user|@role>`, `modperm user @user`, or `modperm reset [@user|@role]`.");
}

function createModpermCommand() {
  return authorityCommand({
    name: "modperm",
    description: "Configure server administrator and moderation permissions for users or roles.",
    usage: "modperm [set <permission> @user|@role|reset [target]|user @user]",
    authorize: async (context) =>
      (await hasPermission("server:manage", context)) ||
      (await hasPermission("authority:manage_moderator_permissions", context)),
    execute: (message, context, args) =>
      handleError(message, () => manageModeratorPermissions(message, context, args)),
  });
}

export function createAuthorityCommands() {
  return [
    createGlobalAuthorityCommand("extra_owner", "Extra Owner"),
    createGlobalAuthorityCommand("bot_admin", "Bot Admin"),
    createTrustCommand(),
    createModpermCommand(),
  ];
}
