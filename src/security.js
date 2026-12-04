import { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { hasPermission, isCommandAuthorized } from "./permissions.js";
import { sendGuildLog } from "./logging.js";

const COLOR = 0x151b2b;
const ERROR_COLOR = 0x9b3d58;
const SECURITY_MODULES = {
  anti_ban: { enabled: true, threshold: 1, windowSeconds: 60 },
  anti_kick: { enabled: true, threshold: 1, windowSeconds: 60 },
  anti_channel_delete: { enabled: true, threshold: 2, windowSeconds: 60 },
  anti_channel_create: { enabled: false, threshold: 5, windowSeconds: 60 },
  anti_role_delete: { enabled: true, threshold: 2, windowSeconds: 60 },
  anti_role_create: { enabled: false, threshold: 5, windowSeconds: 60 },
  anti_webhook_abuse: { enabled: true, threshold: 3, windowSeconds: 60 },
  anti_bot_abuse: { enabled: true, threshold: 2, windowSeconds: 60 },
  anti_admin_permission_abuse: { enabled: true, threshold: 1, windowSeconds: 60 },
  anti_permission_changes: { enabled: true, threshold: 3, windowSeconds: 60 },
  anti_raid: { enabled: true, threshold: 8, windowSeconds: 30 },
  anti_spam: { enabled: true, threshold: 6, windowSeconds: 10 },
  anti_mass_mention: { enabled: true, threshold: 5, windowSeconds: 30 },
  anti_invite_spam: { enabled: true, threshold: 3, windowSeconds: 30 },
  suspicious_links: { enabled: true, threshold: 2, windowSeconds: 30 },
  alt_account_risk: { enabled: true, threshold: 1, windowSeconds: 60 },
};
const EVENT_AUDIT_MAP = {
  GuildBanAdd: { module: "anti_ban", auditType: AuditLogEvent.MemberBanAdd, target: (event) => event.user?.id },
  GuildMemberRemove: { module: "anti_kick", auditType: AuditLogEvent.MemberKick, target: (event) => event.id },
  GuildMemberUpdate: { module: "anti_permission_changes", auditType: AuditLogEvent.MemberRoleUpdate, target: (event) => event.id },
  ChannelDelete: { module: "anti_channel_delete", auditType: AuditLogEvent.ChannelDelete, target: (event) => event.id },
  ChannelCreate: { module: "anti_channel_create", auditType: AuditLogEvent.ChannelCreate, target: (event) => event.id },
  RoleDelete: { module: "anti_role_delete", auditType: AuditLogEvent.RoleDelete, target: (event) => event.id },
  RoleCreate: { module: "anti_role_create", auditType: AuditLogEvent.RoleCreate, target: (event) => event.id },
  GuildRoleUpdate: { module: "anti_permission_changes", auditType: AuditLogEvent.RoleUpdate, target: (event) => event.id },
  ChannelOverwriteCreate: { module: "anti_permission_changes", target: (event) => event.id },
  ChannelOverwriteUpdate: { module: "anti_permission_changes", target: (event) => event.id },
  ChannelOverwriteDelete: { module: "anti_permission_changes", target: (event) => event.id },
  WebhooksUpdate: { module: "anti_webhook_abuse", auditType: AuditLogEvent.WebhookCreate, target: () => null },
};
const SNOWFLAKE = /^\d{15,20}$/;

function defaultConfig() {
  return Object.fromEntries(Object.entries(SECURITY_MODULES).map(([name, value]) => [name, { ...value }]));
}

function loadSecuritySettings(database, guildId) {
  const row = database.prepare(
    "SELECT enabled, config_json FROM security_settings WHERE guild_id = ?",
  ).get(guildId);
  if (!row) return { enabled: false, modules: defaultConfig() };
  let stored;
  try {
    stored = JSON.parse(row.config_json);
  } catch {
    stored = {};
  }
  const modules = defaultConfig();
  for (const [name, defaults] of Object.entries(modules)) {
    const config = stored?.[name];
    if (!config || typeof config !== "object") continue;
    modules[name].enabled = config.enabled === true;
    if (Number.isInteger(config.threshold) && config.threshold >= 1 && config.threshold <= 100) {
      modules[name].threshold = config.threshold;
    }
    if (Number.isInteger(config.windowSeconds) && config.windowSeconds >= 1 && config.windowSeconds <= 3_600) {
      modules[name].windowSeconds = config.windowSeconds;
    }
  }
  return { enabled: row.enabled === 1, modules };
}

function saveSettings(database, guildId, actorId, settings) {
  database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(guildId);
  database.prepare(
    `INSERT INTO security_settings (guild_id, enabled, config_json, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled,
       config_json = excluded.config_json, updated_by = excluded.updated_by,
       updated_at = CURRENT_TIMESTAMP`,
  ).run(guildId, settings.enabled ? 1 : 0, JSON.stringify(settings.modules), actorId);
}

function commandEmbed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description.slice(0, 4_000));
}

function audit(database, message, action, targetId, details) {
  database.prepare(
    "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
  ).run(message.guild.id, message.author.id, action, targetId ?? null, JSON.stringify(details));
}

