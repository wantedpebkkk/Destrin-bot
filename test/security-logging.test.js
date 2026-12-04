import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/database.js";
import {
  handleSecurityAuditEvent,
  handleSecurityMemberJoin,
  handleSecurityMessage,
  createSecurityCommands,
} from "../src/security.js";
import { createLoggingCommands, sendGuildLog } from "../src/logging.js";
import { createCommandRegistry } from "../src/commands.js";
import { PermissionFlagsBits } from "discord.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GUILD_ID = "123456789012345";
const OWNER_ID = "223456789012345";

function harness() {
  const database = openDatabase(":memory:");
  const delivered = [];
  const channels = new Map();
  const client = {
    database,
    channels: {
      fetch: async (id) => channels.get(id) ?? null,
    },
    users: {
      fetch: async (id) => ({ id }),
    },
  };
  const guild = {
    id: GUILD_ID,
    ownerId: OWNER_ID,
    channels: {
      fetch: async (id) => channels.get(id) ?? null,
    },
  };
  const message = {
    id: "323456789012345",
    guild,
    client,
    author: { id: OWNER_ID },
    member: { permissions: { has: () => true }, roles: { cache: new Map() } },
    mentions: { users: { first: () => null }, channels: { first: () => null } },
    replies: [],
    async reply(content) {
      this.replies.push(content);
    },
  };
  const context = { database, client, ownerId: OWNER_ID };
  return { database, delivered, channels, client, guild, message, context };
}

test("security commands persist module settings and protect actual server owner", async () => {
  const commands = createSecurityCommands();
  const state = harness();
  await commands.find((command) => command.name === "security").execute(state.message, state.context, ["enable"]);
  await commands.find((command) => command.name === "security").execute(
    state.message, state.context, ["config", "anti_channel_delete", "threshold", "1"],
  );
  const settings = state.database.prepare("SELECT enabled, config_json FROM security_settings WHERE guild_id = ?").get(GUILD_ID);
  assert.equal(settings.enabled, 1);
  assert.equal(JSON.parse(settings.config_json).anti_channel_delete.threshold, 1);

  const target = { id: OWNER_ID, user: { id: OWNER_ID }, roles: { highest: { comparePositionTo: () => 1 } }, moderatable: true };
  state.guild.members = { fetch: async () => target, me: { roles: { highest: { comparePositionTo: () => 1 } } } };
  await commands.find((command) => command.name === "quarantine")
    .execute(state.message, state.context, [`<@${OWNER_ID}>`]);
  assert.match(state.message.replies.at(-1).embeds[0].data.description, /server owner is protected/i);
});

test("security configuration validation and whitelist changes are audited", async () => {
  const commands = createSecurityCommands();
  const state = harness();
  await commands.find((command) => command.name === "security").execute(state.message, state.context, ["enable"]);
  await commands.find((command) => command.name === "security").execute(
    state.message, state.context, ["config", "anti_raid", "threshold", "999"],
  );
  assert.match(state.message.replies.at(-1).embeds[0].data.description, /1 to 100/);

  await commands.find((command) => command.name === "whitelist").execute(
    state.message, state.context, ["add", "<@423456789012345>"],
  );
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_whitelist").get().count, 1);
  assert.equal(state.database.prepare("SELECT action FROM audit_log ORDER BY id DESC LIMIT 1").get().action, "security_whitelist_add");
  await commands.find((command) => command.name === "whitelist").execute(
    state.message, state.context, ["remove", "<@423456789012345>"],
  );
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_whitelist").get().count, 0);
});

