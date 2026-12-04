import { EmbedBuilder } from "discord.js";
import { calculate } from "./calculator.js";
import { helpColors, showHelp } from "./help.js";

const colors = {
  info: 0x303b63,
  success: 0xa9b8f5,
  error: 0x9b3d58,
};

function embed(title, description, color = colors.info) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description);
}

function mentionId(value) {
  return value?.match(/^<?@?!?(\d{15,20})>?$/)?.[1];
}

async function fetchUser(message, context, args) {
  const mentioned = message.mentions?.users?.first();
  const id = mentioned?.id ?? mentionId(args[0]);
  return id
    ? context.client.users.fetch(id, { force: true }).catch(() => null)
    : message.author;
}

async function replyUserNotFound(message) {
  await message.reply({ embeds: [embed("User not found", "I couldn't find that Discord user.")] });
}

function timestamp(date) {
  return date ? `<t:${Math.floor(date.getTime() / 1000)}:F>` : "Unknown";
}

function command(name, category, description, execute, metadata = {}) {
  return {
    name,
    category,
    description,
    execute,
    usage: metadata.usage ?? name,
    example: metadata.example ?? name,
    aliases: metadata.aliases ?? [],
    requiredPermissions: metadata.requiredPermissions ?? [],
    scope: metadata.scope ?? "global",
    cooldownMs: metadata.cooldownMs ?? 2_000,
    availability: metadata.availability ?? "available",
  };
}