function parseUserId(message, raw) {
  const mentioned = message.mentions?.users?.first?.();
  const id = (mentioned && (!raw || raw === mentioned.toString()) ? mentioned.id : null) ??
    raw?.match(/^<?@!?(\d{15,20})>?$/)?.[1];
  return id && SNOWFLAKE.test(id) ? id : null;
}

function isWhitelisted(database, guildId, userId) {
  return Boolean(database.prepare(
    "SELECT 1 FROM security_whitelist WHERE guild_id = ? AND user_id = ?",
  ).get(guildId, userId));
}

function persistSecurityEvent(database, {
  eventId,
  guildId,
  eventType,
  targetId = null,
  actorId = null,
  attribution = "unknown",
  outcome = "alert_only",
  details = {},
}) {
  return database.prepare(
    `INSERT OR IGNORE INTO security_events
     (event_id, guild_id, event_type, target_id, actor_id, attribution, outcome, details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(eventId),
    guildId,
    eventType,
    targetId,
    actorId,
    attribution,
    outcome,
    JSON.stringify(details),
  ).changes > 0;
}

async function sendSecurityAlert(client, guildId, eventId, eventType, targetId, actorId, details) {
  const actor = actorId ? `<@${actorId}>` : "Unknown (not reliably attributable)";
  const target = targetId
    ? details.targetType === "channel" ? `<#${targetId}>` : `<@${targetId}>`
    : "Unknown";
  const description = `Event: **${eventType}**\nActor: ${actor}\nTarget: ${target}\nResponse: alert only; no automatic punishment was taken.`;
  return sendGuildLog(client, guildId, "security", {
    sourceId: `security:${eventId}`,
    title: "Destrin Security Alert",
    description,
    fields: Object.entries(details).slice(0, 8).map(([name, value]) => ({
      name: name.slice(0, 256),
      value: String(value).slice(0, 1_000) || "—",
    })),
    color: 0x9b3d58,
  });
}

async function logSecurityAction(client, guildId, sourceId, title, description) {
  try {
    await sendGuildLog(client, guildId, "security", {
      sourceId: `security-action:${sourceId}`,
      title,
      description,
    });
  } catch (error) {
    console.error("Could not deliver security action log:", error);
  }
}

async function correlateAuditEntryMatch(guild, descriptor, event, {
  delayMs = 1_500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = Date.now,
  eventTimestamp,
} = {}) {
  if (!descriptor.auditType || !descriptor.targetId) return null;
  await sleep(delayMs);
  try {
    const logs = await guild.fetchAuditLogs({ type: descriptor.auditType, limit: 6 });
    const eventTime = eventTimestamp ?? clock();
    const matches = [...logs.entries.values()].filter((entry) => {
      const target = entry.target?.id ?? entry.targetId;
      const created = entry.createdTimestamp ?? entry.createdAt?.getTime?.();
      return target === descriptor.targetId &&
        entry.executor?.id &&
        Number.isFinite(created) &&
        Math.abs(created - eventTime) <= 10_000;
    });
    if (matches.length !== 1) return null;
    return {
      actorId: matches[0].executor.id,
      entryId: matches[0].id ?? null,
    };
  } catch {
    return null;
  }
}

export async function correlateAuditEntry(guild, descriptor, event, options = {}) {
  const match = await correlateAuditEntryMatch(guild, descriptor, event, options);
  return match?.actorId ?? null;
}

function securityRateCount(database, guildId, moduleName, actorId, since) {
  return database.prepare(
    `SELECT COUNT(*) AS count FROM security_events
     WHERE guild_id = ? AND event_type = ? AND actor_id = ? AND created_at >= ?`,
  ).get(guildId, moduleName, actorId, new Date(since).toISOString().slice(0, 19).replace("T", " ")).count;
}

function claimThresholdAlert(database, {
  guildId,
  moduleName,
  actorId,
  eventTimestamp,
  windowSeconds,
  targetId,
  details,
}) {
  const bucket = Math.floor(eventTimestamp / (windowSeconds * 1_000));
  const eventId = `threshold:${moduleName}:${actorId ?? "unknown"}:${bucket}`;
  return persistSecurityEvent(database, {
    eventId,
    guildId,
    eventType: `${moduleName}_threshold_alert`,
    targetId,
    actorId,
    attribution: actorId ? "confirmed" : "unknown",
    outcome: "alerted",
    details: { ...details, windowSeconds },
  }) ? eventId : null;
}

export async function handleSecurityAuditEvent(eventName, event, client, database, options = {}) {
  let map = EVENT_AUDIT_MAP[eventName];
  if (!map || !event.guild) return { status: "ignored" };
  const gainsAdminAccess = (permissions) =>
    permissions?.has?.(PermissionFlagsBits.Administrator) ||
    permissions?.has?.(PermissionFlagsBits.ManageGuild);
  if (eventName === "GuildRoleUpdate" &&
      gainsAdminAccess(event.permissions) &&
      !gainsAdminAccess(options.previous?.permissions)) {
    map = { ...map, module: "anti_admin_permission_abuse" };
  }
  if (eventName === "GuildMemberUpdate" && options.previous?.roles?.cache && event.roles?.cache) {
    const previousRoleIds = new Set(options.previous.roles.cache.keys());
    const gainedAdminRole = [...event.roles.cache.keys()].some((roleId) => {
      if (previousRoleIds.has(roleId)) return false;
      return gainsAdminAccess(event.guild.roles.cache.get(roleId)?.permissions);
    });
    if (gainedAdminRole) map = { ...map, module: "anti_admin_permission_abuse" };
  }
  const settings = loadSecuritySettings(database, event.guild.id);
  if (!settings.enabled || !settings.modules[map.module]?.enabled) return { status: "disabled" };
  const descriptor = { ...map, targetId: map.target(event) };
  const eventTimestamp = options.eventTimestamp ?? Date.now();
  const auditMatch = Object.hasOwn(options, "actorId")
    ? { actorId: options.actorId, entryId: null }
    : await correlateAuditEntryMatch(event.guild, descriptor, event, { ...options, eventTimestamp });
  const actorId = auditMatch?.actorId ?? null;
  const eventTimeBucket = Math.floor(eventTimestamp / 5_000);
  const fingerprint = options.eventFingerprint ??
    (eventName === "GuildRoleUpdate" && options.previous
      ? `${options.previous.permissions?.bitfield ?? "?"}-${event.permissions?.bitfield ?? "?"}`
      : eventName === "GuildMemberUpdate" && options.previous
        ? `${[...options.previous.roles.cache.keys()].join(",")}-${[...event.roles.cache.keys()].join(",")}`
        : eventName.startsWith("ChannelOverwrite")
          ? options.eventFingerprint
          : null);
  const eventId = auditMatch?.entryId
    ? `${eventName}:audit:${auditMatch.entryId}`
    : ["ChannelCreate", "ChannelDelete", "RoleCreate", "RoleDelete"].includes(eventName)
      ? event.id
      : `${eventName}:${descriptor.targetId ?? event.channelId ?? event.id ?? "unknown"}:${fingerprint ?? eventTimeBucket}`;
  const unattributedMemberLeave = eventName === "GuildMemberRemove" && !actorId;
  if (!persistSecurityEvent(database, {
    eventId,
    guildId: event.guild.id,
    eventType: unattributedMemberLeave ? "member_remove_unattributed" : map.module,
    targetId: descriptor.targetId,
    actorId,
    attribution: actorId ? "confirmed" : "unknown",
    details: {
      gatewayEvent: eventName,
      ...(eventName.startsWith("ChannelOverwrite") ? { affectedChannelId: event.id } : {}),
    },
  })) return { status: "duplicate" };

  if (unattributedMemberLeave) return { status: "unattributed_observation" };
  if (actorId && isWhitelisted(database, event.guild.id, actorId)) {
    return { status: "whitelisted", actorId };
  }
  if (actorId) {
    const threshold = settings.modules[map.module].threshold;
    const windowSeconds = settings.modules[map.module].windowSeconds;
    const count = securityRateCount(
      database,
      event.guild.id,
      map.module,
      actorId,
      eventTimestamp - windowSeconds * 1_000,
    );
    if (count < threshold) return { status: "below_threshold", actorId };
    const alertId = claimThresholdAlert(database, {
      guildId: event.guild.id,
      moduleName: map.module,
      actorId,
      eventTimestamp,
      windowSeconds,
      targetId: descriptor.targetId,
      details: { gatewayEvent: eventName, threshold, count },
    });
    if (!alertId) return { status: "threshold_already_alerted", actorId };
    await sendSecurityAlert(client, event.guild.id, alertId, map.module, descriptor.targetId, actorId, {
      gatewayEvent: eventName,
      attribution: "confirmed",
      threshold,
      count,
      ...(eventName.startsWith("ChannelOverwrite") ? { targetType: "channel" } : {}),
    });
    return { status: "alerted", actorId };
  }
  await sendSecurityAlert(client, event.guild.id, eventId, map.module, descriptor.targetId, actorId, {
    gatewayEvent: eventName,
    attribution: actorId ? "confirmed" : "unknown",
    auditLog: actorId ? "matched uniquely by target and time" : "missing, delayed, or ambiguous",
    ...(eventName.startsWith("ChannelOverwrite") ? { targetType: "channel" } : {}),
  });
  return { status: "alerted", actorId: actorId ?? null };
}

export async function handleSecurityMessage(message, client, database, { clock = Date.now } = {}) {
  if (!message.guild || message.author?.bot) return { status: "ignored" };
  const settings = loadSecuritySettings(database, message.guild.id);
  if (!settings.enabled) return { status: "disabled" };
  const content = String(message.content ?? "");
  const lower = content.toLowerCase();
  const detectors = [];
  let spamEventId = null;
  let spamEventInserted = false;
  if (settings.modules.anti_spam.enabled) {
    spamEventId = `${message.id}:anti_spam`;
    spamEventInserted = persistSecurityEvent(database, {
      eventId: spamEventId,
      guildId: message.guild.id,
      eventType: "anti_spam",
      targetId: message.author.id,
      actorId: message.author.id,
      attribution: "confirmed",
      details: { channelId: message.channel.id },
    });
    if (spamEventInserted) {
      const count = database.prepare(
        `SELECT COUNT(*) AS count FROM security_events
         WHERE guild_id = ? AND event_type = 'anti_spam' AND actor_id = ? AND created_at >= datetime('now', ?)`,
      ).get(
        message.guild.id,
        message.author.id,
        `-${settings.modules.anti_spam.windowSeconds} seconds`,
      ).count;
      if (count >= settings.modules.anti_spam.threshold) detectors.push("anti_spam");
    }
  }
  const mentionCount = (content.match(/<@!?\d{15,20}>|<@&\d{15,20}>|@everyone|@here/g) ?? []).length;
  if (settings.modules.anti_mass_mention.enabled && mentionCount >= settings.modules.anti_mass_mention.threshold) {
    detectors.push("anti_mass_mention");
  }
  if (settings.modules.anti_invite_spam.enabled &&
      (content.match(/(?:discord\.gg|discord(?:app)?\.com\/invite)\//gi) ?? []).length >= settings.modules.anti_invite_spam.threshold) {
    detectors.push("anti_invite_spam");
  }
  if (settings.modules.suspicious_links.enabled &&
      (lower.match(/https?:\/\/(?:\d{1,3}\.){3}\d{1,3}|https?:\/\/[^/\s]*xn--|https?:\/\/(?:bit\.ly|tinyurl\.com|t\.co)\//g) ?? []).length >= settings.modules.suspicious_links.threshold) {
    detectors.push("suspicious_links");
  }
  const alerts = [];
  for (const moduleName of detectors) {
    const eventId = `${message.id}:${moduleName}`;
    if (eventId !== spamEventId && !persistSecurityEvent(database, {
      eventId,
      guildId: message.guild.id,
      eventType: moduleName,
      targetId: message.author.id,
      actorId: message.author.id,
      attribution: "confirmed",
      details: { channelId: message.channel.id },
    })) continue;
    if (eventId === spamEventId && !spamEventInserted) continue;
    if (!isWhitelisted(database, message.guild.id, message.author.id)) {
      const eventTimestamp = clock();
      const moduleSettings = settings.modules[moduleName];
      const count = moduleName === "anti_spam"
        ? securityRateCount(
          database,
          message.guild.id,
          moduleName,
          message.author.id,
          eventTimestamp - moduleSettings.windowSeconds * 1_000,
        )
        : 1;
      if (moduleName === "anti_spam" && count < moduleSettings.threshold) continue;
      const alertId = claimThresholdAlert(database, {
        guildId: message.guild.id,
        moduleName,
        actorId: message.author.id,
        eventTimestamp,
        windowSeconds: moduleSettings.windowSeconds,
        targetId: message.author.id,
        details: { channelId: message.channel.id, count },
      });
      if (alertId) {
        await sendSecurityAlert(client, message.guild.id, alertId, moduleName, message.author.id, message.author.id, {
          channelId: message.channel.id,
          threshold: moduleSettings.threshold,
          response: "alert only",
        });
        alerts.push(moduleName);
      }
    }
  }
  return { status: alerts.length ? "alerted" : "recorded", alerts };
}

async function memberHierarchyCheck(message, targetId) {
  const target = await message.guild.members.fetch(targetId).catch(() => null);
  if (!target) throw new Error("That member could not be found in this server.");
  if (target.id === message.guild.ownerId) throw new Error("The server owner is protected.");
  const actor = message.member;
  const bot = message.guild.members.me;
  if (actor?.id !== message.guild.ownerId && actor?.roles?.highest?.comparePositionTo?.(target.roles.highest) <= 0) {
    throw new Error("Your highest role must be above the target member.");
  }
  if (bot?.roles?.highest?.comparePositionTo?.(target.roles.highest) <= 0) {
    throw new Error("The bot's highest role must be above the target member.");
  }
  if (!target.moderatable) throw new Error("The bot cannot moderate that member.");
  return target;
}

async function quarantineCommand(message, context, args, release = false) {
  const targetId = parseUserId(message, args[0]);
  if (!targetId) throw new Error(`Mention a member: ?${release ? "unquarantine" : "quarantine"} @user.`);
  const target = await memberHierarchyCheck(message, targetId);
  const active = context.database.prepare(
    "SELECT expires_at, previous_timeout FROM security_quarantines WHERE guild_id = ? AND user_id = ?",
  ).get(message.guild.id, targetId);
  if (release && !active) throw new Error("That member is not in Destrin quarantine.");
  const timestamp = Date.now();
  context.database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(message.guild.id);
  if (release) {
    const currentUntil = target.communicationDisabledUntilTimestamp;
    const expected = Date.parse(active.expires_at.replace(" ", "T") + "Z");
    if (currentUntil && Math.abs(currentUntil - expected) < 10_000) {
      const previousUntil = active.previous_timeout ? Number(active.previous_timeout) : null;
      await target.timeout(
        previousUntil && previousUntil > Date.now() ? previousUntil - Date.now() : null,
        "Destrin quarantine released",
      );
    }
    context.database.transaction(() => {
      context.database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(message.guild.id);
      context.database.prepare(
        "DELETE FROM security_quarantines WHERE guild_id = ? AND user_id = ?",
      ).run(message.guild.id, targetId);
      context.database.prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
      ).run(message.guild.id, message.author.id, "security_unquarantined", targetId, JSON.stringify({ previousTimeout: active.previous_timeout }));
    }).immediate();
    await logSecurityAction(message.client, message.guild.id, message.id, "Quarantine Released", `Quarantine for <@${targetId}> was released by <@${message.author.id}>.`);
    await message.reply(`Quarantine released for <@${targetId}>.`);
    return;
  }
  if (active) throw new Error("That member is already quarantined.");
  const previousTimeout = target.communicationDisabledUntilTimestamp &&
    target.communicationDisabledUntilTimestamp > timestamp
    ? String(target.communicationDisabledUntilTimestamp)
    : null;
  const expiresAt = new Date(timestamp + 28 * 24 * 60 * 60 * 1_000).toISOString().slice(0, 19).replace("T", " ");
  context.database.transaction(() => {
      context.database.prepare(
        `INSERT INTO security_quarantines (guild_id, user_id, quarantined_by, previous_timeout, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(message.guild.id, targetId, message.author.id, previousTimeout, expiresAt);
      context.database.prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
      ).run(message.guild.id, message.author.id, "security_quarantine_requested", targetId, JSON.stringify({ expiresAt }));
    }).immediate();
  try {
    await target.timeout(28 * 24 * 60 * 60 * 1_000, "Destrin security quarantine");
  } catch (error) {
    await logSecurityAction(message.client, message.guild.id, `${message.id}:failed`, "Quarantine Outcome Uncertain", `The quarantine request for <@${targetId}> failed or had an uncertain outcome. A recovery record was retained; do not retry before checking the member timeout.`);
    throw new Error(`Discord did not confirm the quarantine request. A recovery record was retained; inspect the member timeout and use \`unquarantine\` if recovery is needed. ${error.message}`);
  }
  context.database.prepare(
    "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
  ).run(message.guild.id, message.author.id, "security_quarantined", targetId, JSON.stringify({ expiresAt }));
  await logSecurityAction(message.client, message.guild.id, message.id, "Member Quarantined", `<@${targetId}> was quarantined by <@${message.author.id}>.`);
  await message.reply(`Quarantined <@${targetId}> with a 28-day Discord timeout. Use \`unquarantine @user\` to restore their prior timeout state.`);
}

function everyoneOverwriteValue(overwrite, permissionName) {
  if (!overwrite) return null;
  if (overwrite.deny.has(permissionName)) return false;
  if (overwrite.allow.has(permissionName)) return true;
  return null;
}

async function lockdownCommand(message, context, release = false) {
  const existing = context.database.prepare(
    "SELECT channel_state FROM security_lockdowns WHERE guild_id = ?",
  ).get(message.guild.id);
  if (release && !existing) throw new Error("This server has no active Destrin lockdown.");
  if (!release && existing) throw new Error("A Destrin lockdown is already active.");
  const channels = [...message.guild.channels.cache.values()].filter((channel) =>
    channel.isTextBased?.() && channel.permissionOverwrites?.edit,
  ).slice(0, 200);
  if (!channels.length) throw new Error("No eligible text channels were found.");
  const everyoneId = message.guild.roles.everyone.id;
  if (!release) {
    const states = [];
    for (const channel of channels) {
      const overwrite = channel.permissionOverwrites.cache.get(everyoneId);
      states.push({
        id: channel.id,
        sendMessages: everyoneOverwriteValue(overwrite, PermissionFlagsBits.SendMessages),
        addReactions: everyoneOverwriteValue(overwrite, PermissionFlagsBits.AddReactions),
        sendMessagesInThreads: everyoneOverwriteValue(overwrite, PermissionFlagsBits.SendMessagesInThreads),
      });
    }
    context.database.transaction(() => {
      context.database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(message.guild.id);
      context.database.prepare(
        "INSERT INTO security_lockdowns (guild_id, channel_state, locked_by) VALUES (?, ?, ?)",
      ).run(message.guild.id, JSON.stringify(states), message.author.id);
    }).immediate();
    const changed = [];
    try {
      for (const channel of channels) {
        await channel.permissionOverwrites.edit(message.guild.roles.everyone, {
          SendMessages: false,
          AddReactions: false,
          SendMessagesInThreads: false,
        }, { reason: `Destrin emergency lockdown by ${message.author.id}` });
        changed.push(channel);
      }
    } catch (error) {
      let rollbackFailed = false;
      for (const channel of changed.reverse()) {
        const state = states.find((item) => item.id === channel.id);
        try {
          await channel.permissionOverwrites.edit(message.guild.roles.everyone, {
            SendMessages: state.sendMessages,
            AddReactions: state.addReactions,
            SendMessagesInThreads: state.sendMessagesInThreads,
          });
        } catch {
          rollbackFailed = true;
        }
      }
      context.database.prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, details) VALUES (?, ?, ?, ?)",
      ).run(message.guild.id, message.author.id, "security_lockdown_failed", JSON.stringify({
        channelsChanged: changed.length,
        rollbackFailed,
        error: String(error.message).slice(0, 250),
      }));
      await logSecurityAction(message.client, message.guild.id, `${message.id}:failed`, "Lockdown Failed", `Lockdown requested by <@${message.author.id}> failed. Saved channel state was retained for recovery.`);
      throw new Error(`Lockdown failed; saved state was retained so \`unlockdown\` can safely restore channel permissions${rollbackFailed ? " (some rollback operations also failed)" : ""}: ${error.message}`);
    }
    context.database.transaction(() => {
      context.database.prepare(
        "INSERT INTO audit_log (guild_id, actor_id, action, details) VALUES (?, ?, ?, ?)",
      ).run(message.guild.id, message.author.id, "security_lockdown_started", JSON.stringify({ channels: changed.length }));
    }).immediate();
    await logSecurityAction(message.client, message.guild.id, message.id, "Emergency Lockdown Enabled", `Emergency lockdown was enabled by <@${message.author.id}> across ${changed.length} channels.`);
    await message.reply(`Emergency lockdown enabled across ${changed.length} channels.`);
    return;
  }
  const states = JSON.parse(existing.channel_state);
  const restored = [];
  for (const state of states) {
    const channel = await message.guild.channels.fetch(state.id).catch(() => null);
    if (!channel?.permissionOverwrites?.edit) continue;
    await channel.permissionOverwrites.edit(message.guild.roles.everyone, {
      SendMessages: state.sendMessages,
      AddReactions: state.addReactions,
      ...(Object.hasOwn(state, "sendMessagesInThreads")
        ? { SendMessagesInThreads: state.sendMessagesInThreads }
        : {}),
    }, { reason: `Destrin emergency lockdown released by ${message.author.id}` });
    restored.push(state.id);
  }
  context.database.transaction(() => {
    context.database.prepare("DELETE FROM security_lockdowns WHERE guild_id = ?").run(message.guild.id);
    context.database.prepare(
      "INSERT INTO audit_log (guild_id, actor_id, action, details) VALUES (?, ?, ?, ?)",
    ).run(message.guild.id, message.author.id, "security_lockdown_released", JSON.stringify({ channels: restored.length }));
  }).immediate();
  await logSecurityAction(message.client, message.guild.id, message.id, "Emergency Lockdown Released", `Emergency lockdown was released by <@${message.author.id}>; restored ${restored.length} available channels.`);
  await message.reply(`Emergency lockdown released; restored saved permissions in ${restored.length} available channels.`);
}

async function executeSecurity(message, context, args) {
  const [operation, moduleName, setting, value] = args;
  const settings = loadSecuritySettings(context.database, message.guild.id);
  const op = operation?.toLowerCase();
  if (!op || op === "status") {
    const lines = Object.entries(settings.modules).map(([name, module]) =>
      `• **${name}** ${module.enabled ? "on" : "off"} · threshold ${module.threshold}/${module.windowSeconds}s`,
    );
    await message.reply({
      embeds: [commandEmbed(
        `Server Security — ${settings.enabled ? "Enabled" : "Disabled"}`,
        `Response mode: **alert-only** for automated detections; no actor is assumed without a unique audit-log match.\n${lines.join("\n")}`,
      )],
    });
    return;
  }
  if (op === "enable" || op === "disable") {
    settings.enabled = op === "enable";
    saveSettings(context.database, message.guild.id, message.author.id, settings);
    audit(context.database, message, `security_${op}`, null, {});
    await logSecurityAction(context.client, message.guild.id, message.id, "Security Configuration Changed", `Server security detection was ${op}d by <@${message.author.id}>.`);
    await message.reply(`Server security detection is now ${op}d.`);
    return;
  }
  if (op === "config") {
    const module = settings.modules[moduleName?.toLowerCase()];
    if (!module) throw new Error(`Choose a security module: ${Object.keys(settings.modules).join(", ")}.`);
    const normalized = setting?.toLowerCase();
    if (normalized === "enabled" && ["true", "false"].includes(value?.toLowerCase())) {
      module.enabled = value.toLowerCase() === "true";
    } else if (normalized === "threshold") {
      const threshold = Number(value);
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
        throw new Error("Threshold must be a whole number from 1 to 100.");
      }
      module.threshold = threshold;
    } else if (normalized === "window") {
      const seconds = Number(value);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3_600) {
        throw new Error("Window must be a whole number from 1 to 3600 seconds.");
      }
      module.windowSeconds = seconds;
    } else {
      throw new Error("Use `security config <module> enabled true|false|threshold <1-100>|window <1-3600>`.");
    }
    saveSettings(context.database, message.guild.id, message.author.id, settings);
    audit(context.database, message, "security_config_updated", null, { module: moduleName, setting, value });
    await logSecurityAction(context.client, message.guild.id, message.id, "Security Module Configured", `<@${message.author.id}> updated **${moduleName}.${normalized}**.`);
    await message.reply(`Saved security setting **${moduleName}.${normalized}**.`);
    return;
  }
  if (op === "whitelist") {
    const [action, rawId] = [moduleName?.toLowerCase(), setting];
    if (action === "list") {
      const users = context.database.prepare(
        "SELECT user_id, added_by, created_at FROM security_whitelist WHERE guild_id = ? ORDER BY created_at DESC LIMIT 50",
      ).all(message.guild.id);
      await message.reply(users.length
        ? users.map(({ user_id }) => `• <@${user_id}> (\`${user_id}\`)`).join("\n")
        : "Security whitelist is empty.");
      return;
    }
    const targetId = parseUserId(message, rawId);
    if (!["add", "remove"].includes(action) || !targetId) {
      throw new Error("Use `security whitelist add|remove @user` or `security whitelist list`.");
    }
    const user = await message.client.users.fetch(targetId).catch(() => null);
    if (!user) throw new Error("That user could not be found.");
    if (targetId === message.guild.ownerId) throw new Error("The server owner is already protected.");
    if (action === "add") {
      context.database.prepare(
        "INSERT OR IGNORE INTO security_whitelist (guild_id, user_id, added_by) VALUES (?, ?, ?)",
      ).run(message.guild.id, targetId, message.author.id);
    } else {
      context.database.prepare(
        "DELETE FROM security_whitelist WHERE guild_id = ? AND user_id = ?",
      ).run(message.guild.id, targetId);
    }
    audit(context.database, message, `security_whitelist_${action}`, targetId, {});
    await logSecurityAction(context.client, message.guild.id, message.id, "Security Whitelist Changed", `<@${targetId}> was ${action === "add" ? "added to" : "removed from"} the whitelist by <@${message.author.id}>.`);
    await message.reply(`<@${targetId}> ${action === "add" ? "added to" : "removed from"} the security whitelist.`);
    return;
  }
  throw new Error("Use `security status|enable|disable|config|whitelist`.");
}

async function securityLogs(message, context, args) {
  const page = Number(args[0] ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 40) throw new Error("Choose a page from 1 to 40.");
  const rows = context.database.prepare(
    `SELECT event_type, target_id, actor_id, attribution, outcome, details, created_at
     FROM security_events WHERE guild_id = ? ORDER BY created_at DESC LIMIT 20 OFFSET ?`,
  ).all(message.guild.id, (page - 1) * 20);
  await message.reply(rows.length
    ? rows.map((row) =>
      `• **${row.event_type}** · ${row.attribution === "confirmed" ? `<@${row.actor_id}>` : "unknown actor"} → ${row.target_id ? `<@${row.target_id}>` : "—"} · ${row.outcome} · ${row.created_at}`,
    ).join("\n")
    : `No security events on page ${page}.`);
}

function protectedCommand(name, execute, { aliases = [], description = name, usage = name } = {}) {
  return {
    name,
    aliases,
    category: "Server Management",
    description,
    usage,
    example: usage,
    requiredPermissions: ["server:manage"],
    scope: "guild",
    cooldownMs: 1_000,
    async execute(message, context, args) {
      try {
        if (!(await hasPermission("server:manage", { message, ...context }))) {
          await message.reply("You are not authorized to change server security.");
          return;
        }
        await execute(message, context, args);
      } catch (error) {
        await message.reply({
          embeds: [commandEmbed("Security Error", String(error?.message ?? "Security action failed.").slice(0, 300), ERROR_COLOR)],
        });
      }
    },
    authorize: async (context) => isCommandAuthorized(
      { requiredPermissions: ["server:manage"], scope: "guild" },
      context,
    ),
  };
}

export function createSecurityCommands() {
  return [
    protectedCommand("security", executeSecurity, {
      aliases: ["antinuke", "antiraid"],
      description: "Configure alert-only server security detection and whitelists.",
      usage: "security <status|enable|disable|config|whitelist>",
    }),
    protectedCommand("whitelist", (message, context, args) =>
      executeSecurity(message, context, ["whitelist", ...args]), {
      description: "Manage the server-security actor whitelist.",
      usage: "whitelist <add|remove|list> [@user]",
    }),
    protectedCommand("quarantine", (message, context, args) => quarantineCommand(message, context, args), {
      description: "Apply a reversible Discord timeout quarantine to a member.",
      usage: "quarantine @user",
    }),
    protectedCommand("unquarantine", (message, context, args) => quarantineCommand(message, context, args, true), {
      description: "Release a Destrin quarantine and restore the prior timeout.",
      usage: "unquarantine @user",
    }),
    protectedCommand("securitylogs", securityLogs, {
      description: "Review recent persistent server-security events.",
      usage: "securitylogs [page]",
    }),
    protectedCommand("securitytest", async (message, context, args) => {
      const moduleName = args[0]?.toLowerCase();
      if (!SECURITY_MODULES[moduleName]) throw new Error(`Choose a module: ${Object.keys(SECURITY_MODULES).join(", ")}.`);
      const eventId = `test:${message.id}:${moduleName}`;
      const inserted = persistSecurityEvent(context.database, {
        eventId,
        guildId: message.guild.id,
        eventType: moduleName,
        targetId: message.author.id,
        actorId: message.author.id,
        attribution: "confirmed",
        outcome: "test_only",
        details: { testOnly: true },
      });
      if (inserted) {
        const delivery = await sendSecurityAlert(
          context.client,
          message.guild.id,
          eventId,
          `TEST ${moduleName}`,
          message.author.id,
          message.author.id,
          { testOnly: true },
        );
        await message.reply(`Recorded a test-only **${moduleName}** event; alert delivery: **${delivery.status}**. No enforcement action was taken.`);
        return;
      }
      await message.reply("That test event was already recorded.");
    }, {
      description: "Simulate and record a test-only security event.",
      usage: "securitytest <module>",
    }),
    protectedCommand("lockdown", async (message, context, args) => {
      if (args.at(-1) !== "--confirm") throw new Error("Emergency lockdown changes channel permissions. Repeat with `lockdown --confirm`.");
      await lockdownCommand(message, context);
    }, {
      description: "Enable a reversible emergency server lockdown.",
      usage: "lockdown --confirm",
    }),
    protectedCommand("unlockdown", (message, context) => lockdownCommand(message, context, true), {
      description: "Restore saved channel permissions and release emergency lockdown.",
      usage: "unlockdown",
    }),
  ];
}

export function handleSecurityMemberJoin(member, client, database, { clock = Date.now } = {}) {
  const settings = loadSecuritySettings(database, member.guild.id);
  if (!settings.enabled) return { status: "disabled" };
  const joinedAt = clock();
  const createdTimestamp = member.user?.createdTimestamp;
  const accountAgeMs = Number.isFinite(createdTimestamp) && createdTimestamp <= joinedAt
    ? joinedAt - createdTimestamp
    : null;
  const alerts = [];
  if (settings.modules.alt_account_risk.enabled &&
      accountAgeMs !== null && accountAgeMs < 7 * 24 * 60 * 60 * 1_000) {
    const eventId = `${member.id}:alt-risk:${member.joinedTimestamp ?? member.id}`;
    if (persistSecurityEvent(database, {
      eventId,
      guildId: member.guild.id,
      eventType: "alt_account_risk",
      targetId: member.id,
      actorId: null,
      attribution: "unknown",
      outcome: "risk_signal_only",
      details: { accountAgeDays: Math.max(0, Math.floor(accountAgeMs / 86_400_000)), certainty: "not verified" },
    })) {
      void sendSecurityAlert(client, member.guild.id, eventId, "alt_account_risk", member.id, null, {
        accountAgeDays: Math.max(0, Math.floor(accountAgeMs / 86_400_000)),
        note: "Age is a risk signal only; it does not establish an alternate account.",
      }).catch((error) => console.error("Could not deliver security risk alert:", error));
      alerts.push("alt_account_risk");
    }
  }
  if (member.user?.bot && settings.modules.anti_bot_abuse.enabled) {
    const eventId = `${member.id}:bot-add:${member.joinedTimestamp ?? member.id}`;
    if (persistSecurityEvent(database, {
      eventId,
      guildId: member.guild.id,
      eventType: "anti_bot_abuse",
      targetId: member.id,
      attribution: "unknown",
      outcome: "alert_only",
      details: { note: "Bot joined; inviter not assumed without a uniquely correlated audit entry." },
    })) {
      void sendSecurityAlert(client, member.guild.id, eventId, "anti_bot_abuse", member.id, null, {
        note: "Bot joined; inviter not assumed without a uniquely correlated audit entry.",
      }).catch((error) => console.error("Could not deliver bot-abuse alert:", error));
      alerts.push("anti_bot_abuse");
    }
  }
  if (settings.modules.anti_raid.enabled) {
    const count = database.prepare(
      `SELECT COUNT(*) AS count FROM security_events
       WHERE guild_id = ? AND event_type = 'anti_raid' AND created_at >= datetime('now', ?)`,
    ).get(member.guild.id, `-${settings.modules.anti_raid.windowSeconds} seconds`).count + 1;
    const eventId = `${member.id}:raid:${member.joinedTimestamp ?? member.id}`;
    const inserted = persistSecurityEvent(database, {
      eventId,
      guildId: member.guild.id,
      eventType: "anti_raid",
      targetId: member.id,
      attribution: "unknown",
      outcome: count >= settings.modules.anti_raid.threshold ? "alert_only" : "observed",
      details: { joinCount: count, windowSeconds: settings.modules.anti_raid.windowSeconds },
    });
    if (inserted && count >= settings.modules.anti_raid.threshold) {
      const alertId = claimThresholdAlert(database, {
        guildId: member.guild.id,
        moduleName: "anti_raid",
        actorId: null,
        eventTimestamp: joinedAt,
        windowSeconds: settings.modules.anti_raid.windowSeconds,
        targetId: member.id,
        details: { joinCount: count },
      });
      if (alertId) {
        void sendSecurityAlert(client, member.guild.id, alertId, "anti_raid", member.id, null, {
          joinCount: count,
          windowSeconds: settings.modules.anti_raid.windowSeconds,
          response: "alert only",
        }).catch((error) => console.error("Could not deliver raid alert:", error));
        alerts.push("anti_raid");
      }
    }
  }
  return { status: alerts.length ? "alerted" : "recorded", alerts };
}

export function securityGatewayEventNames() {
  return Object.keys(EVENT_AUDIT_MAP);
}

export const securityModuleNames = Object.keys(SECURITY_MODULES);
