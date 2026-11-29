import { EmbedBuilder } from "discord.js";
import { hasPermission } from "./permissions.js";

const primary = 0x151b2b;
const DEFAULT_PREFIX = "?";

function parseUserId(message, argument) {
  return message.mentions?.users?.first()?.id ?? argument?.match(/^<?@!?(\d{15,20})>?$/)?.[1];
}

function validatePrefix(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 5 && !/\s/.test(value);
}

function audit(database, guildId, actorId, action, targetId, details) {
  database
    .prepare(
      "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
    )
    .run(guildId, actorId, action, targetId ?? null, JSON.stringify(details));
}

function ensureSettings(database, guildId) {
  database
    .prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)")
    .run(guildId);
  return database.prepare("SELECT * FROM guild_settings WHERE guild_id = ?").get(guildId);
}

function parsePrefixes(settings) {
  return settings.additional_prefixes_enabled
    ? JSON.parse(settings.additional_prefixes)
    : [];
}

async function prefixCommand(message, context, args) {
  const { database, defaultPrefix } = context;
  const guildId = message.guild.id;
  const settings = ensureSettings(database, guildId);
  const extras = parsePrefixes(settings);
  const subcommand = args[0]?.toLowerCase();

  if (!subcommand) {
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(primary)
          .setTitle("Server Prefix")
          .setDescription(
            `Current prefix: \`${settings.command_prefix || defaultPrefix}\`${extras.length ? `\nAdditional prefixes: ${extras.map((prefix) => `\`${prefix}\``).join(", ")}` : ""}`,
          ),
      ],
    });
    return;
  }

  if (!(await hasPermission("server:manage", { message, ...context }))) {
    await message.reply("Only authorized server administrators can change prefix settings.");
    return;
  }

  if (subcommand === "set") {
    const newPrefix = args[1];
    if (!validatePrefix(newPrefix)) {
      await message.reply("Choose a prefix from 1 to 5 non-whitespace characters.");
      return;
    }
    if (extras.includes(newPrefix)) {
      await message.reply("That prefix is already configured as an additional prefix.");
      return;
    }
    const oldPrefix = settings.command_prefix || defaultPrefix;
    database.transaction(() => {
      database
        .prepare(
          "UPDATE guild_settings SET command_prefix = ?, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ?",
        )
        .run(newPrefix, guildId);
      audit(database, guildId, message.author.id, "prefix_updated", null, {
        oldPrefix,
        newPrefix,
      });
    })();
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(primary)
          .setTitle("Prefix Updated Successfully")
          .setDescription(
            `Old Prefix: \`${oldPrefix}\`\nNew Prefix: \`${newPrefix}\`\n\nYou can now use \`${newPrefix}help\` to access the help menu.`,
          ),
      ],
    });
    return;
  }

  if (subcommand === "reset") {
    const oldPrefix = settings.command_prefix || defaultPrefix;
    database.transaction(() => {
      database
        .prepare(
          "UPDATE guild_settings SET command_prefix = ?, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ?",
        )
        .run(DEFAULT_PREFIX, guildId);
      audit(database, guildId, message.author.id, "prefix_reset", null, {
        oldPrefix,
        newPrefix: DEFAULT_PREFIX,
      });
    })();
    await message.reply(`The server prefix has been reset to \`${DEFAULT_PREFIX}\`.`);
    return;
  }

  if (subcommand === "add") {
    const prefix = args[1];
    if (!validatePrefix(prefix)) {
      await message.reply("Choose an additional prefix from 1 to 5 non-whitespace characters.");
      return;
    }
    if (prefix === settings.command_prefix || extras.includes(prefix)) {
      await message.reply("That prefix is already configured.");
      return;
    }
    extras.push(prefix);
    database.transaction(() => {
      database
        .prepare(
          "UPDATE guild_settings SET additional_prefixes = ?, additional_prefixes_enabled = 1, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ?",
        )
        .run(JSON.stringify(extras), guildId);
      audit(database, guildId, message.author.id, "prefix_added", null, { prefix });
    })();
    await message.reply(`Additional prefix \`${prefix}\` added.`);
    return;
  }

  if (subcommand === "remove") {
    const prefix = args[1];
    if (!extras.includes(prefix)) {
      await message.reply("That is not a configured additional prefix.");
      return;
    }
    const remaining = extras.filter((extra) => extra !== prefix);
    database.transaction(() => {
      database
        .prepare(
          "UPDATE guild_settings SET additional_prefixes = ?, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ?",
        )
        .run(JSON.stringify(remaining), guildId);
      audit(database, guildId, message.author.id, "prefix_removed", null, { prefix });
    })();
    await message.reply(`Additional prefix \`${prefix}\` removed.`);
    return;
  }

  await message.reply("Use `prefix`, `prefix set <prefix>`, `prefix reset`, `prefix add <prefix>`, or `prefix remove <prefix>`.");
}

