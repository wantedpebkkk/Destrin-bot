import { EmbedBuilder } from "discord.js";
import { hasPermission, isCommandAuthorized } from "./permissions.js";

const COLOR = 0x151b2b;
const ERROR_COLOR = 0x9b3d58;
const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;
const MAX_TEMPBAN_MS = 365 * 24 * 60 * 60 * 1000;
const SNOWFLAKE = /^\d{15,20}$/;

function embed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description);
}

async function reply(message, title, description, color = COLOR) {
  return message.reply({ embeds: [embed(title, description, color)] });
}

function withErrors(handler) {
  return async (message, context, args, command) => {
    try {
      await handler(message, context, args, command ?? context.command);
    } catch (error) {
      await reply(
        message,
        "Moderation action failed",
        error?.publicMessage ??
          (error?.name === "Error" && error.message
            ? error.message.slice(0, 300)
            : "Discord could not complete that action. Check my permissions, the target hierarchy, and the command arguments."),
        ERROR_COLOR,
      );
    }
  };
}

function requireGuild(message) {
  if (!message.guild) {
    throw new Error("This command requires a server.");
  }
}

function parsedTarget(message, value) {
  const mentioned = message.mentions?.users?.first?.();
  const match = value?.match(/^<@!?(\d{15,20})>$/);
  const id = (mentioned && value === mentioned.toString() ? mentioned.id : null) ??
    match?.[1] ??
    (SNOWFLAKE.test(value ?? "") ? value : null);
  if (!id) {
    throw new Error("Mention a valid user or provide a user ID.");
  }
  return id;
}

function parseDuration(value, maxMs) {
  const match = value?.match(/^(\d{1,6})(s|m|h|d|w)$/i);
  if (!match) {
    throw new Error("Provide a duration such as 30m, 4h, or 7d.");
  }
  const factors = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const durationMs = Number(match[1]) * factors[match[2].toLowerCase()];
  if (durationMs < 60_000 || durationMs > maxMs) {
    throw new Error("That duration is outside the supported range.");
  }
  return durationMs;
}

function formatSqliteTimestamp(timestamp) {
  return timestamp.toISOString().slice(0, 19).replace("T", " ");
}

function makeReason(args, start = 1) {
  const reason = args.slice(start).join(" ").trim() || "No reason provided";
  if (reason.length > 450) {
    throw new Error("Reasons must be 450 characters or fewer.");
  }
  return reason;
}

function actorContext(message, context) {
  return { message, ownerId: context.ownerId, database: context.database };
}

async function recheck(command, message, context, args) {
  if (!(await isCommandAuthorized(command, { ...actorContext(message, context), message }, args))) {
    throw new Error("Your moderation permission changed before the action completed.");
  }
}

async function getTargetMember(message, targetId) {
  return message.guild.members.fetch(targetId).catch(() => null);
}

async function assertHierarchy(message, targetMember, context) {
  if (!targetMember) {
    throw new Error("That user is not a member of this server.");
  }
  if (
    targetMember.id === message.guild.ownerId ||
    targetMember.id === context.ownerId ||
    targetMember.id === message.client?.user?.id
  ) {
    throw new Error("That protected account cannot be moderated.");
  }
  if (targetMember.id === message.author.id) {
    throw new Error("You cannot moderate yourself.");
  }
  const actor = await message.guild.members.fetch(message.author.id).catch(() => null);
  const bot = await message.guild.members.fetchMe().catch(() => null);
  if (!actor || !bot) {
    throw new Error("I could not verify member and bot role hierarchy.");
  }
  const actorIsOwner = message.author.id === message.guild.ownerId || message.author.id === context.ownerId;
  if (!actorIsOwner && targetMember.roles.highest.comparePositionTo(actor.roles.highest) >= 0) {
    throw new Error("You cannot moderate a member whose highest role is at or above yours.");
  }
  if (targetMember.roles.highest.comparePositionTo(bot.roles.highest) >= 0) {
    throw new Error("My highest role must be above the target's highest role.");
  }
}

function ensureGuildRow(database, guildId) {
  database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(guildId);
}

function createCase(database, message, { targetId, action, reason, durationMs = null, expiresAt = null }) {
  ensureGuildRow(database, message.guild.id);
  return database.transaction(() => {
    const result = database
      .prepare(
        `INSERT INTO moderation_cases
         (guild_id, target_id, moderator_id, action, reason, duration_ms, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(message.guild.id, targetId, message.author.id, action, reason, durationMs, expiresAt);
    const caseId = Number(result.lastInsertRowid);
    database
      .prepare(
        "INSERT INTO moderation_actions (guild_id, moderator_id, target_id, action, reason) VALUES (?, ?, ?, ?, ?)",
      )
      .run(message.guild.id, message.author.id, targetId, action, reason);
    database
      .prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        message.guild.id,
        message.author.id,
        `moderation_${action}`,
        targetId,
        JSON.stringify({ caseId, reason, durationMs, expiresAt }),
      );
    if (expiresAt) {
      database
        .prepare(
          "INSERT INTO temporary_moderation (case_id, guild_id, target_id, action, expires_at, punishment_reason) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          caseId,
          message.guild.id,
          targetId,
          action === "tempban" ? "ban" : "timeout",
          expiresAt,
          reason,
        );
    }
    return caseId;
  })();
}

async function notifyTarget(client, targetId, guildName, action, reason, duration, caseId) {
  try {
    const user = await client.users.fetch(targetId);
    await user.send({
      embeds: [
        embed(
          `Moderation notice: ${action}`,
          [
            `Server: ${guildName}`,
            `Action: ${action}`,
            `Reason: ${reason}`,
            duration ? `Duration: ${duration}` : null,
            `Case: #${caseId}`,
          ]
            .filter(Boolean)
            .join("\n"),
        ),
      ],
    });
    return true;
  } catch {
    return false;
  }
}

