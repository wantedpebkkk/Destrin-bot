import { AuditLogEvent, Client, Events, GatewayIntentBits } from "discord.js";
import { createCommandRegistry, createMessageHandler } from "./commands.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { startModerationExpiryWorker } from "./moderation-commands.js";
import {
  handleAutoModMessage,
  recoverAutoModEvents,
  startAutoModRetryWorker,
} from "./automod.js";
import { sendGuildLog } from "./logging.js";
import {
  handleSecurityAuditEvent,
  handleSecurityMemberJoin,
  handleSecurityMessage,
  correlateAuditEntry,
} from "./security.js";

const config = loadConfig();
const database = openDatabase(config.databasePath);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
  ],
});
client.database = database;

const registry = createCommandRegistry(client, { supportUrl: config.supportUrl });
const owner = { id: null };
let stopModerationExpiryWorker = () => {};
let stopAutoModRetryWorker = () => {};
const handleMessage = createMessageHandler({
  registry,
  database,
  defaultPrefix: config.prefix,
  ownerId: () => owner.id,
  client,
  supportUrl: config.supportUrl,
});

client.once(Events.ClientReady, async (readyClient) => {
  try {
    const recovered = recoverAutoModEvents(database);
    if (recovered.changes) {
      console.warn(`Marked ${recovered.changes} interrupted AutoMod event(s) as uncertain; no actions were replayed.`);
    }
  } catch (error) {
    console.error("Could not recover interrupted AutoMod events:", error);
  }
  await readyClient.application.fetch().catch((error) => {
    console.error("Could not retrieve Discord application ownership:", error);
  });
  owner.id =
    readyClient.application.owner?.id ??
    readyClient.application.team?.ownerId ??
    null;
  stopModerationExpiryWorker = startModerationExpiryWorker(client, database);
  stopAutoModRetryWorker = startAutoModRetryWorker(client, database);
  for (const guild of readyClient.guilds.cache.values()) {
    void deliverLog(guild.id, "bot", `startup:${readyClient.user.id}:${Math.floor(Date.now() / 60_000)}`,
      "Destrin Online", `Destrin connected as **${readyClient.user.tag}**.`);
  }
  console.info(`Logged in as ${readyClient.user.tag}`);
});

client.on(Events.MessageCreate, (message) => {
  if (message.guild && !message.author.bot) {
    const content = message.content ? `\nContent: ${message.content.slice(0, 1_000)}` : "";
    void deliverLog(message.guild.id, "messages", `message-create:${message.id}`, "Message Posted",
      `<@${message.author.id}> posted a message in <#${message.channel.id}>.${content}`,
      [], { includeContent: true });
  }
  handleMessage(message)
    .then((wasCommand) => {
      if (wasCommand) return;
      return Promise.allSettled([
        handleAutoModMessage(message, database),
        handleSecurityMessage(message, client, database),
      ]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("Message security/moderation processing failed:", result.reason);
        }
      });
    })
    .catch((error) => {
      console.error("Message processing failed:", error);
    });
});

function deliverLog(guildId, category, sourceId, title, description, fields = [], options = {}) {
    return sendGuildLog(client, guildId, category, {
      sourceId,
      title,
      description,
      fields,
      ...options,
    }).catch((error) => {
      console.error(`Could not record ${category} event for guild ${guildId}:`, error);
    });
}

client.on(Events.GuildMemberAdd, (member) => {
    void deliverLog(
      member.guild.id,
      "members",
      `member-join:${member.id}:${member.joinedTimestamp ?? Date.now()}`,
      "Member Joined",
      `<@${member.id}> joined the server.`,
      [{ name: "Account created", value: `<t:${Math.floor(member.user.createdTimestamp / 1_000)}:R>` }],
    );
    void Promise.resolve(handleSecurityMemberJoin(member, client, database))
      .catch((error) => console.error("Security join detection failed:", error));
});

