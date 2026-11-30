import { EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { hasPermission, isCommandAuthorized } from "./permissions.js";

export const LOG_CATEGORIES = [
  "messages",
  "members",
  "moderation",
  "roles",
  "channels",
  "voice",
  "server",
  "security",
  "bot",
];

const COLOR = 0x151b2b;
const ERROR_COLOR = 0x9b3d58;
const SNOWFLAKE = /^\d{15,20}$/;

function ensureSettings(database, guildId, actorId) {
  database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(guildId);
  const insert = database.prepare(
    `INSERT OR IGNORE INTO logging_settings (guild_id, category, updated_by)
     VALUES (?, ?, ?)`,
  );
  database.transaction(() => {
    for (const category of LOG_CATEGORIES) insert.run(guildId, category, actorId);
  }).immediate();
  return database.prepare(
    "SELECT category, channel_id, enabled, include_message_content FROM logging_settings WHERE guild_id = ? ORDER BY category",
  ).all(guildId);
}

function audit(database, message, action, details) {
  database.prepare(
    "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, NULL, ?)",
  ).run(message.guild.id, message.author.id, action, JSON.stringify(details));
}

function embed({ title, description, color = COLOR, fields = [] }) {
  const result = new EmbedBuilder().setColor(color).setTitle(title).setDescription(description.slice(0, 4_000));
  if (fields.length) result.addFields(fields.slice(0, 20).map(({ name, value }) => ({
    name: String(name).slice(0, 256),
    value: String(value).slice(0, 1_024),
    inline: true,
  })));
  return result;
}

export async function sendGuildLog(client, guildId, category, {
  sourceId,
  title,
  description,
  fields = [],
  color = COLOR,
  includeContent = false,
} = {}) {
  if (!LOG_CATEGORIES.includes(category)) return { status: "ignored" };
  const settings = client.database.prepare(
    `SELECT channel_id, enabled, include_message_content
     FROM logging_settings WHERE guild_id = ? AND category = ?`,
  ).get(guildId, category);
  if (!settings?.enabled || !settings.channel_id) return { status: "disabled" };

  if (sourceId) {
    const claimed = client.database.prepare(
      `INSERT OR IGNORE INTO logging_events (guild_id, category, source_id, status)
       VALUES (?, ?, ?, 'processing')`,
    ).run(guildId, category, String(sourceId));
    if (!claimed.changes) return { status: "duplicate" };
  }

  try {
    const channel = await client.channels.fetch(settings.channel_id);
    if (!channel?.isTextBased?.() || !channel.send) {
      throw new Error("Configured log destination is missing or is not a text channel.");
    }
    const safeDescription = category === "messages" &&
      !(includeContent && settings.include_message_content)
      ? description.replace(/\n?Content:\s*[\s\S]*$/i, "\nMessage content omitted by privacy settings.")
      : description;
    await channel.send({
      embeds: [embed({ title, description: safeDescription, fields, color })],
      allowedMentions: { parse: [] },
    });
    if (sourceId) {
      client.database.prepare(
        `UPDATE logging_events SET status = 'sent', error = NULL
         WHERE guild_id = ? AND category = ? AND source_id = ?`,
      ).run(guildId, category, String(sourceId));
    }
    return { status: "sent" };
  } catch (error) {
    if (sourceId) {
      client.database.prepare(
        `UPDATE logging_events SET status = 'failed', error = ?
         WHERE guild_id = ? AND category = ? AND source_id = ?`,
      ).run(String(error?.message ?? "Log delivery failed").slice(0, 250), guildId, category, String(sourceId));
    }
    console.warn(`Could not deliver ${category} log for guild ${guildId}:`, error);
    return { status: "failed", error: String(error?.message ?? "Log delivery failed").slice(0, 250) };
  }
}

function channelId(message, raw) {
  const mentioned = message.mentions?.channels?.first?.();
  const id = (mentioned && raw === mentioned.toString() ? mentioned.id : null) ??
    raw?.match(/^<?#?(\d{15,20})>?$/)?.[1];
  return id && SNOWFLAKE.test(id) ? id : null;
}

async function findTextChannel(message, id) {
  const channel = await message.guild.channels.fetch(id).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.send) return null;
  const permissions = channel.permissionsFor?.(message.client.user);
  if (permissions && !permissions.has(PermissionFlagsBits.SendMessages)) return null;
  return channel;
}

async function executeLogging(message, context, args) {
  const { database } = context;
  const categories = ensureSettings(database, message.guild.id, message.author.id);
  const [operation, category, target] = args.map((value) => value?.toLowerCase());
  if (!operation) {
    await message.reply({
      embeds: [embed({
        title: "Destrin Logging",
        description: categories.map((row) =>
          `• **${row.category}**: ${row.enabled && row.channel_id ? `<#${row.channel_id}>` : "disabled"}` +
          (row.category === "messages" ? ` · content ${row.include_message_content ? "enabled" : "omitted"}` : ""),
        ).join("\n") +
          "\n\nUse `logging setup`, `logging set <category> #channel`, `logging enable|disable <category>`, `logging config messages content on|off`, or `logging test <category>`.",
      })],
    });
    return;
  }
  if (operation === "setup") {
    if (category) {
      if (!LOG_CATEGORIES.includes(category)) throw new Error(`Choose a category: ${LOG_CATEGORIES.join(", ")}.`);
      const selected = channelId(message, args[1]);
      if (!selected || !(await findTextChannel(message, selected))) {
        throw new Error("Select a text channel in this server where the bot can send messages.");
      }
      database.prepare(
        `UPDATE logging_settings SET channel_id = ?, enabled = 1, updated_by = ?,
         updated_at = CURRENT_TIMESTAMP WHERE guild_id = ? AND category = ?`,
      ).run(selected, message.author.id, message.guild.id, category);
      audit(database, message, "logging_destination_setup", { category, channelId: selected });
      await message.reply(`The **${category}** log destination is configured at <#${selected}> and enabled.`);
    } else {
      await message.reply("Set up each destination with `logging setup <category> #channel`.");
    }
    return;
  }
  if (operation === "set") {
    if (!LOG_CATEGORIES.includes(category)) throw new Error(`Choose a category: ${LOG_CATEGORIES.join(", ")}.`);
    const selected = channelId(message, args[2]);
    if (!selected || !(await findTextChannel(message, selected))) {
      throw new Error("Select a text channel in this server where the bot can send messages.");
    }
    database.prepare(
      `UPDATE logging_settings SET channel_id = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE guild_id = ? AND category = ?`,
    ).run(selected, message.author.id, message.guild.id, category);
    audit(database, message, "logging_destination_updated", { category, channelId: selected });
    await message.reply(`The **${category}** log destination is now <#${selected}>.`);
    return;
  }
  if (operation === "enable" || operation === "disable") {
    if (!LOG_CATEGORIES.includes(category)) throw new Error(`Choose a category: ${LOG_CATEGORIES.join(", ")}.`);
    const current = database.prepare(
      "SELECT channel_id FROM logging_settings WHERE guild_id = ? AND category = ?",
    ).get(message.guild.id, category);
    if (operation === "enable" && !current?.channel_id) {
      throw new Error(`Configure a destination first with \`logging set ${category} #channel\`.`);
    }
    database.prepare(
      `UPDATE logging_settings SET enabled = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE guild_id = ? AND category = ?`,
    ).run(operation === "enable" ? 1 : 0, message.author.id, message.guild.id, category);
    audit(database, message, `logging_${operation}`, { category });
    await message.reply(`The **${category}** logging destination is ${operation}d.`);
    return;
  }
  if (operation === "config") {
    if (category !== "messages" || args[2]?.toLowerCase() !== "content" ||
        !["on", "off"].includes(args[3]?.toLowerCase())) {
      throw new Error("Use `logging config messages content on|off`. Content logging is off by default.");
    }
    const enabled = args[3].toLowerCase() === "on";
    database.prepare(
      `UPDATE logging_settings SET include_message_content = ?, updated_by = ?,
       updated_at = CURRENT_TIMESTAMP WHERE guild_id = ? AND category = 'messages'`,
    ).run(enabled ? 1 : 0, message.author.id, message.guild.id);
    audit(database, message, "logging_message_content_privacy_changed", { enabled });
    await message.reply(`Message content logging is now ${enabled ? "enabled" : "disabled"}.`);
    return;
  }
  if (operation === "test") {
    if (!LOG_CATEGORIES.includes(category)) throw new Error(`Choose a category: ${LOG_CATEGORIES.join(", ")}.`);
    const result = await sendGuildLog(message.client, message.guild.id, category, {
      title: "Destrin Logging Test",
      description: `Test delivery for the **${category}** category, requested by <@${message.author.id}>.`,
      color: 0xa9b8f5,
    });
    if (result.status !== "sent") {
      throw new Error(result.status === "disabled"
        ? `The ${category} destination is not enabled.`
        : result.error ?? `Test log was not delivered (${result.status}).`);
    }
    await message.reply(`Test log delivered to the configured **${category}** destination.`);
    return;
  }
  if (operation === "config") return;
  throw new Error("Use `logging setup|set|enable|disable|config|test`.");
}

export function createLoggingCommands() {
  return [{
    name: "logging",
    category: "Server Management",
    description: "Configure independent, privacy-aware server log destinations.",
    usage: "logging <setup|set|enable|disable|config|test>",
    example: "logging setup members #member-logs",
    requiredPermissions: ["server:manage"],
    scope: "guild",
    cooldownMs: 1_000,
    async execute(message, context, args) {
      try {
        if (!(await hasPermission("server:manage", { message, ...context }))) {
          await message.reply("You are not authorized to change server logging.");
          return;
        }
        await executeLogging(message, context, args);
      } catch (error) {
        await message.reply({
          embeds: [embed({
            title: "Logging Error",
            description: String(error?.message ?? "Logging configuration failed.").slice(0, 300),
            color: ERROR_COLOR,
          })],
        });
      }
    },
    authorize: async (context) => isCommandAuthorized(
      { requiredPermissions: ["server:manage"], scope: "guild" },
      context,
    ),
  }];
}

export async function logMemberEvent(client, member, eventType) {
  const guildId = member.guild?.id;
  if (!guildId || !["joined", "left"].includes(eventType)) return { status: "ignored" };
  return sendGuildLog(client, guildId, "members", {
    sourceId: `${eventType}:${member.id}:${member.joinedTimestamp ?? member.user?.createdTimestamp ?? "unknown"}`,
    title: eventType === "joined" ? "Member Joined" : "Member Left",
    description: `<@${member.id}> (${member.user?.tag ?? member.user?.username ?? member.id}) ${eventType} the server.`,
    fields: [
      { name: "User ID", value: member.id },
      { name: "Account created", value: member.user?.createdAt?.toISOString?.() ?? "Unavailable" },
    ],
  });
}

export async function logMessageEvent(client, message, eventType, oldMessage = null) {
  if (!message.guild || message.author?.bot) return { status: "ignored" };
  const useContent = Boolean(client.database.prepare(
    `SELECT include_message_content FROM logging_settings
     WHERE guild_id = ? AND category = 'messages' AND enabled = 1`,
  ).get(message.guild.id)?.include_message_content);
  let description = `<@${message.author.id}> ${eventType} a message in <#${message.channel.id}>.`;
  if (useContent) {
    const before = oldMessage?.content ?? "";
    const after = message.content ?? "";
    description += `\nContent: ${eventType === "edited" ? `${before.slice(0, 500)} → ${after.slice(0, 500)}` : after.slice(0, 900) || "[empty]"}`;
  }
  const sourceId = eventType === "deleted"
    ? `delete:${message.id}`
    : `edit:${message.id}:${message.editedTimestamp ?? message.content?.length ?? 0}`;
  return sendGuildLog(client, message.guild.id, "messages", {
    sourceId,
    title: eventType === "deleted" ? "Message Deleted" : "Message Edited",
    description,
    fields: [
      { name: "Channel", value: `<#${message.channel.id}>` },
      { name: "Author ID", value: message.author.id },
    ],
    includeContent: useContent,
  });
}