async function finishPunishment(message, context, {
  targetId,
  action,
  reason,
  durationMs = null,
  expiresAt = null,
  existingCaseId = null,
}) {
  const caseId = existingCaseId ?? createCase(context.database, message, {
    targetId,
    action,
    reason,
    durationMs,
    expiresAt,
  });
  const duration = durationMs ? `${Math.ceil(durationMs / 60_000)} minutes` : null;
  const dmSent = await notifyTarget(
    context.client,
    targetId,
    message.guild.name,
    action,
    reason,
    duration,
    caseId,
  );
  await reply(
    message,
    `${action} completed`,
    `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`,
  );
}

function parseTargetAndReason(message, args, start = 0) {
  const targetId = parsedTarget(message, args[start]);
  return { targetId, reason: makeReason(args, start + 1) };
}

function command(name, aliases, permission, description, execute, cooldownMs = 2_000) {
  return {
    name,
    aliases,
    category: "Moderation",
    description,
    usage: `${name} ...`,
    examples: [`${name} @member reason`],
    requiredPermissions: name === "report" ? [] : [permission],
    authorize: name === "report"
      ? async (context, args) => {
          const subcommand = args[0]?.toLowerCase();
          return !["view", "resolve", "reject"].includes(subcommand) ||
            hasPermission("moderation:reports", context);
        }
      : undefined,
    cooldownMs,
    scope: "guild",
    availability: "available",
    execute,
  };
}

function targetAction(action, method, { aliases = [], canHackban = false, duration = false } = {}) {
  const permission = action.includes("kick") ? "moderation:kick" :
    action.includes("timeout") || action.includes("mute") ? "moderation:timeout" : "moderation:ban";
  return command(action, aliases, permission, `${action} a server member.`, withErrors(async (message, context, args, definition) => {
    requireGuild(message);
    const targetId = parsedTarget(message, args[0]);
    if (method === "softban" && !args.includes("--confirm")) {
      throw new Error("Add --confirm to proceed with a softban.");
    }
    let durationMs = null;
    let reasonIndex = 1;
    if (duration) {
      durationMs = parseDuration(args[1], action === "tempban" ? MAX_TEMPBAN_MS : MAX_TIMEOUT_MS);
      reasonIndex = 2;
    }
    const reason = makeReason(
      method === "softban" ? args.filter((value) => value !== "--confirm") : args,
      reasonIndex,
    );
    const member = await getTargetMember(message, targetId);
    if (!member && !canHackban) {
      throw new Error("That user is not a member of this server.");
    }
    if (member) {
      await assertHierarchy(message, member, context);
    }
    await recheck(definition, message, context, args);
    const expiresAt = durationMs ? formatSqliteTimestamp(new Date(Date.now() + durationMs)) : null;
    if (method === "kick") {
      await member.kick(reason);
    } else if (method === "ban") {
      await message.guild.members.ban(targetId, { reason });
    } else if (method === "tempban") {
      await message.guild.members.ban(targetId, { reason });
    } else if (method === "softban") {
      await message.guild.members.ban(targetId, { reason, deleteMessageSeconds: 86_400 });
      const partialCaseId = createCase(context.database, message, {
        targetId,
        action,
        reason,
      });
      try {
        await recheck(definition, message, context, args);
        await message.guild.members.unban(targetId, `Softban complete: ${reason}`);
      } catch {
        const dmSent = await notifyTarget(context.client, targetId, message.guild.name, action, reason, null, partialCaseId);
        await reply(
          message,
          "Softban partially completed",
          `The ban succeeded, but Discord did not confirm the unban. Case: #${partialCaseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`,
          ERROR_COLOR,
        );
        return;
      }
      await finishPunishment(message, context, { targetId, action, reason, existingCaseId: partialCaseId });
      return;
    } else if (method === "timeout") {
      await member.timeout(durationMs, reason);
    } else if (method === "unban") {
      await message.guild.members.unban(targetId, reason);
    } else if (method === "untimeout") {
      if (!member) {
        throw new Error("That user is not a member of this server.");
      }
      await member.timeout(null, reason);
    }
    await finishPunishment(message, context, {
      targetId,
      action,
      reason,
      durationMs,
      expiresAt,
    });
  }));
}