client.on(Events.GuildMemberRemove, (member) => {
    void deliverLog(
      member.guild.id,
      "members",
      `member-leave:${member.id}:${Math.floor(Date.now() / 5_000)}`,
      "Member Left",
      `Member **${member.user?.tag ?? member.id}** left or was removed.`,
      [{ name: "User ID", value: member.id }],
    );
    const moderationLogEnabled = database.prepare(
      "SELECT enabled FROM logging_settings WHERE guild_id = ? AND category = 'moderation'",
    ).get(member.guild.id)?.enabled === 1;
    const eventTimestamp = Date.now();
    const resolveActor = moderationLogEnabled
      ? correlateAuditEntry(member.guild, {
        auditType: AuditLogEvent.MemberKick,
        targetId: member.id,
      }, member, { eventTimestamp })
      : Promise.resolve(undefined);
    void resolveActor
      .then((actorId) => {
        if (actorId) {
          void deliverLog(member.guild.id, "moderation", `kick:${member.id}:${Math.floor(eventTimestamp / 5_000)}`,
            "Member Kicked", `<@${member.id}> was kicked by <@${actorId}>.`);
        }
        return handleSecurityAuditEvent("GuildMemberRemove", member, client, database, {
          eventTimestamp,
          ...(actorId !== undefined ? { actorId } : {}),
        });
      })
      .catch((error) => console.error("Security member-removal detection failed:", error));
});

client.on(Events.GuildMemberUpdate, (oldMember, member) => {
  const before = [...oldMember.roles.cache.keys()].sort().join(",");
  const after = [...member.roles.cache.keys()].sort().join(",");
  if (before === after) return;
  const eventTimestamp = Date.now();
  void deliverLog(member.guild.id, "members", `member-roles:${member.id}:${eventTimestamp}`,
    "Member Roles Updated", `Roles for <@${member.id}> changed.`);
  void handleSecurityAuditEvent("GuildMemberUpdate", member, client, database, {
    previous: oldMember,
    eventTimestamp,
  }).catch((error) => console.error("Security member-role detection failed:", error));
});

client.on(Events.GuildBanAdd, (ban) => {
    void deliverLog(
      ban.guild.id,
      "moderation",
      `ban:${ban.user.id}:${Math.floor(Date.now() / 5_000)}`,
      "Member Banned",
      `**${ban.user.tag}** was banned.`,
      [{ name: "User ID", value: ban.user.id }],
    );
    void handleSecurityAuditEvent("GuildBanAdd", ban, client, database)
      .catch((error) => console.error("Security ban detection failed:", error));
});

client.on(Events.ChannelCreate, (channel) => {
    if (!channel.guild) return;
    void deliverLog(channel.guild.id, "channels", `channel-create:${channel.id}`, "Channel Created", `<#${channel.id}> was created.`);
    void handleSecurityAuditEvent("ChannelCreate", channel, client, database)
      .catch((error) => console.error("Security channel-create detection failed:", error));
});

client.on(Events.ChannelDelete, (channel) => {
    if (!channel.guild) return;
    void deliverLog(channel.guild.id, "channels", `channel-delete:${channel.id}`, "Channel Deleted", `Channel **${channel.name ?? channel.id}** was deleted.`);
    void handleSecurityAuditEvent("ChannelDelete", channel, client, database)
      .catch((error) => console.error("Security channel-delete detection failed:", error));
});

client.on(Events.ChannelUpdate, (oldChannel, channel) => {
  if (!channel.guild) return;
  void deliverLog(channel.guild.id, "channels", `channel-update:${channel.id}:${Math.floor(Date.now() / 5_000)}`, "Channel Updated", `<#${channel.id}> settings changed.`);
  const overwriteState = (value) => [...(value.permissionOverwrites?.cache?.values?.() ?? [])]
    .map((overwrite) => [
      overwrite.id,
      overwrite.type,
      String(overwrite.allow?.bitfield ?? overwrite.allow),
      String(overwrite.deny?.bitfield ?? overwrite.deny),
    ].join(":"))
    .sort()
    .join("|");
  const previousOverwriteState = overwriteState(oldChannel);
  const currentOverwriteState = overwriteState(channel);
  if (previousOverwriteState !== currentOverwriteState) {
    const oldIds = new Set([...(oldChannel.permissionOverwrites?.cache?.keys?.() ?? [])]);
    const newIds = new Set([...(channel.permissionOverwrites?.cache?.keys?.() ?? [])]);
    const created = [...newIds].some((id) => !oldIds.has(id));
    const deleted = [...oldIds].some((id) => !newIds.has(id));
    const eventName = created && !deleted
      ? "ChannelOverwriteCreate"
      : deleted && !created
        ? "ChannelOverwriteDelete"
        : "ChannelOverwriteUpdate";
    void handleSecurityAuditEvent(eventName, channel, client, database, {
      eventFingerprint: `${previousOverwriteState}->${currentOverwriteState}`,
    })
      .catch((error) => console.error("Security channel-permission detection failed:", error));
  }
});

