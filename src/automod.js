import { createHash } from "node:crypto";
import { EmbedBuilder } from "discord.js";
import { isCommandAuthorized } from "./permissions.js";

const COLOR = 0x151b2b;
const ERROR_COLOR = 0x9b3d58;
const SNOWFLAKE = /^\d{15,20}$/;
const MODULES = {
  bad_words: { action: "delete", enabled: false, terms: [] },
  spam: { action: "timeout", enabled: false, count: 6, windowSeconds: 8, timeoutSeconds: 60 },
  duplicate: { action: "delete", enabled: false, count: 3, windowSeconds: 30 },
  caps: { action: "delete", enabled: false, minLength: 16, ratio: 0.8 },
  emoji: { action: "delete", enabled: false, maxCount: 10 },
  mass_mentions: { action: "delete", enabled: false, maxCount: 5 },
  invites: { action: "delete", enabled: false },
  suspicious_links: { action: "delete", enabled: false },
  advertisements: { action: "delete", enabled: false },
  attachments: { action: "delete", enabled: false, maxSizeMb: 8, extensions: [] },
};
const NUMERIC_SETTING_RANGES = {
  spam: { count: [2, 20], windowSeconds: [2, 60], timeoutSeconds: [60, 2_419_200] },
  duplicate: { count: [2, 20], windowSeconds: [2, 60] },
  caps: { minLength: [5, 500] },
  emoji: { maxCount: [1, 100] },
  mass_mentions: { maxCount: [1, 50] },
  attachments: { maxSizeMb: [1, 100] },
};
const ACTIONS = new Set(["warn", "delete", "timeout"]);
const MAX_LIST_ENTRIES = 1_000;
const MAX_ACTION_ATTEMPTS = 3;
const HISTORY_RETENTION_MS = 60_000;
const MAX_RETRY_DELAY_MS = 30_000;

function defaultConfig() {
  return Object.fromEntries(
    Object.entries(MODULES).map(([name, settings]) => [name, { ...settings, terms: [], extensions: [] }]),
  );
}

function readConfig(database, guildId) {
  const row = database.prepare(
    "SELECT enabled, config_json FROM automod_settings WHERE guild_id = ?",
  ).get(guildId);
  if (!row) {
    return null;
  }
  let config;
  try {
    config = JSON.parse(row.config_json);
  } catch {
    config = {};
  }
  const modules = defaultConfig();
  for (const [name, defaults] of Object.entries(modules)) {
    const stored = config[name];
    if (stored && typeof stored === "object") {
      modules[name] = { ...defaults, ...stored };
      modules[name].enabled = stored.enabled === true;
      modules[name].action = ACTIONS.has(stored.action) ? stored.action : defaults.action;
      for (const [setting, range] of Object.entries(NUMERIC_SETTING_RANGES[name] ?? {})) {
        const value = stored[setting];
        modules[name][setting] = Number.isInteger(value) && value >= range[0] && value <= range[1]
          ? value
          : defaults[setting];
      }
      if (name === "caps") {
        modules[name].ratio = typeof stored.ratio === "number" &&
          Number.isFinite(stored.ratio) && stored.ratio >= 0.5 && stored.ratio <= 1
          ? stored.ratio
          : defaults.ratio;
      }
      modules[name].terms = Array.isArray(modules[name].terms)
        ? modules[name].terms.filter((term) => typeof term === "string" && term.length <= 100).slice(0, 100)
        : [];
      modules[name].extensions = Array.isArray(modules[name].extensions)
        ? [...new Set(modules[name].extensions
          .filter((extension) => typeof extension === "string" && /^[a-z0-9]{1,10}$/i.test(extension))
          .map((extension) => extension.toLowerCase()))].slice(0, 20)
        : [];
    }
  }
  return { enabled: row.enabled === 1, modules };
}

function ensureSettings(database, guildId) {
  database.prepare("INSERT OR IGNORE INTO guild_settings (guild_id) VALUES (?)").run(guildId);
  database.prepare(
    "INSERT OR IGNORE INTO automod_settings (guild_id, config_json) VALUES (?, ?)",
  ).run(guildId, JSON.stringify(defaultConfig()));
  return readConfig(database, guildId);
}