test("audit correlation requires one matching entry and duplicate gateway events are idempotent", async () => {
  const state = harness();
  await createSecurityCommands().find((command) => command.name === "security")
    .execute(state.message, state.context, ["enable"]);
  const now = Date.now();
  const target = { id: "523456789012345" };
  const entry = {
    target: { id: target.id },
    executor: { id: "623456789012345" },
    createdTimestamp: now,
  };
  state.guild.fetchAuditLogs = async () => ({ entries: new Map([["entry-1", entry]]) });
  const event = { ...target, guild: state.guild, createdTimestamp: now };
  const outcomes = await Promise.all([
    handleSecurityAuditEvent("ChannelDelete", event, state.client, state.database, { sleep: async () => {} }),
    handleSecurityAuditEvent("ChannelDelete", event, state.client, state.database, { sleep: async () => {} }),
  ]);
  const first = outcomes.find((outcome) => outcome.status !== "duplicate");
  assert.equal(first.status, "below_threshold");
  assert.equal(first.actorId, entry.executor.id);
  assert.equal(outcomes.filter((outcome) => outcome.status === "duplicate").length, 1);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_events").get().count, 1);

  const secondTarget = "823456789012345";
  state.guild.fetchAuditLogs = async () => ({ entries: new Map([["entry-2", {
    id: "entry-2",
    target: { id: secondTarget },
    executor: { id: entry.executor.id },
    createdTimestamp: now,
  }]]) });
  const thresholdResult = await handleSecurityAuditEvent(
    "ChannelDelete",
    { id: secondTarget, guild: state.guild },
    state.client,
    state.database,
    { sleep: async () => {}, eventTimestamp: now },
  );
  const thirdTarget = "923456789012345";
  state.guild.fetchAuditLogs = async () => ({ entries: new Map([["entry-3", {
    id: "entry-3",
    target: { id: thirdTarget },
    executor: { id: entry.executor.id },
    createdTimestamp: now,
  }]]) });
  const afterThreshold = await handleSecurityAuditEvent(
    "ChannelDelete",
    { id: thirdTarget, guild: state.guild },
    state.client,
    state.database,
    {
      sleep: async () => {},
      eventTimestamp: now,
    },
  );
  assert.equal(thresholdResult.status, "alerted");
  assert.equal(afterThreshold.status, "threshold_already_alerted");

  const ambiguous = { ...event, id: "723456789012345" };
  state.guild.fetchAuditLogs = async () => ({ entries: new Map([["1", entry], ["2", entry]]) });
  const unknown = await handleSecurityAuditEvent("ChannelDelete", ambiguous, state.client, state.database, {
    sleep: async () => {},
  });
  assert.equal(unknown.status, "alerted");
  assert.equal(state.database.prepare("SELECT attribution FROM security_events WHERE event_id = ?").get(ambiguous.id).attribution, "unknown");
});

test("security detectors persist spam counters, suppress duplicate messages and flag risk without asserting alts", async () => {
  const state = harness();
  const commands = createSecurityCommands();
  await commands.find((command) => command.name === "security").execute(state.message, state.context, ["enable"]);
  await commands.find((command) => command.name === "security").execute(
    state.message, state.context, ["config", "anti_spam", "threshold", "2"],
  );
  const message = (id) => ({
    id,
    guild: state.guild,
    author: { id: "823456789012345", bot: false },
    channel: { id: "923456789012345" },
    content: "ordinary message",
  });
  assert.equal((await handleSecurityMessage(message("1"), state.client, state.database)).status, "recorded");
  assert.equal((await handleSecurityMessage(message("2"), state.client, state.database)).status, "alerted");
  const count = state.database.prepare("SELECT COUNT(*) AS count FROM security_events WHERE event_type = 'anti_spam'").get().count;
  await handleSecurityMessage(message("2"), state.client, state.database);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_events WHERE event_type = 'anti_spam'").get().count, count);

  const member = {
    id: "823456789012345",
    guild: state.guild,
    joinedTimestamp: Date.now(),
    user: { bot: false, createdTimestamp: Date.now() - 60_000 },
  };
  const risk = handleSecurityMemberJoin(member, state.client, state.database);
  assert.deepEqual(risk.alerts, ["alt_account_risk"]);
  const riskEvent = state.database.prepare("SELECT outcome, details FROM security_events WHERE event_type = 'alt_account_risk'").get();
  assert.equal(riskEvent.outcome, "risk_signal_only");
  assert.match(riskEvent.details, /not verified/);
});