async function noPrefixCommand(message, context, args) {
  const { database } = context;
  const guildId = message.guild.id;
  ensureSettings(database, guildId);
  const subcommand = args[0]?.toLowerCase();
  const userArgument = ["remove", "check"].includes(subcommand) ? args[1] : args[0];
  const userId = parseUserId(message, userArgument);

  if (subcommand === "list") {
    const users = database
      .prepare("SELECT user_id FROM no_prefix_grants WHERE guild_id = ? ORDER BY created_at, user_id")
      .all(guildId);
    await message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(primary)
          .setTitle("No-Prefix Access")
          .setDescription(users.length ? users.map(({ user_id }) => `<@${user_id}>`).join("\n") : "No users have no-prefix access."),
      ],
    });
    return;
  }

  if (subcommand === "check") {
    if (!userId) {
      await message.reply("Mention a user to check.");
      return;
    }
    const granted = database
      .prepare("SELECT 1 FROM no_prefix_grants WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId);
    await message.reply(`<@${userId}> ${granted ? "has" : "does not have"} no-prefix access in this server.`);
    return;
  }

  if (subcommand === "remove") {
    if (!userId) {
      await message.reply("Mention a user to remove.");
      return;
    }
    const removed = database.transaction(() => {
      const result = database
        .prepare("DELETE FROM no_prefix_grants WHERE guild_id = ? AND user_id = ?")
        .run(guildId, userId);
      if (result.changes) {
        audit(database, guildId, message.author.id, "no_prefix_removed", userId, {});
      }
      return result.changes;
    })();
    await message.reply(removed ? `Removed no-prefix access from <@${userId}>.` : "That user did not have no-prefix access.");
    return;
  }

  if (subcommand === "reset") {
    const users = database
      .prepare("SELECT user_id FROM no_prefix_grants WHERE guild_id = ?")
      .all(guildId);
    database.transaction(() => {
      database.prepare("DELETE FROM no_prefix_grants WHERE guild_id = ?").run(guildId);
      for (const { user_id: id } of users) {
        audit(database, guildId, message.author.id, "no_prefix_removed", id, { reset: true });
      }
    })();
    await message.reply(`Removed no-prefix access from ${users.length} user(s).`);
    return;
  }

  if (!userId) {
    await message.reply("Mention a user to grant no-prefix access.");
    return;
  }
  const inserted = database.transaction(() => {
    const result = database
      .prepare(
        "INSERT OR IGNORE INTO no_prefix_grants (guild_id, user_id, granted_by) VALUES (?, ?, ?)",
      )
      .run(guildId, userId, message.author.id);
    if (result.changes) {
      audit(database, guildId, message.author.id, "no_prefix_granted", userId, {});
    }
    return result.changes;
  })();
  await message.reply(
    inserted
      ? `Granted no-prefix access to <@${userId}> in this server. This does not grant any additional permissions.`
      : "That user already has no-prefix access.",
  );
}

function makeCommand(name, description, execute, usage) {
  return {
    name,
    category: "Server Management",
    description,
    execute,
    usage,
    example: usage,
    requiredPermissions: name === "prefix" ? [] : ["server:manage"],
    authorize:
      name === "prefix"
        ? async (context, args) =>
            !["set", "reset", "add", "remove"].includes(args[0]?.toLowerCase()) ||
            (await hasPermission("server:manage", context))
        : undefined,
    helpDetails:
      name === "prefix"
        ? async (context) =>
            (await hasPermission("server:manage", context))
              ? { description, usage, example: usage }
              : {
                  description: "Display this server's current command prefix.",
                  usage: "prefix",
                  example: "prefix",
                }
        : undefined,
    scope: "guild",
    cooldownMs: 1_000,
  };
}

export function createPrefixCommands() {
  return [
    makeCommand(
      "prefix",
      "Display or manage this server's command prefixes.",
      prefixCommand,
      "prefix [set|reset|add|remove]",
    ),
    makeCommand(
      "noprefix",
      "Grant and manage this server's individual no-prefix access.",
      noPrefixCommand,
      "noprefix @user | remove @user | list | check @user | reset",
    ),
  ];
}