function saveConfig(database, guildId, config) {
  database.prepare(
    `UPDATE automod_settings SET enabled = ?, config_json = ?, updated_at = CURRENT_TIMESTAMP
     WHERE guild_id = ?`,
  ).run(config.enabled ? 1 : 0, JSON.stringify(config.modules), guildId);
}

function audit(database, message, action, details) {
  database.prepare(
    "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
  ).run(
    message.guild.id,
    message.client?.user?.id ?? "system:automod",
    action,
    message.author.id,
    JSON.stringify(details),
  );
}

function listEntries(database, guildId, listType, { limit, offset = 0 } = {}) {
  if (limit) {
    return database.prepare(
      "SELECT entry_type, value FROM automod_lists WHERE guild_id = ? AND list_type = ? ORDER BY entry_type, value LIMIT ? OFFSET ?",
    ).all(guildId, listType, limit, offset);
  }
  return database.prepare(
    "SELECT entry_type, value FROM automod_lists WHERE guild_id = ? AND list_type = ? ORDER BY entry_type, value",
  ).all(guildId, listType);
}

function matchListEntries(message, entries) {
  const roleIds = [...(message.member?.roles?.cache?.keys?.() ?? [])];
  return entries.some(({ entry_type: type, value }) => {
    if (type === "user") return value === message.author.id;
    if (type === "role") return roleIds.includes(value);
    if (type === "channel") return value === message.channel.id;
    return false;
  });
}

function detectBlacklist(content, entries) {
  const lower = content.toLowerCase();
  return entries.find(({ entry_type: type, value }) => {
    if (type === "term") return lower.includes(value.toLowerCase());
    if (type === "domain") {
      const domain = value.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const hosts = content.matchAll(/(?:^|[^a-z0-9.-])((?:[a-z0-9-]+\.)+[a-z0-9-]+)(?=$|[^a-z0-9.-])/gi);
      for (const match of hosts) {
        const hostname = match[1].toLowerCase().replace(/\.$/, "");
        if (hostname === domain || hostname.endsWith(`.${domain}`)) return true;
      }
      return false;
    }
    return false;
  }) ?? null;
}

function normalizeDomain(value) {
  const domain = value.toLowerCase().replace(/\.$/, "");
  const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
  if (
    domain.length > 253 ||
    !new RegExp(`^(?:${label}\\.)+${label}$`).test(domain)
  ) {
    throw new Error("Provide a hostname such as example.com without a scheme, port, or path.");
  }
  return domain;
}

function hashMessageContent(content) {
  return createHash("sha256").update(String(content ?? "").trim().toLowerCase()).digest("hex");
}