test("logging commands configure destinations and message content remains private by default", async () => {
  const state = harness();
  const sent = [];
  const channel = {
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => sent.push(payload),
  };
  state.channels.set("123456789012346", channel);
  state.message.mentions.channels.first = () => null;
  const commands = createLoggingCommands();
  await commands.find((command) => command.name === "logging").execute(
    state.message, state.context, ["setup", "messages", "123456789012346"],
  );
  const defaultPrivacy = await sendGuildLog(state.client, GUILD_ID, "messages", {
    sourceId: "message-delete:1",
    title: "Deleted",
    description: "Removed\nContent: private text",
    includeContent: true,
  });
  assert.equal(defaultPrivacy.status, "sent");
  assert.match(sent[0].embeds[0].data.description, /omitted by privacy settings/);
  await commands.find((command) => command.name === "logging").execute(
    state.message, state.context, ["config", "messages", "content", "on"],
  );
  await sendGuildLog(state.client, GUILD_ID, "messages", {
    sourceId: "message-delete:2",
    title: "Deleted",
    description: "Removed\nContent: visible text",
    includeContent: true,
  });
  assert.match(sent[1].embeds[0].data.description, /visible text/);
});

test("logging event claims prevent concurrent duplicate sends and delivery errors do not escape", async () => {
  const state = harness();
  const sent = [];
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const channel = {
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      await pending;
    },
  };
  state.channels.set("123456789012346", channel);
  state.database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run(GUILD_ID);
  state.database.prepare(
    "INSERT INTO logging_settings (guild_id, category, channel_id, enabled, updated_by) VALUES (?, 'bot', ?, 1, ?)",
  ).run(GUILD_ID, "123456789012346", OWNER_ID);
  const first = sendGuildLog(state.client, GUILD_ID, "bot", { sourceId: "same-event", title: "Event", description: "One" });
  const second = await sendGuildLog(state.client, GUILD_ID, "bot", { sourceId: "same-event", title: "Event", description: "One" });
  assert.equal(second.status, "duplicate");
  release();
  assert.equal((await first).status, "sent");
  assert.equal(sent.length, 1);
  state.channels.set("123456789012346", { isTextBased: () => true, send: async () => { throw new Error("offline"); } });
  const originalWarn = console.warn;
  console.warn = () => {};
  const failed = await sendGuildLog(state.client, GUILD_ID, "bot", { sourceId: "failed-event", title: "Event", description: "One" });
  console.warn = originalWarn;
  assert.equal(failed.status, "failed");
  assert.equal(state.database.prepare("SELECT status FROM logging_events WHERE source_id = 'failed-event'").get().status, "failed");
});

test("unauthorized logging commands cannot mutate destinations", async () => {
  const state = harness();
  state.message.author.id = "023456789012345";
  state.message.member.permissions.has = () => false;
  const logging = createLoggingCommands().find((command) => command.name === "logging");
  await logging.execute(state.message, state.context, ["setup", "members", "123456789012346"]);
  assert.match(state.message.replies.at(-1), /not authorized/i);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM logging_settings").get().count, 0);
});

test("unauthorized security commands cannot change server monitoring", async () => {
  const state = harness();
  state.message.author.id = "023456789012345";
  state.message.member.permissions.has = () => false;
  await createSecurityCommands().find((command) => command.name === "security")
    .execute(state.message, state.context, ["enable"]);
  assert.match(state.message.replies.at(-1), /not authorized/i);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_settings").get().count, 0);
});

test("whitelisted audit actors are recorded but do not trigger alerts", async () => {
  const state = harness();
  const commands = createSecurityCommands();
  await commands.find((command) => command.name === "security").execute(state.message, state.context, ["enable"]);
  await commands.find((command) => command.name === "security").execute(
    state.message, state.context, ["config", "anti_channel_delete", "threshold", "1"],
  );
  await commands.find((command) => command.name === "whitelist").execute(
    state.message, state.context, ["add", "<@623456789012345>"],
  );
  const now = Date.now();
  const targetId = "523456789012345";
  state.guild.fetchAuditLogs = async () => ({
    entries: new Map([["entry", {
      target: { id: targetId },
      executor: { id: "623456789012345" },
      createdTimestamp: now,
    }]]),
  });
  const result = await handleSecurityAuditEvent(
    "ChannelDelete",
    { id: targetId, guild: state.guild },
    state.client,
    state.database,
    { sleep: async () => {}, eventTimestamp: now },
  );
  assert.equal(result.status, "whitelisted");
});