function addListCommands() {
  return [
    command("warn", ["w"], "moderation:warn", "Issue a persistent warning.", withErrors(async (message, context, args, definition) => {
      const { targetId, reason } = parseTargetAndReason(message, args);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      await recheck(definition, message, context, args);
      await finishPunishment(message, context, { targetId, action: "warn", reason });
    })),
    command("warnings", [], "moderation:warn", "List a member's active warnings.", withErrors(async (message, context, args) => {
      const targetId = parsedTarget(message, args[0]);
      const rows = context.database
        .prepare("SELECT case_id, reason, created_at FROM moderation_cases WHERE guild_id = ? AND target_id = ? AND action = 'warn' AND status = 'active' ORDER BY case_id DESC LIMIT 10")
        .all(message.guild.id, targetId);
      await reply(message, `Warnings for ${targetId}`, rows.length
        ? rows.map((row) => `#${row.case_id} · ${row.created_at} · ${row.reason}`).join("\n")
        : "No active warnings.");
    })),
    command("clearwarnings", [], "moderation:warn", "Clear active warnings for a member.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      const reason = makeReason(args, 1);
      await recheck(definition, message, context, args);
      const result = context.database
        .prepare("UPDATE moderation_cases SET status = 'revoked' WHERE guild_id = ? AND target_id = ? AND action = 'warn' AND status = 'active'")
        .run(message.guild.id, targetId);
      const caseId = createCase(context.database, message, { targetId, action: "clearwarnings", reason });
      await reply(message, "Warnings cleared", `Removed ${result.changes} active warning(s). Case: #${caseId}`);
    })),
  ];
}

function purgeCommand(name = "purge", aliases = []) {
  return command(name, aliases, "moderation:purge", "Delete recent channel messages.", withErrors(async (message, context, args, definition) => {
    const kind = name === "purgebots" ? "bots" : ["links", "attachments", "bots"].includes(args[0]?.toLowerCase()) ? args[0].toLowerCase() : "all";
    const countArg = name === "purgebots" || kind === "all" ? args[0] : args[1];
    const count = Number(countArg);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw new Error("Provide a message count from 1 to 100.");
    }
    await recheck(definition, message, context, args);
    const fetched = await message.channel.messages.fetch({ limit: Math.min(count * 3, 100) });
    const matching = [...fetched.values()].filter((item) => {
      if (kind === "bots") return item.author.bot;
      if (kind === "links") return /https?:\/\/\S+/i.test(item.content);
      if (kind === "attachments") return item.attachments.size > 0;
      return true;
    }).slice(0, count);
    if (!matching.length) {
      throw new Error("No matching messages were found.");
    }
    const deleted = await message.channel.bulkDelete(matching, true);
    const caseId = createCase(context.database, message, {
      targetId: message.channel.id,
      action: `purge_${kind}`,
      reason: `Deleted ${deleted.size} messages`,
    });
    await reply(message, "Purge completed", `Deleted ${deleted.size} message(s). Case: #${caseId}`);
  }, 4_000));
}

function channelPermissionCommand(name, permissionKey, value) {
  return command(name, [], "moderation:channels", `${name} this channel.`, withErrors(async (message, context, args, definition) => {
    await recheck(definition, message, context, args);
    await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, {
      [permissionKey]: value,
    });
    const caseId = createCase(context.database, message, {
      targetId: message.channel.id,
      action: name,
      reason: makeReason(args),
    });
    await reply(message, `${name} completed`, `Case: #${caseId}`);
  }));
}

function basicManagementCommands() {
  return [
    command("slowmode", [], "moderation:channels", "Set this channel's slowmode.", withErrors(async (message, context, args, definition) => {
      const seconds = Number(args[0]);
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21_600) {
        throw new Error("Slowmode must be a whole number from 0 to 21600 seconds.");
      }
      await recheck(definition, message, context, args);
      await message.channel.setRateLimitPerUser(seconds, makeReason(args, 1));
      const caseId = createCase(context.database, message, {
        targetId: message.channel.id,
        action: "slowmode",
        reason: `Set to ${seconds}s. ${makeReason(args, 1)}`,
      });
      await reply(message, "Slowmode updated", `Set to ${seconds} seconds. Case: #${caseId}`);
    })),
    channelPermissionCommand("lock", "SendMessages", false),
    channelPermissionCommand("unlock", "SendMessages", null),
    channelPermissionCommand("hide", "ViewChannel", false),
    channelPermissionCommand("unhide", "ViewChannel", null),
    command("nick", [], "moderation:nicknames", "Set a member's nickname.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      const nickname = args.slice(1).join(" ").trim();
      if (!nickname || nickname.length > 32) throw new Error("Provide a nickname of 1–32 characters.");
      await recheck(definition, message, context, args);
      await member.setNickname(nickname, `Changed by moderator`);
      const caseId = createCase(context.database, message, { targetId, action: "nick", reason: nickname });
      const dmSent = await notifyTarget(context.client, targetId, message.guild.name, "nick", nickname, null, caseId);
      await reply(message, "Nickname updated", `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`);
    })),
    command("resetnick", [], "moderation:nicknames", "Reset a member's nickname.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      await recheck(definition, message, context, args);
      await member.setNickname(null, "Nickname reset by moderator");
      const reason = makeReason(args, 1);
      const caseId = createCase(context.database, message, { targetId, action: "resetnick", reason });
      const dmSent = await notifyTarget(context.client, targetId, message.guild.name, "resetnick", reason, null, caseId);
      await reply(message, "Nickname reset", `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`);
    })),
    command("role", [], "moderation:roles", "Add or remove a role, or inspect a role.", withErrors(async (message, context, args, definition) => {
      const subcommand = args[0]?.toLowerCase();
      if (subcommand === "info") {
        const roleId = args[1]?.match(/^<@&(\d{15,20})>$/)?.[1] ?? args[1];
        const role = await message.guild.roles.fetch(roleId);
        await reply(message, `Role: ${role.name}`, `ID: ${role.id}\nMembers: ${role.members.size}\nPosition: ${role.position}`);
        return;
      }
      if (!["add", "remove"].includes(subcommand)) throw new Error("Usage: role add|remove @member @role");
      const targetId = parsedTarget(message, args[1]);
      const roleId = args[2]?.match(/^<@&(\d{15,20})>$/)?.[1] ?? args[2];
      if (!SNOWFLAKE.test(roleId ?? "")) throw new Error("Mention a valid role.");
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      const role = await message.guild.roles.fetch(roleId).catch(() => null);
      const bot = await message.guild.members.fetchMe();
      if (!role || role.position >= bot.roles.highest.position) throw new Error("That role is not below my highest role.");
      const actor = await message.guild.members.fetch(message.author.id);
      if (message.author.id !== message.guild.ownerId && message.author.id !== context.ownerId && role.position >= actor.roles.highest.position) {
        throw new Error("That role is at or above your highest role.");
      }
      await recheck(definition, message, context, args);
      const reason = `${role.name}. ${makeReason(args, 3)}`;
      await member.roles[subcommand](role, reason);
      const caseId = createCase(context.database, message, { targetId, action: `role_${subcommand}`, reason });
      const dmSent = await notifyTarget(context.client, targetId, message.guild.name, `role ${subcommand}`, reason, null, caseId);
      await reply(message, `Role ${subcommand} completed`, `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`);
    })),
  ];
}