function historyFor(message, now, database, config) {
  const modules = ["spam", "duplicate"].filter((name) => config.modules[name]?.enabled);
  const contentHash = hashMessageContent(message.content);
  return database.transaction(() => {
    database.prepare(
      "DELETE FROM automod_message_history WHERE occurred_at < ?",
    ).run(now - HISTORY_RETENTION_MS);

    const history = {};
    for (const moduleName of modules) {
      database.prepare(
        `INSERT OR IGNORE INTO automod_message_history
         (guild_id, user_id, module, message_id, content_hash, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        message.guild.id,
        message.author.id,
        moduleName,
        message.id,
        contentHash,
        now,
      );
      const windowStart = now - config.modules[moduleName].windowSeconds * 1_000;
      history[moduleName] = database.prepare(
        `SELECT occurred_at, content_hash FROM automod_message_history
         WHERE guild_id = ? AND user_id = ? AND module = ?
         AND occurred_at >= ? AND occurred_at <= ?
         ORDER BY occurred_at`,
      ).all(message.guild.id, message.author.id, moduleName, windowStart, now)
        .map(({ occurred_at: at, content_hash: hash }) => ({ at, contentHash: hash }));
    }
    return history;
  }).immediate();
}

function suspiciousLink(content) {
  const links = content.match(/https?:\/\/[^\s<>()]+/gi) ?? [];
  return links.some((link) => {
    try {
      const url = new URL(link);
      const host = url.hostname.toLowerCase();
      return Boolean(
        url.username ||
        url.password ||
        host.startsWith("xn--") ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
        ["bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd"].includes(host),
      );
    } catch {
      return false;
    }
  });
}

function countEmojis(content) {
  const custom = content.match(/<a?:[a-zA-Z0-9_]{2,32}:\d{15,20}>/g)?.length ?? 0;
  const unicode = [...content.matchAll(/\p{Extended_Pictographic}/gu)].length;
  return custom + unicode;
}

function matchesModule(name, config, message, recent, blacklist, now) {
  const content = message.content ?? "";
  const lower = content.toLowerCase();
  if (name === "bad_words") {
    return config.terms.some((term) => term && lower.includes(term.toLowerCase())) ||
      blacklist?.entry_type === "term";
  }
  if (name === "spam") {
    return recent.filter((entry) => now - entry.at <= config.windowSeconds * 1000).length >= config.count;
  }
  if (name === "duplicate") {
    const duplicateCount = recent.filter((entry) =>
      (entry.contentHash ?? (entry.content ? hashMessageContent(entry.content) : "")) === hashMessageContent(content) &&
      now - entry.at <= config.windowSeconds * 1000,
    ).length;
    return duplicateCount >= config.count;
  }
  if (name === "caps") {
    const letters = content.match(/[A-Za-z]/g) ?? [];
    const uppercase = content.match(/[A-Z]/g) ?? [];
    return letters.length >= config.minLength && uppercase.length / letters.length >= config.ratio;
  }
  if (name === "emoji") return countEmojis(content) > config.maxCount;
  if (name === "mass_mentions") {
    const mentions = content.match(/<@!?\d{15,20}>|<@&\d{15,20}>|@everyone|@here/g) ?? [];
    return mentions.length > config.maxCount;
  }
  if (name === "invites") return /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[a-z0-9-]+/i.test(content);
  if (name === "suspicious_links") return suspiciousLink(content) || blacklist?.entry_type === "domain";
  if (name === "advertisements") {
    return blacklist?.entry_type === "term" ||
      /\b(?:buy now|limited time offer|free crypto|earn money fast|click here to buy)\b/i.test(content);
  }
  if (name === "attachments") {
    const attachments = [...(message.attachments?.values?.() ?? [])];
    if (!attachments.length) return false;
    return attachments.some((attachment) => {
      if (attachment.size > config.maxSizeMb * 1024 * 1024) return true;
      const allowed = config.extensions;
      return allowed.length > 0 && !allowed.includes(attachment.name?.split(".").pop()?.toLowerCase());
    });
  }
  return false;
}

export function detectAutoModModules(message, config, { now = Date.now(), recent = [] } = {}) {
  if (!config?.enabled) return [];
  const content = message.content ?? "";
  const blacklisted = detectBlacklist(content, message.blacklistEntries ?? []);
  const defaultHistory = Array.isArray(recent)
    ? recent.length ? recent : [{ at: now, content: content.trim().toLowerCase() }]
    : null;
  return Object.entries(config.modules)
    .filter(([name, settings]) => {
      const moduleHistory = Array.isArray(recent)
        ? defaultHistory
        : recent[name] ?? [{ at: now, content: content.trim().toLowerCase() }];
      return settings.enabled && matchesModule(name, settings, message, moduleHistory, blacklisted, now);
    })
    .map(([name]) => name);
}

async function applyAction(message, moduleName, action, settings) {
  const reason = `Destrin AutoMod: ${moduleName.replaceAll("_", " ")}`;
  if (action === "delete") {
    await message.delete();
    return "deleted";
  }
  if (action === "timeout") {
    if (!message.member?.moderatable || typeof message.member.timeout !== "function") {
      throw new Error("Member cannot be timed out by this bot.");
    }
    const seconds = Math.max(60, Math.min(28 * 24 * 60 * 60, Number(settings.timeoutSeconds) || 60));
    await message.member.timeout(seconds * 1000, reason);
    return "timed_out";
  }
  await message.reply({
    content: `Your message was flagged by this server's AutoMod rule: ${moduleName.replaceAll("_", " ")}.`,
    allowedMentions: { repliedUser: false },
  });
  return "warned";
}

function createAutoModCase(database, message, action, reason, durationMs) {
  const moderatorId = message.client?.user?.id ?? "system:automod";
  const expiresAt = durationMs
    ? new Date(Date.now() + durationMs).toISOString().slice(0, 19).replace("T", " ")
    : null;
  return database.transaction(() => {
    const result = database.prepare(
      `INSERT INTO moderation_cases
       (guild_id, target_id, moderator_id, action, reason, duration_ms, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(message.guild.id, message.author.id, moderatorId, action, reason, durationMs, expiresAt);
    const caseId = Number(result.lastInsertRowid);
    database.prepare(
      "INSERT INTO moderation_actions (guild_id, moderator_id, target_id, action, reason) VALUES (?, ?, ?, ?, ?)",
    ).run(message.guild.id, moderatorId, message.author.id, action, reason);
    database.prepare(
      "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, ?, ?)",
    ).run(
      message.guild.id,
      moderatorId,
      "automod_case_created",
      message.author.id,
      JSON.stringify({ caseId, action, reason, durationMs }),
    );
    if (expiresAt) {
      database.prepare(
        "INSERT INTO temporary_moderation (case_id, guild_id, target_id, action, expires_at, punishment_reason) VALUES (?, ?, ?, 'timeout', ?, ?)",
      ).run(caseId, message.guild.id, message.author.id, expiresAt, `Destrin AutoMod: ${reason}`);
    }
    return caseId;
  })();
}

async function notifyAutomodTarget(message, action, moduleName, durationSeconds, caseId) {
  const duration = durationSeconds ? `\nDuration: ${durationSeconds} seconds` : "";
  const content = [
    `A message in **${message.guild.name}** was moderated by Destrin.`,
    `Action: ${action}`,
    `Reason: AutoMod rule — ${moduleName.replaceAll("_", " ")}`,
    duration,
    `Case: #${caseId}`,
  ].filter(Boolean).join("\n");
  try {
    await message.author.send({ content, allowedMentions: { parse: [] } });
    return "delivered";
  } catch {
    return "failed";
  }
}

function claimEventModules(database, message, modules, now) {
  return database.transaction(() => {
    const claimed = [];
    for (const moduleName of modules) {
      const settings = readConfig(database, message.guild.id)?.modules[moduleName];
      if (!settings) continue;
      const result = database.prepare(
        `INSERT OR IGNORE INTO automod_events
         (guild_id, message_id, user_id, module, action, status)
         VALUES (?, ?, ?, ?, ?, 'processing')`,
      ).run(message.guild.id, message.id, message.author.id, moduleName, settings.action);
      if (result.changes) {
        claimed.push(moduleName);
        continue;
      }

      const existing = database.prepare(
        `SELECT status, attempt_count, retry_after_ms FROM automod_events
         WHERE guild_id = ? AND message_id = ? AND module = ?`,
      ).get(message.guild.id, message.id, moduleName);
      if (
        existing?.status === "failed" &&
        existing.retry_after_ms !== null &&
        existing.retry_after_ms <= now &&
        existing.attempt_count < MAX_ACTION_ATTEMPTS
      ) {
        const retry = database.prepare(
          `UPDATE automod_events SET status = 'processing', retry_after_ms = NULL,
           completed_at = NULL WHERE guild_id = ? AND message_id = ? AND module = ?
           AND status = 'failed' AND retry_after_ms <= ? AND attempt_count < ?`,
        ).run(message.guild.id, message.id, moduleName, now, MAX_ACTION_ATTEMPTS);
        if (retry.changes) claimed.push(moduleName);
      }
    }
    return claimed;
  }).immediate();
}

function recordActionAttempt(database, message, modules) {
  database.transaction(() => {
    const record = database.prepare(
      `UPDATE automod_events SET attempt_count = attempt_count + 1
       WHERE guild_id = ? AND message_id = ? AND module = ? AND status = 'processing'`,
    );
    for (const moduleName of modules) {
      record.run(message.guild.id, message.id, moduleName);
    }
  }).immediate();
}

function recordActionFailure(database, message, modules, error, retryAfterMs = null) {
  const messageText = String(error?.message ?? "Action failed").slice(0, 250);
  database.transaction(() => {
    const update = database.prepare(
      `UPDATE automod_events SET status = 'failed', last_error = ?, retry_after_ms = ?,
       result = ?, completed_at = CASE WHEN ? IS NULL THEN CURRENT_TIMESTAMP ELSE NULL END
       WHERE guild_id = ? AND message_id = ? AND module = ? AND status = 'processing'`,
    );
    for (const moduleName of modules) {
      update.run(
        messageText,
        retryAfterMs,
        JSON.stringify({ status: "failed", error: messageText, retryAfterMs }),
        retryAfterMs,
        message.guild.id,
        message.id,
        moduleName,
      );
    }
  }).immediate();
  return messageText;
}

export function recoverAutoModEvents(database) {
  return database.prepare(
    `UPDATE automod_events
     SET status = 'failed', retry_after_ms = NULL,
         last_error = 'Processing was interrupted; outcome is uncertain and was not replayed',
         result = '{"status":"failed","error":"Processing was interrupted; outcome is uncertain and was not replayed"}',
         completed_at = CURRENT_TIMESTAMP
     WHERE status = 'processing'`,
  ).run();
}

export async function handleAutoModMessage(message, database, {
  clock = Date.now,
  sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
} = {}) {
  if (!message.guild || message.author?.bot || !database || (!message.content && !message.attachments?.size)) {
    return [];
  }
  const config = readConfig(database, message.guild.id);
  if (!config?.enabled) return [];

  const whitelist = listEntries(database, message.guild.id, "whitelist");
  if (matchListEntries(message, whitelist)) return [];
  const blacklistEntries = listEntries(database, message.guild.id, "blacklist");
  const now = clock();
  const recent = historyFor(message, now, database, config);
  const matches = detectAutoModModules(
    { ...message, blacklistEntries },
    config,
    { now, recent },
  );
  let claimedModules = claimEventModules(database, message, matches, now);
  if (!claimedModules.length) return [];

  let outcome = null;
  let moduleName;
  let action;
  let reason;
  let durationSeconds;
  for (;;) {
    const priority = { warn: 0, delete: 1, timeout: 2 };
    moduleName = claimedModules.reduce((strongest, candidate) =>
      priority[config.modules[candidate].action] > priority[config.modules[strongest].action]
        ? candidate
        : strongest,
    );
    const settings = config.modules[moduleName];
    action = settings.action;
    reason = `AutoMod rule — ${moduleName.replaceAll("_", " ")}`;
    durationSeconds = action === "timeout"
      ? Math.max(60, Math.min(28 * 24 * 60 * 60, Number(settings.timeoutSeconds) || 60))
      : null;
    recordActionAttempt(database, message, claimedModules);
    try {
      const result = await applyAction(message, moduleName, action, settings);
      outcome = { status: "completed", result };
      break;
    } catch (error) {
      const attemptCount = database.prepare(
        `SELECT MAX(attempt_count) AS count FROM automod_events
         WHERE guild_id = ? AND message_id = ? AND module = ?`,
      ).get(message.guild.id, message.id, moduleName).count;
      const rateLimited = Number(error?.status ?? error?.statusCode) === 429;
      const retryAfterMs = Number(
        error?.retryAfter ?? Number(error?.rawError?.retry_after) * 1_000,
      );
      const serverDelayExceedsLimit =
        Number.isFinite(retryAfterMs) && retryAfterMs > MAX_RETRY_DELAY_MS;
      if (rateLimited && attemptCount < MAX_ACTION_ATTEMPTS && !serverDelayExceedsLimit) {
        const delay = Math.max(
          250 * (2 ** (attemptCount - 1)),
          Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 0,
        );
        const errorText = recordActionFailure(database, message, claimedModules, error, clock() + delay);
        await sleep(delay);
        claimedModules = claimEventModules(database, message, claimedModules, clock());
        if (claimedModules.length) continue;
        outcome = { status: "failed", result: errorText, attempts: attemptCount };
      } else {
        const failure = serverDelayExceedsLimit
          ? new Error(`${error?.message ?? "Rate limited"}; server retry delay exceeds the safe retry limit`)
          : error;
        const errorText = recordActionFailure(database, message, claimedModules, failure);
        outcome = { status: "failed", result: errorText, attempts: attemptCount };
      }
      break;
    }
  }
  if (outcome.status === "completed") {
    try {
      const caseAction = action === "timeout" || action === "warn" ? action : `automod_${action}`;
      const caseId = createAutoModCase(
        database,
        message,
        caseAction,
        reason,
        durationSeconds ? durationSeconds * 1000 : null,
      );
      outcome.caseId = caseId;
      outcome.dmDelivery = await notifyAutomodTarget(message, action, moduleName, durationSeconds, caseId);
    } catch (error) {
      outcome.persistenceError = String(error?.message ?? "Case persistence failed").slice(0, 250);
    }
  }
  database.transaction(() => {
    const complete = database.prepare(
      `UPDATE automod_events SET status = ?, result = ?, last_error = NULL,
       retry_after_ms = NULL, completed_at = CURRENT_TIMESTAMP
       WHERE guild_id = ? AND message_id = ? AND module = ? AND status = 'processing'`,
    );
    for (const matchedModule of claimedModules) {
      complete.run(
        outcome.status,
        JSON.stringify({ ...outcome, action, matchedModules: claimedModules }),
        message.guild.id,
        message.id,
        matchedModule,
      );
    }
  }).immediate();
  audit(
    database,
    message,
    outcome.status === "completed" ? "automod_action" : "automod_action_failed",
    { action, matchedModules: claimedModules, messageId: message.id, ...outcome },
  );
  return claimedModules.map((name) => ({ module: name, ...outcome }));
}

function messageTarget(message, type, value) {
  const mentioned = {
    user: message.mentions?.users?.first?.(),
    role: message.mentions?.roles?.first?.(),
    channel: message.mentions?.channels?.first?.(),
  }[type];
  const match = value?.match(/^<?(?:@!?|@&|#)?(\d{15,20})>?$/);
  const id = mentioned && value === mentioned.toString() ? mentioned.id : match?.[1];
  return id && SNOWFLAKE.test(id) ? id : null;
}

function reply(message, title, description, color = COLOR) {
  return message.reply({
    embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)],
  });
}

function auditConfig(database, message, action, details) {
  database.prepare(
    "INSERT INTO audit_log (guild_id, actor_id, action, target_id, details) VALUES (?, ?, ?, NULL, ?)",
  ).run(message.guild.id, message.author.id, action, JSON.stringify(details));
}

function configureModule(moduleName, module, setting, value) {
  if (!module) throw new Error("Unknown AutoMod module.");
  if (setting === "enabled") {
    if (!["true", "false"].includes(value)) throw new Error("Use true or false for enabled.");
    module.enabled = value === "true";
    return;
  }
  if (setting === "action") {
    if (!ACTIONS.has(value)) throw new Error("Actions must be warn, delete, or timeout.");
    module.action = value;
    return;
  }
  if (moduleName === "attachments" && setting === "extensions") {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Provide comma-separated file extensions, such as png,jpg,pdf.");
    }
    const extensions = value.split(",").map((extension) => extension.trim().toLowerCase().replace(/^\./, ""));
    if (
      extensions.length > 20 ||
      extensions.some((extension) => !/^[a-z0-9]{1,10}$/.test(extension))
    ) {
      throw new Error("Provide up to 20 comma-separated file extensions, each 1–10 letters or numbers.");
    }
    module.extensions = [...new Set(extensions)];
    return;
  }
  const normalizedSetting = setting?.replaceAll("_", "").toLowerCase();
  const configKey = Object.keys(module).find(
    (key) => key.replaceAll("_", "").toLowerCase() === normalizedSetting,
  );
  if (!configKey) throw new Error("That setting cannot be configured for this module.");
  const validRange = NUMERIC_SETTING_RANGES[moduleName]?.[configKey];
  if (configKey === "ratio" && moduleName === "caps") {
    const ratio = Number(value);
    if (!Number.isFinite(ratio) || ratio < 0.5 || ratio > 1) throw new Error("Caps ratio must be between 0.5 and 1.");
    module.ratio = ratio;
    return;
  }
  if (!validRange) throw new Error("That setting cannot be configured for this module.");
  const numericValue = Number(value);
  if (!Number.isInteger(numericValue) || numericValue < validRange[0] || numericValue > validRange[1]) {
    throw new Error(`Use a whole number from ${validRange[0]} to ${validRange[1]}.`);
  }
  module[configKey] = numericValue;
}

async function executeAutoMod(message, context, args) {
  const database = context.database;
  const guildId = message.guild.id;
  const subcommand = args[0]?.toLowerCase();
  const config = ensureSettings(database, guildId);

  if (subcommand === "enable" || subcommand === "disable") {
    config.enabled = subcommand === "enable";
    saveConfig(database, guildId, config);
    auditConfig(database, message, `automod_${subcommand}`, {});
    await reply(message, "AutoMod Updated", `AutoMod is now **${subcommand === "enable" ? "enabled" : "disabled"}**.`);
    return;
  }

  if (subcommand === "status") {
    const modules = Object.entries(config.modules)
      .map(([name, settings]) => `• **${name}** — ${settings.enabled ? "on" : "off"} · ${settings.action}`)
      .join("\n");
    await reply(message, `AutoMod — ${config.enabled ? "Enabled" : "Disabled"}`, modules);
    return;
  }

  if (subcommand === "config") {
    const [, moduleName, setting, value] = args;
    if (!moduleName) {
      await reply(message, "AutoMod Configuration", "Use `automod config <module> <setting> <value>`. Settings include `enabled`, `action`, and module thresholds.");
      return;
    }
    const module = config.modules[moduleName.toLowerCase()];
    configureModule(moduleName.toLowerCase(), module, setting?.toLowerCase(), value?.toLowerCase());
    saveConfig(database, guildId, config);
    auditConfig(database, message, "automod_config_updated", { module: moduleName, setting, value });
    await reply(message, "AutoMod Configuration Saved", `${moduleName}.${setting} is now **${value}**.`);
    return;
  }

  if (subcommand === "test") {
    const moduleName = args[1]?.toLowerCase();
    const sample = args.slice(2).join(" ");
    if (!config.modules[moduleName]) throw new Error("Choose a supported AutoMod module.");
    if (!sample) throw new Error("Provide sample message text to test this module.");
    const testConfig = { enabled: true, modules: Object.fromEntries(
      Object.entries(config.modules).map(([name, settings]) => [name, { ...settings, enabled: name === moduleName }]),
    ) };
    const matches = detectAutoModModules({
      content: sample,
      guild: message.guild,
      author: { id: message.author.id, bot: false },
      channel: message.channel,
      attachments: new Map(),
      blacklistEntries: listEntries(database, guildId, "blacklist"),
    }, testConfig);
    await reply(message, "AutoMod Rule Test", matches.includes(moduleName) ? `The sample **matches ${moduleName}**. No action was taken.` : `The sample does not match ${moduleName}. No action was taken.`);
    return;
  }

  if (["whitelist", "blacklist"].includes(subcommand)) {
    const [operation, type] = [args[1]?.toLowerCase(), args[2]?.toLowerCase()];
    const listType = subcommand;
    if (operation === "list") {
      const page = args[2] === undefined ? 1 : Number(args[2]);
      if (!Number.isInteger(page) || page < 1 || page > Math.ceil(MAX_LIST_ENTRIES / 25)) {
        throw new Error(`Choose a list page from 1 to ${Math.ceil(MAX_LIST_ENTRIES / 25)}.`);
      }
      const entries = listEntries(database, guildId, listType, { limit: 25, offset: (page - 1) * 25 });
      await reply(message, `AutoMod ${listType}`, entries.length
        ? `Page ${page}\n${entries.map(({ entry_type, value }) => `• ${entry_type}: \`${value}\``).join("\n")}`
        : "No entries configured on this page.");
      return;
    }
    const allowedTypes = listType === "whitelist" ? ["user", "role", "channel"] : ["term", "domain"];
    if (!["add", "remove"].includes(operation) || !allowedTypes.includes(type)) {
      throw new Error(`Use automod ${listType} add|remove ${allowedTypes.join("|")} <value>, or automod ${listType} list.`);
    }
    const rawValue = args.slice(3).join(" ").trim();
    let value = ["user", "role", "channel"].includes(type)
      ? messageTarget(message, type, rawValue)
      : rawValue;
    if (type === "domain" && value) value = normalizeDomain(value);
    if (type === "term") value = value.toLowerCase();
    if (!value || value.length > 100 || (["user", "role", "channel"].includes(type) && !SNOWFLAKE.test(value))) {
      throw new Error("Provide a valid user, role, or channel mention/ID, or a text/domain value up to 100 characters.");
    }
    if (operation === "add" && type === "user" &&
        !(await message.guild.members.fetch(value).catch(() => null))) {
      throw new Error("That user is not a member of this server.");
    }
    if (operation === "add" && type === "role" &&
        !(await message.guild.roles.fetch(value).catch(() => null))) {
      throw new Error("That role does not belong to this server.");
    }
    if (operation === "add" && type === "channel" &&
        !(await message.guild.channels.fetch(value).catch(() => null))) {
      throw new Error("That channel does not belong to this server.");
    }
    if (operation === "add") {
      const exists = database.prepare(
        "SELECT 1 FROM automod_lists WHERE guild_id = ? AND list_type = ? AND entry_type = ? AND value = ?",
      ).get(guildId, listType, type, value);
      const count = database.prepare(
        "SELECT COUNT(*) AS count FROM automod_lists WHERE guild_id = ? AND list_type = ?",
      ).get(guildId, listType).count;
      if (!exists && count >= MAX_LIST_ENTRIES) {
        throw new Error(`Each ${listType} is limited to ${MAX_LIST_ENTRIES} entries.`);
      }
    }
    const query = operation === "add"
      ? "INSERT OR IGNORE INTO automod_lists (guild_id, list_type, entry_type, value, added_by) VALUES (?, ?, ?, ?, ?)"
      : "DELETE FROM automod_lists WHERE guild_id = ? AND list_type = ? AND entry_type = ? AND value = ?";
    const changeList = database.transaction(() => {
      if (operation === "add") {
        const exists = database.prepare(
          "SELECT 1 FROM automod_lists WHERE guild_id = ? AND list_type = ? AND entry_type = ? AND value = ?",
        ).get(guildId, listType, type, value);
        const count = database.prepare(
          "SELECT COUNT(*) AS count FROM automod_lists WHERE guild_id = ? AND list_type = ?",
        ).get(guildId, listType).count;
        if (!exists && count >= MAX_LIST_ENTRIES) {
          throw new Error(`Each ${listType} is limited to ${MAX_LIST_ENTRIES} entries.`);
        }
      }
      const result = database.prepare(query).run(
        guildId,
        listType,
        type,
        value,
        ...(operation === "add" ? [message.author.id] : []),
      );
      auditConfig(database, message, `automod_${listType}_${operation}`, { type, value });
      return result;
    }).immediate();
    const result = changeList();
    await reply(message, "AutoMod List Updated", `${result.changes ? "Saved" : "No change"}: ${type} \`${value}\` ${operation === "add" ? "added to" : "removed from"} ${listType}.`);
    return;
  }

  throw new Error("Use `automod enable`, `automod disable`, `automod config`, `automod whitelist`, `automod blacklist`, `automod test`, or `automod status`.");
}

export function createAutoModCommands() {
  return [{
    name: "automod",
    category: "Server Management",
    description: "Configure persistent server-specific message filtering.",
    usage: "automod <enable|disable|config|whitelist|blacklist|test|status>",
    example: "automod status",
    requiredPermissions: ["server:manage"],
    scope: "guild",
    cooldownMs: 1_000,
    execute: async (message, context, args) => {
      try {
        await executeAutoMod(message, context, args);
      } catch (error) {
        await reply(message, "AutoMod Error", String(error?.message ?? "The AutoMod operation failed.").slice(0, 300), ERROR_COLOR);
      }
    },
    authorize: async (context) => isCommandAuthorized(
      { requiredPermissions: ["server:manage"], scope: "guild" },
      context,
    ),
  }];
}

export function resetAutoModHistory() {
  // History is persisted and expires by timestamp; retained for test compatibility.
}