client.on(Events.GuildRoleCreate, (role) => {
    void deliverLog(role.guild.id, "roles", `role-create:${role.id}`, "Role Created", `Role **${role.name}** was created.`);
    void handleSecurityAuditEvent("RoleCreate", role, client, database)
      .catch((error) => console.error("Security role-create detection failed:", error));
});

client.on(Events.GuildRoleDelete, (role) => {
    void deliverLog(role.guild.id, "roles", `role-delete:${role.id}`, "Role Deleted", `Role **${role.name}** was deleted.`);
    void handleSecurityAuditEvent("RoleDelete", role, client, database)
      .catch((error) => console.error("Security role-delete detection failed:", error));
});

client.on(Events.GuildRoleUpdate, (oldRole, role) => {
    void deliverLog(role.guild.id, "roles", `role-update:${role.id}:${Math.floor(Date.now() / 5_000)}`, "Role Updated", `Role **${role.name}** permissions or settings changed.`);
    void handleSecurityAuditEvent("GuildRoleUpdate", role, client, database, { previous: oldRole })
      .catch((error) => console.error("Security permission-change detection failed:", error));
});

client.on(Events.WebhooksUpdate, (channel) => {
    if (!channel.guild) return;
    void handleSecurityAuditEvent("WebhooksUpdate", channel, client, database)
      .catch((error) => console.error("Security webhook detection failed:", error));
});

client.on(Events.MessageDelete, (message) => {
    if (!message.guild) return;
    const content = message.content ? `\nContent: ${message.content.slice(0, 1_000)}` : "";
    void deliverLog(message.guild.id, "messages", `message-delete:${message.id}`, "Message Deleted",
      `A message by ${message.author ? `<@${message.author.id}>` : "an unknown member"} was deleted.${content}`,
      [{ name: "Channel", value: `<#${message.channel.id}>` }],
      { includeContent: true });
});

client.on(Events.MessageUpdate, (oldMessage, message) => {
    if (!message.guild || !message.author || oldMessage.content === message.content) return;
    const content = message.content ? `\nContent: ${message.content.slice(0, 1_000)}` : "";
    void deliverLog(message.guild.id, "messages", `message-edit:${message.id}:${message.editedTimestamp ?? Date.now()}`,
      "Message Edited", `A message by <@${message.author.id}> was edited.${content}`,
      [{ name: "Channel", value: `<#${message.channel.id}>` }], { includeContent: true });
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guild = newState.guild;
    const change = !oldState.channelId ? "joined" : !newState.channelId ? "left" : "changed voice channels";
    void deliverLog(guild.id, "voice", `voice:${newState.id}:${newState.channelId ?? "left"}:${Math.floor(Date.now() / 5_000)}`,
      "Voice Activity", `<@${newState.id}> ${change}${newState.channelId ? ` to <#${newState.channelId}>` : ""}.`);
});

client.on(Events.GuildUpdate, (oldGuild, guild) => {
    void deliverLog(guild.id, "server", `guild-update:${guild.id}:${Math.floor(Date.now() / 5_000)}`,
      "Server Updated", "Server settings or profile information changed.");
});

client.on(Events.Error, (error) => {
    console.error("Discord client error:", error);
    for (const guild of client.guilds.cache.values()) {
      void deliverLog(guild.id, "bot", `client-error:${error?.message ?? "unknown"}:${Math.floor(Date.now() / 60_000)}`,
        "Bot Gateway Error", String(error?.message ?? "Unknown Discord client error").slice(0, 1_000));
    }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopModerationExpiryWorker();
    stopAutoModRetryWorker();
    database.close();
    client.destroy();
    process.exit(0);
  });
}

await client.login(config.token);