function massBanKickCommand(name) {
  const action = name === "massban" ? "ban" : "kick";
  const permission = `moderation:${action}`;
  return command(name, [], permission, `${name} up to five explicitly listed members.`, withErrors(async (message, context, args, definition) => {
    if (!args.includes("--confirm")) throw new Error(`Add --confirm to proceed with ${name}.`);
    const reasonIndex = args.indexOf("--reason");
    if (reasonIndex < 0 || !args[reasonIndex + 1]) throw new Error("Provide an explicit --reason.");
    const identifiers = args.slice(0, reasonIndex).filter((value) => value !== "--confirm");
    const ids = identifiers.map((value) => parsedTarget(message, value));
    if (!ids.length || ids.length > 5 || new Set(ids).size !== ids.length) {
      throw new Error("Provide between one and five distinct targets.");
    }
    const reason = makeReason(args, reasonIndex + 1);
    await recheck(definition, message, context, args);
    let succeeded = 0;
    let dmDelivered = 0;
    let dmFailed = 0;
    for (const targetId of ids) {
      try {
        await recheck(definition, message, context, args);
        const member = await getTargetMember(message, targetId);
        if (member) await assertHierarchy(message, member, context);
        if (action === "ban") {
          await message.guild.members.ban(targetId, { reason });
        } else {
          if (!member) continue;
          await member.kick(reason);
        }
        const caseId = createCase(context.database, message, { targetId, action: name, reason });
        if (await notifyTarget(context.client, targetId, message.guild.name, name, reason, null, caseId)) {
          dmDelivered += 1;
        } else {
          dmFailed += 1;
        }
        succeeded += 1;
      } catch {
        continue;
      }
    }
    await reply(message, `${name} completed`, `${succeeded} of ${ids.length} target(s) were successfully processed.\nDM delivery: ${dmDelivered} delivered, ${dmFailed} failed.`);
  }, 8_000));
}

function massRoleCommand() {
  return command("massrole", [], "moderation:roles", "Apply or remove a role for confirmed members.", withErrors(async (message, context, args, definition) => {
    const sub = args[0]?.toLowerCase();
    if (!["add", "remove", "bots", "humans"].includes(sub)) {
      throw new Error("Usage: massrole add|remove @role @member... --confirm, or massrole bots|humans @role --confirm.");
    }
    if (!args.includes("--confirm")) throw new Error("Add --confirm to proceed with a mass role change.");
    const roleId = args[1]?.match(/^<@&(\d{15,20})>$/)?.[1] ?? args[1];
    if (!SNOWFLAKE.test(roleId ?? "")) throw new Error("Mention a valid role.");
    const targetRole = await message.guild.roles.fetch(roleId).catch(() => null);
    const bot = await message.guild.members.fetchMe();
    const actor = await message.guild.members.fetch(message.author.id);
    if (!targetRole || targetRole.position >= bot.roles.highest.position) throw new Error("That role is not below my highest role.");
    if (message.author.id !== message.guild.ownerId && message.author.id !== context.ownerId && targetRole.position >= actor.roles.highest.position) {
      throw new Error("That role is at or above your highest role.");
    }
    const isGroup = sub === "bots" || sub === "humans";
    let targets;
    if (isGroup) {
      const currentMembers = await message.guild.members.fetch();
      targets = [...currentMembers.values()]
        .filter((member) => sub === "bots" ? member.user.bot : !member.user.bot);
    } else {
      const reasonIndex = args.indexOf("--reason");
      const targetArgs = args.slice(2, reasonIndex < 0 ? undefined : reasonIndex)
        .filter((value) => value !== "--confirm");
      targets = targetArgs.map((value) => getTargetMember(message, parsedTarget(message, value)));
      targets = await Promise.all(targets);
      targets = targets.filter(Boolean);
    }
    if (!targets.length || targets.length > 20) throw new Error("Select between one and twenty current members; narrow the bot/human group if needed.");
    const reason = args.includes("--reason") ? makeReason(args, args.indexOf("--reason") + 1) : "Mass role change";
    await recheck(definition, message, context, args);
    let succeeded = 0;
    let dmDelivered = 0;
    let dmFailed = 0;
    for (const member of targets) {
      try {
        await recheck(definition, message, context, args);
        await assertHierarchy(message, member, context);
        await member.roles[sub === "remove" ? "remove" : "add"](targetRole, reason);
        const caseId = createCase(context.database, message, {
          targetId: member.id,
          action: `massrole_${sub}`,
          reason: targetRole.name,
        });
        if (await notifyTarget(context.client, member.id, message.guild.name, `massrole ${sub}`, targetRole.name, null, caseId)) {
          dmDelivered += 1;
        } else {
          dmFailed += 1;
        }
        succeeded += 1;
      } catch {
        continue;
      }
    }
    await reply(message, "Mass role change completed", `${succeeded} of ${targets.length} target(s) were successfully processed.\nDM delivery: ${dmDelivered} delivered, ${dmFailed} failed.`);
  }, 8_000));
}