test("channel overwrite events retain channel context without falsely attributing actors", async () => {
  const state = harness();
  await createSecurityCommands().find((command) => command.name === "security")
    .execute(state.message, state.context, ["enable"]);
  const event = { id: "523456789012345", guild: state.guild };
  state.guild.fetchAuditLogs = async () => {
    throw new Error("Overwrite target cannot be correlated reliably");
  };
  const first = await handleSecurityAuditEvent(
    "ChannelOverwriteUpdate", event, state.client, state.database,
    { eventTimestamp: 1_800_000_000_000, eventFingerprint: "permissions-a" },
  );
  const second = await handleSecurityAuditEvent(
    "ChannelOverwriteUpdate", event, state.client, state.database,
    { eventTimestamp: 1_800_000_000_000, eventFingerprint: "permissions-b" },
  );
  const duplicate = await handleSecurityAuditEvent(
    "ChannelOverwriteUpdate", event, state.client, state.database,
    { eventTimestamp: 1_800_000_000_000, eventFingerprint: "permissions-b" },
  );
  assert.equal(first.status, "alerted");
  assert.equal(second.status, "alerted");
  assert.equal(duplicate.status, "duplicate");
  const rows = state.database.prepare(
    "SELECT target_id, actor_id, attribution FROM security_events WHERE event_type = 'anti_permission_changes'",
  ).all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.target_id === event.id && row.actor_id === null && row.attribution === "unknown"));
});

test("quarantine is reversible and database failures preserve safe recovery state", async () => {
  const state = harness();
  const targetId = "523456789012345";
  let currentUntil = Date.now() + 60_000;
  const timeoutCalls = [];
  const target = {
    id: targetId,
    user: { id: targetId },
    roles: { highest: { comparePositionTo: () => -1 } },
    moderatable: true,
    get communicationDisabledUntilTimestamp() { return currentUntil; },
    async timeout(duration) {
      timeoutCalls.push(duration);
      currentUntil = duration ? Date.now() + duration : null;
    },
  };
  state.guild.members = {
    fetch: async () => target,
    me: { roles: { highest: { comparePositionTo: () => 1 } } },
  };
  const commands = createSecurityCommands();
  await commands.find((command) => command.name === "quarantine").execute(
    state.message, state.context, [`<@${targetId}>`],
  );
  assert.equal(timeoutCalls.length, 1);
  assert.ok(state.database.prepare("SELECT 1 FROM security_quarantines WHERE guild_id = ? AND user_id = ?").get(GUILD_ID, targetId));
  await commands.find((command) => command.name === "unquarantine").execute(
    state.message, state.context, [`<@${targetId}>`],
  );
  assert.equal(timeoutCalls.length, 2);
  assert.ok(timeoutCalls[1] > 0 && timeoutCalls[1] <= 60_000);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_quarantines").get().count, 0);

  state.database.exec(`CREATE TRIGGER reject_quarantine BEFORE INSERT ON security_quarantines BEGIN SELECT RAISE(FAIL, 'db unavailable'); END;`);
  timeoutCalls.length = 0;
  await commands.find((command) => command.name === "quarantine").execute(
    state.message, state.context, [`<@${targetId}>`],
  );
  assert.equal(timeoutCalls.length, 0);

  state.database.exec("DROP TRIGGER reject_quarantine");
  state.database.exec(`CREATE TRIGGER reject_quarantine_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'security_quarantined' BEGIN SELECT RAISE(FAIL, 'db unavailable'); END;`);
  await commands.find((command) => command.name === "quarantine").execute(
    state.message, state.context, [`<@${targetId}>`],
  );
  assert.equal(timeoutCalls.length, 1);
  assert.ok(state.database.prepare("SELECT 1 FROM security_quarantines WHERE guild_id = ? AND user_id = ?").get(GUILD_ID, targetId));
  await commands.find((command) => command.name === "unquarantine").execute(
    state.message, state.context, [`<@${targetId}>`],
  );
  assert.equal(timeoutCalls.length, 2);
});

