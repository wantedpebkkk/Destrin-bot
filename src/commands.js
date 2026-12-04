import { createGeneralCommands } from "./general-commands.js";
import { createAuthorityCommands } from "./authority-commands.js";
import { createModerationCommands } from "./moderation-commands.js";
import { createAutoModCommands } from "./automod.js";
import { createLoggingCommands } from "./logging.js";
import { createSecurityCommands } from "./security.js";
import { isCommandAuthorized } from "./permissions.js";
import { createPrefixCommands } from "./prefix-commands.js";
import { createRegistry } from "./registry.js";

export function createCommandRegistry(client, options = {}) {
  return createRegistry([
    ...createGeneralCommands(client, options),
    ...createPrefixCommands(),
    ...createAuthorityCommands(),
    ...createModerationCommands(),
    ...createAutoModCommands(),
    ...createLoggingCommands(),
    ...createSecurityCommands(),
  ]);
}

function getConfiguredPrefixes(message, database, defaultPrefix) {
  if (!message.guild || !database) {
    return [defaultPrefix];
  }
  const settings = database
    .prepare("SELECT command_prefix, additional_prefixes, additional_prefixes_enabled FROM guild_settings WHERE guild_id = ?")
    .get(message.guild.id);
  if (!settings) {
    return [defaultPrefix];
  }
  const extras = settings.additional_prefixes_enabled
    ? JSON.parse(settings.additional_prefixes)
    : [];
  return [...new Set([settings.command_prefix || defaultPrefix, ...extras])].sort(
    (left, right) => right.length - left.length,
  );
}

function parseCommand(content) {
  const match = content.trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!match) {
    return null;
  }
  return {
    name: match[1].toLowerCase(),
    rawArgs: match[2] ?? "",
    args: match[2]?.trim().split(/\s+/).filter(Boolean) ?? [],
  };
}

function hasNoPrefixGrant(database, guildId, userId) {
  return Boolean(
    database
      .prepare("SELECT 1 FROM no_prefix_grants WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId),
  );
}

export function createMessageHandler({
  registry,
  database,
  defaultPrefix = "?",
  ownerId = null,
  client,
  supportUrl,
  clock = Date.now,
}) {
  const cooldowns = new Map();
  return async function handleMessage(message) {
    if (message.author.bot || !message.content) {
      return false;
    }

    const prefixes = getConfiguredPrefixes(message, database, defaultPrefix);
    const matchedPrefix = prefixes.find((prefix) => message.content.startsWith(prefix));
    let parsed;
    let usedPrefix = matchedPrefix;

    if (matchedPrefix) {
      parsed = parseCommand(message.content.slice(matchedPrefix.length));
    } else if (
      message.guild &&
      database &&
      hasNoPrefixGrant(database, message.guild.id, message.author.id)
    ) {
      parsed = parseCommand(message.content);
      if (!parsed || !registry.get(parsed.name)) {
        return;
      }
      usedPrefix = "";
    } else {
      return false;
    }

    if (!parsed) {
      return false;
    }
    const command = registry.get(parsed.name);
    if (!command) {
      return false;
    }

    const context = {
      client,
      command,
      database,
      defaultPrefix,
      ownerId: typeof ownerId === "function" ? ownerId() : ownerId,
      prefix: usedPrefix || prefixes[0] || defaultPrefix,
      prefixes,
      rawArgs: parsed.rawArgs,
      registry,
      supportUrl,
    };
    if (!(await isCommandAuthorized(command, { ...context, message }, parsed.args))) {
      await message.reply("You are not authorized to use that command.");
      return true;
    }
    if (command.availability === "unavailable") {
      await command.execute(message, context, parsed.args);
      return true;
    }

    const cooldownMs = command.cooldownMs ?? 0;
    const cooldownKey = `${message.guild?.id ?? "dm"}:${message.author.id}:${command.name}`;
    const now = clock();
    const expiresAt = cooldowns.get(cooldownKey) ?? 0;
    if (expiresAt > now) {
      await message.reply(`Please wait ${((expiresAt - now) / 1000).toFixed(1)}s before using that command again.`);
      return true;
    }
    if (cooldownMs > 0) {
      cooldowns.set(cooldownKey, now + cooldownMs);
    }

    await command.execute(message, context, parsed.args);
    return true;
  };
}