function channelLockAllCommand(name, sendPermission) {
  return command(name, [], "moderation:channels", `${name} all text channels after explicit confirmation.`, withErrors(async (message, context, args, definition) => {
    if (!args.includes("--confirm")) throw new Error(`Add --confirm to proceed with ${name}.`);
    const allChannels = await message.guild.channels.fetch();
    const channels = [...allChannels.values()]
      .filter((channel) => channel.isTextBased() && channel.permissionOverwrites);
    if (channels.length > 25) throw new Error("This server has more than 25 text channels; use per-channel lock/unlock instead.");
    await recheck(definition, message, context, args);
    let succeeded = 0;
    for (const channel of channels) {
      try {
        await recheck(definition, message, context, args);
        await channel.permissionOverwrites.edit(message.guild.roles.everyone, { SendMessages: sendPermission });
        createCase(context.database, message, {
          targetId: channel.id,
          action: name,
          reason: "Bulk channel permission update",
        });
        succeeded += 1;
      } catch {
        continue;
      }
    }
    await reply(message, `${name} completed`, `Updated ${succeeded} of ${channels.length} text channels.`);
  }, 8_000));
}

function voiceCommands() {
  const actions = [
    ["vcmute", ["vcm", "voicemute"], "setMute", true],
    ["vcunmute", ["vcum", "vunmute", "voiceunmute"], "setMute", false],
    ["deafen", [], "setDeaf", true],
    ["undeafen", [], "setDeaf", false],
  ];
  return [
    ...actions.map(([name, aliases, method, value]) => command(name, aliases, "moderation:voice", `${name} a member in voice.`, withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      if (!member.voice.channel) throw new Error("That member is not in a voice channel.");
      await recheck(definition, message, context, args);
      await member.voice[method](value, makeReason(args, 1));
      const reason = makeReason(args, 1);
      const caseId = createCase(context.database, message, { targetId, action: name, reason });
      const dmSent = await notifyTarget(context.client, targetId, message.guild.name, name, reason, null, caseId);
      await reply(message, `${name} completed`, `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`);
    }))),
    command("voicekick", ["vck", "disconnect"], "moderation:voice", "Disconnect a member from voice.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      if (!member.voice.channel) throw new Error("That member is not in a voice channel.");
      await recheck(definition, message, context, args);
      await member.voice.disconnect(makeReason(args, 1));
      const reason = makeReason(args, 1);
      const caseId = createCase(context.database, message, { targetId, action: "voicekick", reason });
      const dmSent = await notifyTarget(context.client, targetId, message.guild.name, "voicekick", reason, null, caseId);
      await reply(message, "voicekick completed", `Case: #${caseId}\nDM: ${dmSent ? "delivered" : "could not be delivered"}`);
    })),
    command("move", [], "moderation:voice", "Move a member to a voice channel.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const channelId = args[1]?.match(/^<#(\d{15,20})>$/)?.[1] ?? args[1];
      const channel = message.guild.channels.cache.get(channelId);
      const member = await getTargetMember(message, targetId);
      await assertHierarchy(message, member, context);
      if (!channel || !channel.isVoiceBased()) throw new Error("Choose a valid voice channel.");
      await recheck(definition, message, context, args);
      await member.voice.setChannel(channel, makeReason(args, 2));
      const caseId = createCase(context.database, message, { targetId, action: "voice_move", reason: `Moved to ${channel.name}` });
      await reply(message, "Member moved", `Case: #${caseId}`);
    })),
  ];
}

