function roleIds(member) {
  return [...(member?.roles?.cache?.keys?.() ?? [])];
}

function isUnexpired(expiresAt) {
  return expiresAt === null || expiresAt === undefined || Date.parse(expiresAt) > Date.now();
}

function delegationExpiry(permission, context) {
  const { message, database } = context;
  if (!message.guild || !database) {
    return null;
  }
  const targets = [
    { type: "user", id: message.author.id },
    ...roleIds(message.member).map((id) => ({ type: "role", id })),
  ];
  const grants = database
    .prepare(
      `SELECT guild_id, target_type, target_id, effect, expires_at
       FROM permission_grants
       WHERE permission = ?
         AND (guild_id = ? OR guild_id IS NULL)
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
    )
    .all(permission, message.guild.id)
    .filter((grant) => targets.some((target) => target.type === grant.target_type && target.id === grant.target_id))
    .filter((grant) => isUnexpired(grant.expires_at));
  const userGrants = grants.filter((grant) => grant.target_type === "user");
  if (userGrants.length) {
    const selected =
      userGrants.find((grant) => grant.guild_id === message.guild.id) ??
      userGrants.find((grant) => grant.guild_id === null);
    return selected?.effect === "allow"
      ? selected.expires_at === null
        ? null
        : Date.parse(selected.expires_at)
      : undefined;
  }
  const roleGrants = grants.filter((grant) => grant.target_type === "role");
  if (roleGrants.some((grant) => grant.effect === "deny")) {
    return undefined;
  }
  const allowed = roleGrants.filter((grant) => grant.effect === "allow");
  if (!allowed.length || allowed.some((grant) => grant.expires_at === null)) {
    return null;
  }
  return Math.max(...allowed.map((grant) => Date.parse(grant.expires_at)));
}

export async function hasPermission(permission, context) {
  const { message, ownerId, database } = context;
  const { guild, author, member } = message;

  if (author.id === ownerId) {
    return true;
  }
  if (!guild) {
    return false;
  }
  if (
    permission === "server:manage" &&
    (guild.ownerId === author.id || member?.permissions?.has?.("ManageGuild"))
  ) {
    return true;
  }
  if (!database) {
    return false;
  }
  if (permission.startsWith("global:")) {
    const grant = database
      .prepare(
        `SELECT effect
         FROM permission_grants
         WHERE guild_id IS NULL AND target_type = 'user' AND target_id = ?
           AND permission = ?
           AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
      )
      .get(author.id, permission);
    return grant?.effect === "allow";
  }

  const targets = [
    { type: "user", id: author.id },
    ...roleIds(member).map((id) => ({ type: "role", id })),
  ];
  if (!targets.length) {
    return false;
  }

  const grants = database
    .prepare(
      `SELECT guild_id, target_type, target_id, effect, expires_at
       FROM permission_grants
       WHERE permission = ?
         AND (guild_id = ? OR guild_id IS NULL)
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
    )
    .all(permission, guild.id)
    .filter((grant) => targets.some((target) => target.type === grant.target_type && target.id === grant.target_id))
    .filter((grant) => isUnexpired(grant.expires_at));
  const userGrants = grants.filter((grant) => grant.target_type === "user");
  if (userGrants.length) {
    const userGrant =
      userGrants.find((grant) => grant.guild_id === guild.id) ??
      userGrants.find((grant) => grant.guild_id === null);
    return userGrant?.effect === "allow";
  }
  if (permission === "server:manage") {
    const assignedAdmin = grants.some(
      (grant) => grant.permission === "server:manage" && grant.effect === "allow",
    );
    if (assignedAdmin) {
      return true;
    }
  }
  return grants.some((grant) => grant.effect === "allow") &&
    !grants.some((grant) => grant.effect === "deny");
}

export async function isCommandAuthorized(command, context, args = []) {
  if (command.ownerOnly && context.message.author.id !== context.ownerId) {
    return false;
  }
  if (command.scope === "guild" && !context.message.guild) {
    return false;
  }
  for (const permission of command.requiredPermissions ?? []) {
    if (!(await hasPermission(permission, context))) {
      return false;
    }
  }
  if (command.authorize && !(await command.authorize(context, args))) {
    return false;
  }
  return true;
}

export async function getAuthorizedCommands(registry, context) {
  const visible = [];
  for (const command of registry.canonicalCommands()) {
    if (context.message.author.id === context.ownerId) {
      visible.push(command);
      continue;
    }
    if (command.availability === "unavailable") {
      continue;
    }
    if (await isCommandAuthorized(command, context)) {
      visible.push(command);
    }
  }
  return visible;
}

export async function setPermissionGrant({
  database,
  actorContext,
  guildId,
  targetType,
  targetId,
  permission,
  effect = "allow",
  expiresAt = null,
}) {
  const { author } = actorContext.message;
  const isOwner = author.id === actorContext.ownerId;
  if (!["user", "role"].includes(targetType) || !/^\d{15,20}$/.test(targetId)) {
    throw new Error("Permission targets must be a user or role snowflake.");
  }
  if (!/^[a-z][a-z0-9:_-]{0,63}$/.test(permission) || permission === "authority:owner" || permission === "authority:bot_owner") {
    throw new Error("That permission is invalid or protected.");
  }
  if (!["allow", "deny"].includes(effect)) {
    throw new Error("Permission effect must be allow or deny.");
  }
  if (!isOwner) {
    if (guildId === null) {
      if (targetType !== "user" || !actorContext.message.guild) {
        throw new Error("Global assignments are limited to users and require a verified server context.");
      }
      const authorityManager =
        permission === "authority:extra_owner"
          ? "authority:manage_extra_owner"
          : permission === "authority:bot_admin"
            ? "authority:manage_bot_admin"
            : null;
      if (
        authorityManager
          ? !(await hasPermission(authorityManager, actorContext))
          : !(await hasPermission(permission, actorContext))
      ) {
        throw new Error("You may only delegate global permissions explicitly granted to you.");
      }
    } else if (guildId !== actorContext.message.guild?.id) {
      throw new Error("You may only manage permissions in your current server.");
    }
  }
  if (!isOwner && (targetType === "user" && targetId === author.id)) {
    throw new Error("You cannot grant permissions to yourself.");
  }
  if (
    !isOwner &&
    targetType === "role" &&
    roleIds(actorContext.message.member).includes(targetId)
  ) {
    throw new Error("You cannot grant permissions to a role you hold.");
  }
  if (targetType === "user" && targetId === actorContext.ownerId) {
    throw new Error("The actual Bot Owner's authority is protected.");
  }
  const mayManageServerPermissions =
    guildId !== null &&
    actorContext.message.guild?.id === guildId &&
    (await hasPermission("server:manage", actorContext)) &&
    (permission === "server:manage" ||
      permission === "authority:trusted_user" ||
      permission.startsWith("moderation:"));
  const mayManageModerationPermissions =
    guildId !== null &&
    actorContext.message.guild?.id === guildId &&
    (await hasPermission("authority:manage_moderator_permissions", actorContext)) &&
    (permission === "server:manage" ||
      permission === "authority:trusted_user" ||
      permission.startsWith("moderation:"));
  if (!isOwner && !mayManageServerPermissions && !mayManageModerationPermissions) {
    const requiredDelegationPermission =
      permission === "authority:extra_owner"
        ? "authority:manage_extra_owner"
        : permission === "authority:bot_admin"
          ? "authority:manage_bot_admin"
          : permission;
    if (!(await hasPermission(requiredDelegationPermission, actorContext))) {
      throw new Error("You may only delegate permissions you already have.");
    }
  }
  if (!isOwner) {
    const sourcePermission = mayManageModerationPermissions
      ? "authority:manage_moderator_permissions"
      : mayManageServerPermissions
        ? "server:manage"
        : permission.startsWith("authority:manage_")
          ? permission
          : permission.startsWith("authority:")
            ? `authority:manage_${permission.slice("authority:".length)}`
            : permission;
    const sourceExpiry = delegationExpiry(sourcePermission, actorContext);
    const requestedExpiry = expiresAt === null ? null : Date.parse(expiresAt);
    if (
      typeof sourceExpiry === "number" &&
      (requestedExpiry === null || requestedExpiry > sourceExpiry)
    ) {
      throw new Error("A delegated permission cannot outlast your own access.");
    }
  }
  if (expiresAt !== null && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())) {
    throw new Error("Permission expiration must be a future date.");
  }
  if (!database) {
    throw new Error("Permission storage is unavailable.");
  }
  if (guildId !== null) {
    database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(guildId);
  }

  const auditDetails = JSON.stringify({ permission, effect, targetType, expiresAt });
  database.transaction(() => {
    const existing = database
      .prepare(
        `SELECT id FROM permission_grants
         WHERE guild_id IS ? AND target_type = ? AND target_id = ? AND permission = ?`,
      )
      .get(guildId, targetType, targetId, permission);
    if (existing) {
      database
        .prepare(
          "UPDATE permission_grants SET effect = ?, granted_by = ?, expires_at = ?, created_at = CURRENT_TIMESTAMP WHERE id = ?",
        )
        .run(effect, author.id, expiresAt, existing.id);
    } else {
      database
        .prepare(
          "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, effect, granted_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(guildId, targetType, targetId, permission, effect, author.id, expiresAt);
    }
    database
      .prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
      )
      .run(guildId, author.id, "permission_granted", targetId, auditDetails);
  })();
}

export async function revokePermissionGrant({
  database,
  actorContext,
  guildId,
  targetType,
  targetId,
  permission,
}) {
  const { author } = actorContext.message;
  const isOwner = author.id === actorContext.ownerId;
  if (!["user", "role"].includes(targetType) || !/^\d{15,20}$/.test(targetId)) {
    throw new Error("Permission targets must be a user or role snowflake.");
  }
  if (!/^[a-z][a-z0-9:_-]{0,63}$/.test(permission)) {
    throw new Error("That permission is invalid.");
  }
  if (permission === "authority:owner" || permission === "authority:bot_owner") {
    throw new Error("The actual Bot Owner cannot be modified.");
  }
  if (targetType === "user" && targetId === actorContext.ownerId) {
    throw new Error("The actual Bot Owner's authority is protected.");
  }
  const row = database
    .prepare(
      `SELECT id, granted_by FROM permission_grants
       WHERE guild_id IS ? AND target_type = ? AND target_id = ? AND permission = ?`,
    )
    .get(guildId, targetType, targetId, permission);
  if (!row) {
    return false;
  }
  const isGrantor = row.granted_by === author.id;
  if (!isOwner) {
    if (guildId === null) {
      if (targetType !== "user" || !actorContext.message.guild) {
        throw new Error("Global assignments are limited to users and require a verified server context.");
      }
    } else if (guildId !== actorContext.message.guild?.id) {
      throw new Error("You may only manage permissions in your current server.");
    }
  }
  const mayManageServerPermission =
    !isOwner &&
    guildId !== null &&
    guildId === actorContext.message.guild?.id &&
    (await hasPermission("server:manage", actorContext)) &&
    (permission === "server:manage" ||
      permission === "authority:trusted_user" ||
      permission.startsWith("moderation:"));
  const mayManageModeratorPermission =
    !isOwner &&
    guildId !== null &&
    guildId === actorContext.message.guild?.id &&
    (await hasPermission("authority:manage_moderator_permissions", actorContext)) &&
    (permission === "server:manage" ||
      permission === "authority:trusted_user" ||
      permission.startsWith("moderation:"));
  if (
    !isOwner &&
    !mayManageServerPermission &&
    !mayManageModeratorPermission &&
    !isGrantor &&
    !(await hasPermission(
      permission === "authority:extra_owner"
        ? "authority:manage_extra_owner"
        : permission === "authority:bot_admin"
          ? "authority:manage_bot_admin"
          : permission,
      actorContext,
    ))
  ) {
    throw new Error("You may only revoke permissions you already have.");
  }
  database.transaction(() => {
    database.prepare("DELETE FROM permission_grants WHERE id = ?").run(row.id);
    database
      .prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        guildId,
        author.id,
        "permission_revoked",
        targetId,
        JSON.stringify({ permission, targetType }),
      );
  })();
  return true;
}
