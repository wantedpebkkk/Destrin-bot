import test from "node:test";
import assert from "node:assert/strict";
import { createMessageHandler } from "../src/commands.js";
import {
  detectAutoModModules,
  handleAutoModMessage,
  resetAutoModHistory,
} from "../src/automod.js";
import { openDatabase } from "../src/database.js";
import { createRegistry } from "../src/registry.js";
import { createAutoModCommands } from "../src/automod.js";

function message(content, {
  userId = "100000000000000001",
  messageId = "100000000000000101",
  manageGuild = true,
  bot = false,
  deleteError = null,
  dmError = null,
  timeoutError = null,
} = {}) {
  const replies = [];
  const dms = [];
  return {
    id: messageId,
    content,
    author: {
      id: userId,
      bot,
      async send(payload) {
        dms.push(payload);
        if (dmError) throw dmError;
      },
    },
    guild: {
      id: "100000000000000201",
      ownerId: "100000000000000202",
      name: "Test Guild",
      members: { fetch: async () => ({}) },
      roles: { fetch: async () => ({}) },
      channels: { fetch: async () => ({}) },
    },
    channel: { id: "100000000000000301" },
    client: { user: { id: "100000000000000401" } },
    member: {
      moderatable: true,
      roles: { cache: new Map() },
      permissions: { has: (name) => name === "ManageGuild" && manageGuild },
      async timeout() {
        if (timeoutError) throw timeoutError;
      },
    },
    mentions: {
      users: { first: () => null },
      roles: { first: () => null },
      channels: { first: () => null },
    },
    attachments: new Map(),
    replies,
    dms,
    async reply(payload) {
      replies.push(payload);
    },
    async delete() {
      if (deleteError) throw deleteError;
    },
  };
}

function testConfig(name, settings) {
  return {
    enabled: true,
    modules: { [name]: { enabled: true, ...settings } },
  };
}

function makeHandler(database) {
  const registry = createRegistry(createAutoModCommands());
  let now = 0;
  return createMessageHandler({
    registry,
    database,
    clock: () => (now += 1_001),
  });
}

test("detects configured words, links, mentions, caps, emoji, ads, attachments, and message patterns", () => {
  const cases = [
    ["bad_words", { terms: ["forbidden"] }, "a forbidden phrase"],
    ["spam", { count: 2, windowSeconds: 8 }, "hello", [{ at: 900, content: "hello" }, { at: 1000, content: "hello" }]],
    ["duplicate", { count: 2, windowSeconds: 30 }, "same", [{ at: 900, content: "same" }, { at: 1000, content: "same" }]],
    ["caps", { minLength: 5, ratio: 0.8 }, "LOUD MESSAGE"],
    ["emoji", { maxCount: 1 }, "✨✨"],
    ["mass_mentions", { maxCount: 1 }, "<@100000000000000001> <@100000000000000002>"],
    ["invites", {}, "join https://discord.gg/example"],
    ["suspicious_links", {}, "visit https://bit.ly/example"],
    ["advertisements", {}, "Buy now while this is a limited time offer"],
    ["attachments", { maxSizeMb: 1, extensions: [] }, ""],
  ];
  for (const [name, settings, content, recent] of cases) {
    const detected = detectAutoModModules({
      content,
      blacklistEntries: [],
      attachments: name === "attachments"
        ? new Map([["file", { name: "large.zip", size: 2 * 1024 * 1024 }]])
        : new Map(),
    }, testConfig(name, settings), {
      now: 1_000,
      recent: recent ?? [],
    });
    assert.deepEqual(detected, [name], `expected detector ${name} to match`);
  }
  assert.deepEqual(
    detectAutoModModules({ content: "ordinary message" }, { enabled: false, modules: {} }),
    [],
  );
  const domainConfig = testConfig("suspicious_links", {});
  const blacklistEntries = [{ entry_type: "domain", value: "example.com" }];
  assert.deepEqual(
    detectAutoModModules({ content: "Check example.com, please.", blacklistEntries }, domainConfig),
    ["suspicious_links"],
  );
  assert.deepEqual(
    detectAutoModModules({ content: "example.com.attacker.com", blacklistEntries }, domainConfig),
    [],
  );
});