function caseCommands() {
  const casePermission = "moderation:cases";
  const list = command("cases", ["activecases", "modlogs"], casePermission, "List moderation cases.", withErrors(async (message, context, args) => {
    const targetId = args[0] ? parsedTarget(message, args[0]) : null;
    const rows = context.database
      .prepare(`SELECT case_id, target_id, moderator_id, action, reason, created_at, status
        FROM moderation_cases WHERE guild_id = ? AND status != 'deleted'
        ${targetId ? "AND target_id = ?" : ""}
        ORDER BY case_id DESC LIMIT 15`)
      .all(...(targetId ? [message.guild.id, targetId] : [message.guild.id]));
    await reply(message, "Moderation cases", rows.length
      ? rows.map((row) => `#${row.case_id} · ${row.action} · target ${row.target_id} · ${row.status} · ${row.reason}`).join("\n")
      : "No cases found.");
  }));
  const one = command("case", [], casePermission, "View, edit, revoke, or delete a case.", withErrors(async (message, context, args, definition) => {
    const sub = args[0]?.toLowerCase();
    const caseId = Number(sub === "view" || sub === "edit" || sub === "reason" || sub === "revoke" || sub === "delete" ? args[1] : args[0]);
    if (!Number.isSafeInteger(caseId) || caseId < 1) throw new Error("Provide a valid case number.");
    const row = context.database.prepare("SELECT * FROM moderation_cases WHERE guild_id = ? AND case_id = ?").get(message.guild.id, caseId);
    if (!row) throw new Error("That case was not found in this server.");
    if (sub === "edit" || sub === "reason") {
      const reasonIndex = 2;
      const reason = makeReason(args, reasonIndex);
      await recheck(definition, message, context, args);
      context.database.transaction(() => {
        context.database.prepare("UPDATE moderation_cases SET reason = ? WHERE case_id = ?").run(reason, caseId);
        context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
          .run(message.guild.id, message.author.id, "moderation_case_edited", row.target_id, JSON.stringify({ caseId, reason }));
      })();
      await reply(message, `Case #${caseId} updated`, reason);
      return;
    }
    if (sub === "delete") {
      await recheck(definition, message, context, args);
      context.database.transaction(() => {
        context.database.prepare("UPDATE moderation_cases SET status = 'deleted' WHERE guild_id = ? AND case_id = ?").run(message.guild.id, caseId);
        context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
          .run(message.guild.id, message.author.id, "moderation_case_deleted", row.target_id, JSON.stringify({ caseId }));
      })();
      await reply(message, `Case #${caseId} deleted`, "The case is hidden from normal listings; its audit trail is retained.");
      return;
    }
    if (sub === "revoke") {
      await recheck(definition, message, context, args);
      const revokePermission =
        row.action === "ban" || row.action === "tempban"
          ? "moderation:ban"
          : ["timeout", "mute", "tempmute"].includes(row.action)
            ? "moderation:timeout"
            : row.action === "warn"
              ? "moderation:warn"
            : null;
      if (
        revokePermission &&
        !(await hasPermission(revokePermission, actorContext(message, context)))
      ) {
        throw new Error(`You also need ${revokePermission} to revoke this case.`);
      }
      if (row.action === "ban" || row.action === "tempban") {
        await message.guild.members.unban(row.target_id, `Revoked by case #${caseId}`);
      } else if (row.action === "timeout" || row.action === "mute" || row.action === "tempmute") {
        const member = await getTargetMember(message, row.target_id);
        if (!member) throw new Error("The member must be in the server to revoke their timeout.");
        await assertHierarchy(message, member, context);
        await member.timeout(null, `Revoked by case #${caseId}`);
      } else if (row.action !== "warn") {
        throw new Error("This case has no reversible Discord action.");
      }
      context.database.transaction(() => {
        context.database.prepare("UPDATE moderation_cases SET status = 'revoked' WHERE case_id = ?").run(caseId);
        context.database.prepare("UPDATE temporary_moderation SET status = 'completed' WHERE case_id = ? AND status IN ('pending', 'processing')").run(caseId);
        context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
          .run(message.guild.id, message.author.id, "moderation_case_revoked", row.target_id, JSON.stringify({ caseId }));
      })();
      await reply(message, `Case #${caseId} revoked`, "The supported punishment was reversed.");
      return;
    }
    await reply(message, `Case #${caseId}`, `Action: ${row.action}\nTarget: ${row.target_id}\nModerator: ${row.moderator_id}\nReason: ${row.reason}\nCreated: ${row.created_at}\nStatus: ${row.status}`);
  }));
  const history = command("history", ["modhistory"], casePermission, "View a member's moderation history.", withErrors(async (message, context, args) => {
    const targetId = parsedTarget(message, args[0]);
    const rows = context.database.prepare("SELECT case_id, action, reason, created_at, status FROM moderation_cases WHERE guild_id = ? AND target_id = ? ORDER BY case_id DESC LIMIT 20").all(message.guild.id, targetId);
    await reply(message, `History for ${targetId}`, rows.length
      ? rows.map((row) => `#${row.case_id} · ${row.action} · ${row.status} · ${row.created_at} · ${row.reason}`).join("\n")
      : "No moderation history.");
  }));
  const stats = command("modstats", [], casePermission, "Show moderation activity totals.", withErrors(async (message, context) => {
    const rows = context.database.prepare("SELECT action, COUNT(*) AS count FROM moderation_cases WHERE guild_id = ? GROUP BY action ORDER BY count DESC LIMIT 12").all(message.guild.id);
    await reply(message, "Moderation statistics", rows.length ? rows.map((row) => `${row.action}: ${row.count}`).join("\n") : "No moderation activity yet.");
  }));
  const top = command("topmods", [], casePermission, "Show moderators by case count.", withErrors(async (message, context) => {
    const rows = context.database.prepare("SELECT moderator_id, COUNT(*) AS count FROM moderation_cases WHERE guild_id = ? GROUP BY moderator_id ORDER BY count DESC LIMIT 10").all(message.guild.id);
    await reply(message, "Top moderators", rows.length ? rows.map((row, index) => `${index + 1}. ${row.moderator_id}: ${row.count}`).join("\n") : "No moderation activity yet.");
  }));
  const reasonCommand = command("reason", [], casePermission, "Update a case reason.", withErrors(async (message, context, args, definition) => {
    const caseId = Number(args[0]);
    const reason = makeReason(args, 1);
    if (!Number.isSafeInteger(caseId) || caseId < 1) throw new Error("Provide a valid case number.");
    const row = context.database.prepare("SELECT target_id FROM moderation_cases WHERE guild_id = ? AND case_id = ?").get(message.guild.id, caseId);
    if (!row) throw new Error("That case was not found in this server.");
    await recheck(definition, message, context, args);
    context.database.transaction(() => {
      context.database.prepare("UPDATE moderation_cases SET reason = ? WHERE guild_id = ? AND case_id = ?").run(reason, message.guild.id, caseId);
      context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
        .run(message.guild.id, message.author.id, "moderation_case_reason_updated", row.target_id, JSON.stringify({ caseId, reason }));
    })();
    await reply(message, `Case #${caseId} reason updated`, reason);
  }));
  return [list, one, history, stats, top, reasonCommand];
}