test("lockdown requires confirmation, persists recovery state, and restores channel overwrites", async () => {
  const state = harness();
  const prior = new Map([
    [PermissionFlagsBits.SendMessages, null],
    [PermissionFlagsBits.AddReactions, true],
    [PermissionFlagsBits.SendMessagesInThreads, true],
  ]);
  const permissionFlags = {
    SendMessages: PermissionFlagsBits.SendMessages,
    AddReactions: PermissionFlagsBits.AddReactions,
    SendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads,
  };
  let failNextEdit = false;
  const channel = {
    isTextBased: () => true,
    permissionOverwrites: {
      cache: new Map([["everyone", {
        deny: { has: (key) => prior.get(key) === false },
        allow: { has: (key) => prior.get(key) === true },
      }]]),
      async edit(_role, values) {
        if (failNextEdit) {
          failNextEdit = false;
          throw new Error("Discord edit failed");
        }
        for (const [key, value] of Object.entries(values)) {
          prior.set(permissionFlags[key], value);
        }
      },
    },
  };
  state.guild.channels.cache = new Map([["channel", channel]]);
  state.guild.channels.fetch = async () => channel;
  state.guild.roles = { everyone: { id: "everyone" } };
  const commands = createSecurityCommands();
  await commands.find((command) => command.name === "lockdown").execute(state.message, state.context, []);
  assert.match(state.message.replies.at(-1).embeds[0].data.description, /--confirm/);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_lockdowns").get().count, 0);
  await commands.find((command) => command.name === "lockdown").execute(state.message, state.context, ["--confirm"]);
  assert.equal(prior.get(PermissionFlagsBits.SendMessages), false);
  assert.equal(prior.get(PermissionFlagsBits.SendMessagesInThreads), false);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_lockdowns").get().count, 1);
  await commands.find((command) => command.name === "unlockdown").execute(state.message, state.context, []);
  assert.equal(prior.get(PermissionFlagsBits.SendMessages), null);
  assert.equal(prior.get(PermissionFlagsBits.AddReactions), true);
  assert.equal(prior.get(PermissionFlagsBits.SendMessagesInThreads), true);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_lockdowns").get().count, 0);

  failNextEdit = true;
  await commands.find((command) => command.name === "lockdown").execute(state.message, state.context, ["--confirm"]);
  assert.match(state.message.replies.at(-1).embeds[0].data.description, /saved state was retained/i);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_lockdowns").get().count, 1);
  await commands.find((command) => command.name === "unlockdown").execute(state.message, state.context, []);
  assert.equal(state.database.prepare("SELECT COUNT(*) AS count FROM security_lockdowns").get().count, 0);

  state.database.prepare(
    "INSERT INTO security_lockdowns (guild_id, channel_state, locked_by) VALUES (?, ?, ?)",
  ).run(GUILD_ID, JSON.stringify([{
    id: "channel",
    sendMessages: null,
    addReactions: true,
  }]), OWNER_ID);
  await commands.find((command) => command.name === "unlockdown").execute(state.message, state.context, []);
  assert.equal(prior.get(PermissionFlagsBits.SendMessagesInThreads), true);
});

test("command registry exposes security and logging commands without alias collisions", () => {
  const registry = createCommandRegistry({});
  for (const name of ["security", "antinuke", "antiraid", "whitelist", "quarantine", "unquarantine", "securitylogs", "securitytest", "lockdown", "unlockdown", "logging"]) {
    assert.ok(registry.get(name), `registered ${name}`);
  }
});

test("security and logging settings survive database restart and preserve integrity", () => {
  const directory = mkdtempSync(join(tmpdir(), "destrin-security-logging-"));
  const path = join(directory, "state.sqlite");
  try {
    let database = openDatabase(path);
    database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run(GUILD_ID);
    database.prepare(
      "INSERT INTO security_settings (guild_id, enabled, config_json, updated_by) VALUES (?, 1, ?, ?)",
    ).run(GUILD_ID, JSON.stringify({ anti_raid: { enabled: true, threshold: 4, windowSeconds: 20 } }), OWNER_ID);
    database.prepare(
      "INSERT INTO logging_settings (guild_id, category, channel_id, enabled, include_message_content, updated_by) VALUES (?, 'security', ?, 1, 0, ?)",
    ).run(GUILD_ID, "123456789012346", OWNER_ID);
    database.close();

    database = openDatabase(path);
    const config = database.prepare("SELECT enabled, config_json FROM security_settings WHERE guild_id = ?").get(GUILD_ID);
    assert.equal(config.enabled, 1);
    assert.equal(JSON.parse(config.config_json).anti_raid.threshold, 4);
    const destination = database.prepare("SELECT channel_id, enabled, include_message_content FROM logging_settings WHERE guild_id = ? AND category = 'security'").get(GUILD_ID);
    assert.equal(destination.channel_id, "123456789012346");
    assert.equal(destination.enabled, 1);
    assert.equal(database.pragma("integrity_check")[0].integrity_check, "ok");
    database.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