export function createGeneralCommands(client, options = {}) {
  const commands = [
    command(
      "help",
      "General",
      "Open a private, permission-aware command guide.",
      (message, context) =>
        showHelp(message, {
          ...context,
          client,
          supportUrl: options.supportUrl,
          registry: context.registry,
        }),
      { usage: "help", example: "help", cooldownMs: 0 },
    ),
    command("ping", "General", "Check whether Destrin is responding.", async (message) => {
      await message.reply({ embeds: [embed("Pong!", `WebSocket latency: ${client.ws.ping} ms`, colors.success)] });
    }),
    command("uptime", "General", "Show how long Destrin has been online.", async (message) => {
      const total = Math.floor(process.uptime());
      const days = Math.floor(total / 86_400);
      const hours = Math.floor((total % 86_400) / 3_600);
      const minutes = Math.floor((total % 3_600) / 60);
      const seconds = total % 60;
      await message.reply({
        embeds: [embed("Destrin Uptime", `${days}d ${hours}h ${minutes}m ${seconds}s`)],
      });
    }),
    command("botinfo", "Information", "Show information about Destrin.", async (message) => {
      const user = client.user;
      await message.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(helpColors.primary)
            .setTitle("About Destrin")
            .addFields(
              { name: "Servers", value: String(client.guilds.cache.size), inline: true },
              { name: "Uptime", value: `${Math.floor(process.uptime() / 60)} minutes`, inline: true },
              { name: "Library", value: "discord.js 14", inline: true },
            )
            .setThumbnail(user.displayAvatarURL()),
        ],
      });
    }),
    command("invite", "General", "Create a Discord authorization link for Destrin.", async (message) => {
      const url = client.generateInvite({
        scopes: ["bot", "applications.commands"],
        permissions: [],
      });
      await message.reply({ embeds: [embed("Invite Destrin", `[Add Destrin to a server](${url})`)] });
    }),
    command("support", "General", "Show the configured support destination.", async (message, context) => {
      await message.reply({
        embeds: [
          context.supportUrl
            ? embed("Destrin Support", `[Open the support server](${context.supportUrl})`)
            : embed("Destrin Support", "No support server link has been configured. Contact your server owner."),
        ],
      });
    }),
    command(
      "userinfo",
      "Information",
      "Show public account and server-member details.",
      async (message, context, args) => {
        const user = await fetchUser(message, context, args);
        if (!user) {
          await replyUserNotFound(message);
          return;
        }
        const member = message.guild ? await message.guild.members.fetch(user.id).catch(() => null) : null;
        const accountFields = [
          { name: "User ID", value: user.id, inline: true },
          { name: "Created", value: timestamp(user.createdAt), inline: true },
        ];
        if (member) {
          accountFields.push(
            { name: "Joined server", value: timestamp(member.joinedAt), inline: true },
            {
              name: "Roles",
              value: member.roles.cache.filter((role) => role.id !== message.guild.id).map((role) => role.toString()).slice(0, 15).join(", ") || "None",
            },
          );
        }
        await message.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(colors.info)
              .setTitle(`User information — ${user.tag}`)
              .setThumbnail(user.displayAvatarURL())
              .addFields(accountFields),
          ],
        });
      },
      { usage: "userinfo [@user]", example: "userinfo @member" },
    ),
    command(
      "serverinfo",
      "Information",
      "Show information about this server.",
      async (message) => {
        const guild = message.guild;
        const owner = await guild.fetchOwner().catch(() => null);
        const fields = [
          { name: "Server ID", value: guild.id, inline: true },
          { name: "Owner", value: owner?.user?.tag ?? "Unknown", inline: true },
          { name: "Members", value: String(guild.memberCount), inline: true },
          { name: "Created", value: timestamp(guild.createdAt), inline: true },
          { name: "Channels", value: String(guild.channels.cache.size), inline: true },
          { name: "Roles", value: String(guild.roles.cache.size), inline: true },
        ];
        await message.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(colors.info)
              .setTitle(guild.name)
              .addFields(fields)
              .setThumbnail(guild.iconURL() ?? undefined),
          ],
        });
      },
      { usage: "serverinfo", example: "serverinfo", scope: "guild" },
    ),
    command(
      "avatar",
      "Information",
      "Show a user's avatar.",
      async (message, context, args) => {
        const user = await fetchUser(message, context, args);
        if (!user) {
          await replyUserNotFound(message);
          return;
        }
        const url = user.displayAvatarURL({ size: 1024 });
        await message.reply({
          embeds: [new EmbedBuilder().setColor(colors.info).setTitle(`${user.tag}'s avatar`).setImage(url)],
        });
      },
      { usage: "avatar [@user]", example: "avatar @member" },
    ),
    command(
      "banner",
      "Information",
      "Show a user's profile banner when available.",
      async (message, context, args) => {
        const selected = await fetchUser(message, context, args);
        if (!selected) {
          await replyUserNotFound(message);
          return;
        }
        const user = selected;
        const url = user.bannerURL({ size: 1024 });
        await message.reply({
          embeds: [
            url
              ? new EmbedBuilder().setColor(colors.info).setTitle(`${user.tag}'s banner`).setImage(url)
              : embed("No banner", `${user.tag} does not have a visible profile banner.`),
          ],
        });
      },
      { usage: "banner [@user]", example: "banner @member" },
    ),
    command(
      "servericon",
      "Information",
      "Show this server's icon.",
      async (message) => {
        const url = message.guild.iconURL({ size: 1024 });
        await message.reply({
          embeds: [
            url
              ? new EmbedBuilder().setColor(colors.info).setTitle(`${message.guild.name} icon`).setImage(url)
              : embed("No server icon", "This server has no icon set."),
          ],
        });
      },
      { usage: "servericon", example: "servericon", scope: "guild" },
    ),
    command(
      "serverbanner",
      "Information",
      "Show this server's banner when available.",
      async (message) => {
        const url = message.guild.bannerURL({ size: 1024 });
        await message.reply({
          embeds: [
            url
              ? new EmbedBuilder().setColor(colors.info).setTitle(`${message.guild.name} banner`).setImage(url)
              : embed("No server banner", "This server has no banner set."),
          ],
        });
      },
      { usage: "serverbanner", example: "serverbanner", scope: "guild" },
    ),
    command(
      "roleinfo",
      "Information",
      "Show details about a server role.",
      async (message, context, args) => {
        const roleId = message.mentions?.roles?.first()?.id ?? mentionId(args[0]);
        const role = roleId ? await message.guild.roles.fetch(roleId).catch(() => null) : null;
        if (!role) {
          await message.reply({ embeds: [embed("Role not found", "Mention a role or provide its ID.")] });
          return;
        }
        await message.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(role.color || colors.info)
              .setTitle(`Role — ${role.name}`)
              .addFields(
                { name: "Role ID", value: role.id, inline: true },
                { name: "Members", value: String(role.members.size), inline: true },
                { name: "Created", value: timestamp(role.createdAt), inline: true },
                { name: "Mentionable", value: role.mentionable ? "Yes" : "No", inline: true },
                { name: "Hoisted", value: role.hoist ? "Yes" : "No", inline: true },
              ),
          ],
        });
      },
      { usage: "roleinfo @role", example: "roleinfo @Moderator", scope: "guild" },
    ),
    command(
      "channelinfo",
      "Information",
      "Show details about a server channel.",
      async (message, context, args) => {
        const channelId = message.mentions?.channels?.first()?.id ?? mentionId(args[0]);
        const channel = channelId
          ? await context.client.channels.fetch(channelId).catch(() => null)
          : message.channel;
        if (!channel || channel.guildId !== message.guild.id) {
          await message.reply({ embeds: [embed("Channel not found", "Mention a channel in this server.")] });
          return;
        }
        await message.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(colors.info)
              .setTitle(`Channel — #${channel.name ?? "unknown"}`)
              .addFields(
                { name: "Channel ID", value: channel.id, inline: true },
                { name: "Type", value: String(channel.type), inline: true },
                { name: "Created", value: timestamp(channel.createdAt), inline: true },
              ),
          ],
        });
      },
      { usage: "channelinfo #channel", example: "channelinfo #general", scope: "guild" },
    ),
    command(
      "emojiinfo",
      "Information",
      "Show details about a server emoji.",
      async (message, context, args) => {
        const id = args[0]?.match(/^<(?:a)?:(?:[^:]+):(\d{15,20})>$/)?.[1];
        const emoji = id ? await message.guild.emojis.fetch(id).catch(() => null) : null;
        if (!emoji) {
          await message.reply({ embeds: [embed("Emoji not found", "Provide a custom emoji from this server.")] });
          return;
        }
        await message.reply({
          embeds: [
            new EmbedBuilder()
              .setColor(colors.info)
              .setTitle(`Emoji — ${emoji.name}`)
              .setThumbnail(emoji.imageURL({ size: 256 }))
              .addFields(
                { name: "Emoji ID", value: emoji.id, inline: true },
                { name: "Animated", value: emoji.animated ? "Yes" : "No", inline: true },
                { name: "Available", value: emoji.available ? "Yes" : "No", inline: true },
              ),
          ],
        });
      },
      { usage: "emojiinfo :emoji:", example: "emojiinfo :wave:", scope: "guild" },
    ),
    command(
      "membercount",
      "Information",
      "Show the current server member count.",
      async (message) => {
        await message.reply({ embeds: [embed("Member Count", `This server has **${message.guild.memberCount}** members.`)] });
      },
      { usage: "membercount", example: "membercount", scope: "guild" },
    ),
    command(
      "permissions",
      "Information",
      "Show a member's effective Discord server permissions.",
      async (message, context, args) => {
        const user = await fetchUser(message, context, args);
        if (!user) {
          await replyUserNotFound(message);
          return;
        }
        const member = await message.guild.members.fetch(user.id).catch(() => null);
        if (!member) {
          await message.reply({ embeds: [embed("Member not found", "That user is not a member of this server.")] });
          return;
        }
        const names = member.permissions.toArray().map((name) =>
          name.replace(/([a-z])([A-Z])/g, "$1 $2"),
        );
        await message.reply({
          embeds: [
            embed(
              `Permissions — ${user.tag}`,
              names.slice(0, 40).map((name) => `• ${name}`).join("\n") || "No effective permissions.",
            ),
          ],
        });
      },
      { usage: "permissions [@user]", example: "permissions @member", scope: "guild" },
    ),
    command(
      "calculate",
      "Utilities",
      "Evaluate a basic arithmetic expression without executing code.",
      async (message, context, args) => {
        try {
          const result = calculate(args.join(" "));
          await message.reply({ embeds: [embed("Calculator", `\`${args.join(" ")} = ${result}\``, colors.success)] });
        } catch (error) {
          await message.reply({ embeds: [embed("Invalid expression", error.message, colors.error)] });
        }
      },
      { usage: "calculate <expression>", example: "calculate (12 + 8) * 3" },
    ),
    command(
      "translate",
      "Utilities",
      "Translation is disabled until a privacy-reviewed translation provider is selected.",
      async (message) => {
        await message.reply({
          embeds: [
            embed(
              "Translation unavailable",
              "No translation provider is configured. Destrin will not send message content to an external service without an explicitly selected provider.",
              colors.error,
            ),
          ],
        });
      },
      {
        usage: "translate <text>",
        example: "translate hello",
        availability: "unavailable",
      },
    ),
  ];

  return commands;
}