function reportAndNoteCommands() {
  return [
    command("report", [], "moderation:reports", "Submit or manage a member report.", withErrors(async (message, context, args, definition) => {
      const sub = args[0]?.toLowerCase();
      const firstArgumentIsTarget =
        /^<@!?\d{15,20}>$/.test(args[0] ?? "") || SNOWFLAKE.test(args[0] ?? "");
      const secondArgumentIsTarget =
        /^<@!?\d{15,20}>$/.test(args[1] ?? "") || SNOWFLAKE.test(args[1] ?? "");
      if (!sub || sub === "submit" || firstArgumentIsTarget) {
        const targetIndex = sub === "submit"
          ? secondArgumentIsTarget ? 1 : -1
          : firstArgumentIsTarget ? 0 : -1;
        const targetId = targetIndex >= 0 ? parsedTarget(message, args[targetIndex]) : null;
        const details = makeReason(args, targetIndex >= 0 ? targetIndex + 1 : sub === "submit" ? 1 : 0);
        if (details === "No reason provided") throw new Error("Describe the report.");
        ensureGuildRow(context.database, message.guild.id);
        const result = context.database.prepare("INSERT INTO moderation_reports (guild_id, reporter_id, target_id, details) VALUES (?, ?, ?, ?)").run(message.guild.id, message.author.id, targetId, details);
        await reply(message, "Report submitted", `Report #${result.lastInsertRowid} was recorded for moderators.`);
        return;
      }
      const reportId = Number(args[1]);
      if (!Number.isSafeInteger(reportId)) throw new Error("Provide a report number.");
      const report = context.database.prepare("SELECT * FROM moderation_reports WHERE guild_id = ? AND report_id = ?").get(message.guild.id, reportId);
      if (!report) throw new Error("Report not found.");
      if (sub === "view") {
        await reply(message, `Report #${reportId}`, `Reporter: ${report.reporter_id}\nTarget: ${report.target_id ?? "Not specified"}\nStatus: ${report.status}\nDetails: ${report.details}`);
        return;
      }
      if (!["resolve", "reject"].includes(sub)) throw new Error("Use report, report view, report resolve, or report reject.");
      await recheck(definition, message, context, args);
      context.database.transaction(() => {
        context.database.prepare("UPDATE moderation_reports SET status = ?, resolved_by = ?, resolution = ?, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ? AND report_id = ?")
          .run(sub === "resolve" ? "resolved" : "rejected", message.author.id, makeReason(args, 2), message.guild.id, reportId);
        context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
          .run(message.guild.id, message.author.id, `report_${sub}`, report.target_id, JSON.stringify({ reportId }));
      })();
      await reply(message, `Report #${reportId} ${sub === "resolve" ? "resolved" : "rejected"}`, "The report status was updated.");
    })),
    command("reports", [], "moderation:reports", "List open member reports.", withErrors(async (message, context) => {
      const rows = context.database.prepare("SELECT report_id, reporter_id, target_id, details, created_at FROM moderation_reports WHERE guild_id = ? AND status = 'open' ORDER BY report_id DESC LIMIT 15").all(message.guild.id);
      await reply(message, "Open reports", rows.length
        ? rows.map((row) => `#${row.report_id} · reporter ${row.reporter_id} · target ${row.target_id ?? "unspecified"} · ${row.details}`).join("\n")
        : "No open reports.");
    })),
    command("note", ["modnote"], "moderation:cases", "Add a private moderator note to a member record.", withErrors(async (message, context, args, definition) => {
      const targetId = parsedTarget(message, args[0]);
      const note = makeReason(args, 1);
      if (note === "No reason provided") throw new Error("Provide note text.");
      await recheck(definition, message, context, args);
      context.database.transaction(() => {
        context.database.prepare("INSERT INTO moderation_notes (guild_id, target_id, moderator_id, note) VALUES (?, ?, ?, ?)")
          .run(message.guild.id, targetId, message.author.id, note);
        context.database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
          .run(message.guild.id, message.author.id, "moderation_note_added", targetId, JSON.stringify({ note }));
      })();
      await reply(message, "Moderator note added", `Note recorded for ${targetId}.`);
    })),
    command("notes", ["modnotes"], "moderation:cases", "List moderator notes for a member.", withErrors(async (message, context, args) => {
      const targetId = parsedTarget(message, args[0]);
      const rows = context.database.prepare("SELECT note_id, moderator_id, note, created_at FROM moderation_notes WHERE guild_id = ? AND target_id = ? ORDER BY note_id DESC LIMIT 20").all(message.guild.id, targetId);
      await reply(message, `Notes for ${targetId}`, rows.length
        ? rows.map((row) => `#${row.note_id} · ${row.created_at} · ${row.moderator_id}: ${row.note}`).join("\n")
        : "No moderator notes.");
    })),
  ];
}