test("configures AutoMod using the server permission and stores an audited persistent policy", async () => {
  const database = openDatabase(":memory:");
  try {
    const run = makeHandler(database);
    const authorized = message("?automod config caps enabled true");
    await run(authorized);
    await run(message("?automod config caps minLength 5"));
    await run(message("?automod config caps ratio 0.8"));
    await run(message("?automod enable"));

    const settings = database.prepare(
      "SELECT enabled, config_json FROM automod_settings WHERE guild_id = ?",
    ).get(authorized.guild.id);
    assert.equal(settings.enabled, 1);
    assert.equal(JSON.parse(settings.config_json).caps.minLength, 5);
    assert.equal(JSON.parse(settings.config_json).caps.ratio, 0.8);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log").get().count, 4);

    const unauthorized = message("?automod disable", { manageGuild: false });
    await run(unauthorized);
    assert.match(String(unauthorized.replies[0]), /not authorized/i);
    assert.equal(database.prepare("SELECT enabled FROM automod_settings WHERE guild_id = ?").get(authorized.guild.id).enabled, 1);
  } finally {
    database.close();
  }
});

test("enforces once, records a case and audit row, and keeps punishment successful when the DM fails", async () => {
  resetAutoModHistory();
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action timeout"));
    await handler(message("?automod enable"));

    const target = message("THIS IS LOUD", {
      messageId: "100000000000000111",
      dmError: new Error("DMs closed"),
    });
    const first = await handleAutoModMessage(target, database, { clock: () => 10_000 });
    const second = await handleAutoModMessage(target, database, { clock: () => 10_001 });

    assert.equal(first[0].status, "completed");
    assert.equal(first[0].dmDelivery, "failed");
    assert.deepEqual(second, []);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_actions").get().count, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM temporary_moderation").get().count, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'automod_action'").get().count, 1);
    assert.equal(database.prepare("SELECT status FROM automod_events").get().status, "completed");
  } finally {
    database.close();
    resetAutoModHistory();
  }
});

test("records failed Discord actions without a punishment case or false success", async () => {
  resetAutoModHistory();
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod enable"));
    const target = message("THIS IS LOUD", {
      messageId: "100000000000000112",
      deleteError: new Error("Missing Manage Messages permission"),
    });

    const outcomes = await handleAutoModMessage(target, database);
    assert.equal(outcomes[0].status, "failed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
    assert.equal(database.prepare("SELECT status FROM automod_events").get().status, "failed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'automod_action_failed'").get().count, 1);
  } finally {
    database.close();
    resetAutoModHistory();
  }
});

test("whitelisted users are exempt and rule tests do not perform actions", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    const manager = message("?automod config caps enabled true");
    await handler(manager);
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod enable"));
    await handler(message("?automod whitelist add user 100000000000000001"));
    const exempt = message("THIS IS LOUD");
    assert.deepEqual(await handleAutoModMessage(exempt, database), []);

    const simulation = message("?automod test caps THIS IS LOUD");
    await handler(simulation);
    assert.match(simulation.replies[0].embeds[0].data.description, /matches caps/i);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
  } finally {
    database.close();
    resetAutoModHistory();
  }
});

test("validates persisted thresholds and matches only the exact blacklisted domain or its subdomains", async () => {
  resetAutoModHistory();
  const database = openDatabase(":memory:");
  try {
    const guildId = "100000000000000201";
    database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run(guildId);
    database.prepare(
      "INSERT INTO automod_settings (guild_id, enabled, config_json) VALUES (?, 1, ?)",
    ).run(guildId, JSON.stringify({
      caps: { enabled: true, minLength: -1, ratio: 50 },
      suspicious_links: { enabled: true, action: "delete" },
    }));
    database.prepare(
      "INSERT INTO automod_lists (guild_id, list_type, entry_type, value, added_by) VALUES (?, 'blacklist', 'domain', 'example.com', ?)",
    ).run(guildId, "100000000000000501");

    assert.deepEqual(await handleAutoModMessage(message("LOUD TEXT"), database), []);
    assert.deepEqual(
      await handleAutoModMessage(message("https://example.com.attacker.com/path", {
        messageId: "100000000000000121",
      }), database),
      [],
    );
    const subdomain = await handleAutoModMessage(message("https://sub.example.com/path", {
      messageId: "100000000000000122",
    }), database);
    assert.equal(subdomain[0].status, "completed");
  } finally {
    database.close();
    resetAutoModHistory();
  }
});