export function createModerationCommands() {
  return [
    targetAction("kick", "kick"),
    targetAction("ban", "ban"),
    targetAction("unban", "unban", { canHackban: true }),
    targetAction("hackban", "ban", { canHackban: true }),
    targetAction("unhackban", "unban", { canHackban: true }),
    targetAction("softban", "softban"),
    targetAction("tempban", "tempban", { duration: true }),
    targetAction("timeout", "timeout", { duration: true }),
    targetAction("tempmute", "timeout", { duration: true }),
    targetAction("mute", "timeout", { duration: true }),
    targetAction("untimeout", "untimeout", { canHackban: true }),
    targetAction("unmute", "untimeout", { canHackban: true }),
    ...addListCommands(),
    massBanKickCommand("massban"),
    massBanKickCommand("masskick"),
    purgeCommand("purge", ["p"]),
    purgeCommand("purgebots", ["pb"]),
    ...basicManagementCommands(),
    channelLockAllCommand("lockall", false),
    channelLockAllCommand("unlockall", null),
    massRoleCommand(),
    ...voiceCommands(),
    ...caseCommands(),
    ...reportAndNoteCommands(),
  ];
}

export function startModerationExpiryWorker(client, database, { intervalMs = 15_000 } = {}) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const due = database.prepare(`SELECT t.case_id, t.guild_id, t.target_id, t.action, t.status, t.attempt_count, t.punishment_reason, c.expires_at
        FROM temporary_moderation t JOIN moderation_cases c ON c.case_id = t.case_id
        WHERE (t.status = 'pending' AND t.expires_at <= CURRENT_TIMESTAMP
          AND (t.retry_after IS NULL OR t.retry_after <= CURRENT_TIMESTAMP))
          OR t.status = 'processing'
        ORDER BY t.expires_at LIMIT 50`).all();
      for (const item of due) {
        if (item.status === "pending") {
          const claimed = database.prepare("UPDATE temporary_moderation SET status = 'processing' WHERE case_id = ? AND status = 'pending'").run(item.case_id);
          if (!claimed.changes) continue;
        }
        try {
          const guild = client.guilds.cache.get(item.guild_id) ?? await client.guilds.fetch(item.guild_id);
          if (item.action === "ban") {
            let existingBan;
            try {
              existingBan = await guild.bans.fetch(item.target_id);
            } catch (error) {
              if (error?.code !== 10026) throw error;
              existingBan = null;
            }
            if (existingBan && existingBan.reason === item.punishment_reason) {
              await guild.members.unban(item.target_id, `Temporary ban expired (case #${item.case_id})`);
            } else if (existingBan) {
              throw new Error("The current ban reason no longer matches this temporary ban.");
            }
          } else {
            let member;
            try {
              member = await guild.members.fetch(item.target_id);
            } catch (error) {
              if (error?.code !== 10007) throw error;
            }
            if (member) {
              const timeoutExpiresAt = member.communicationDisabledUntilTimestamp;
              const scheduledExpiration = Date.parse(item.expires_at.replace(" ", "T") + "Z");
              if (
                timeoutExpiresAt &&
                timeoutExpiresAt > Date.now() &&
                timeoutExpiresAt <= scheduledExpiration + 5_000
              ) {
                await member.timeout(null, `Temporary timeout expired (case #${item.case_id})`);
              }
            }
          }
          database.transaction(() => {
            database.prepare("UPDATE temporary_moderation SET status = 'completed' WHERE case_id = ? AND status = 'processing'").run(item.case_id);
            database.prepare("UPDATE moderation_cases SET status = 'expired' WHERE case_id = ? AND status = 'active'").run(item.case_id);
            database.prepare("INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)")
              .run(item.guild_id, client.user.id, "moderation_expired", item.target_id, JSON.stringify({ caseId: item.case_id }));
          })();
        } catch (error) {
          const attempts = item.attempt_count + 1;
          const retryAfter = formatSqliteTimestamp(
            new Date(Date.now() + Math.min(300_000, 15_000 * (2 ** item.attempt_count))),
          );
          database.prepare(`UPDATE temporary_moderation
            SET status = ?, attempt_count = ?, retry_after = ?, last_error = ?
            WHERE case_id = ? AND status = 'processing'`)
            .run(
              attempts >= 5 ? "failed" : "pending",
              attempts,
              retryAfter,
              String(error?.code ?? error?.message ?? "Discord API error").slice(0, 300),
              item.case_id,
            );
        }
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref?.();
  void run();
  return () => clearInterval(timer);
}
