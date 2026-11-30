import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMessageHandler } from "../src/commands.js";
import {
  detectAutoModModules,
  handleAutoModMessage,
  processAutoModRetries,
  recoverAutoModEvents,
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
  guildId = "100000000000000201",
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
      id: guildId,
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

function retryClient(target) {
  const channel = {
    messages: { fetch: async (id) => {
      assert.equal(id, target.id);
      return target;
    } },
  };
  return {
    user: { id: "100000000000000401" },
    channels: { fetch: async (id) => {
      assert.equal(id, target.channel.id);
      return channel;
    } },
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
    const status = message("?automod status");
    await run(status);
    assert.match(status.replies[0].embeds[0].data.description, /Recent enforcement state/);
    assert.match(status.replies[0].embeds[0].data.description, /No recorded enforcement events/);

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
      deleteError: Object.assign(new Error("Missing Manage Messages permission"), { status: 403 }),
    });

    const outcomes = await handleAutoModMessage(target, database);
    assert.equal(outcomes[0].status, "failed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
    assert.equal(database.prepare("SELECT status FROM automod_events").get().status, "failed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'automod_action_failed'").get().count, 1);
    assert.equal(database.prepare("SELECT outcome_certainty FROM automod_events").get().outcome_certainty, "confirmed_failure");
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

test("persists spam counters across database restarts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "destrin-automod-history-"));
  const path = join(directory, "automod.sqlite");
  let database = openDatabase(path);
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config spam enabled true"));
    await handler(message("?automod config spam count 2"));
    await handler(message("?automod config spam action warn"));
    await handler(message("?automod enable"));
    database.prepare(
      `INSERT INTO automod_message_history
       (guild_id, user_id, module, message_id, content_hash, occurred_at)
       VALUES (?, ?, 'spam', ?, ?, ?)`,
    ).run(
      "100000000000000201",
      "100000000000000099",
      "100000000000000130",
      "expired-hash",
      -100_000,
    );
    assert.deepEqual(
      await handleAutoModMessage(message("first", { messageId: "100000000000000131" }), database, { clock: () => 10_000 }),
      [],
    );
    database.close();

    database = openDatabase(path);
    const outcome = await handleAutoModMessage(
      message("second", { messageId: "100000000000000132" }),
      database,
      { clock: () => 15_000 },
    );
    assert.equal(outcome[0].status, "completed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM automod_message_history").get().count, 2);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM automod_message_history WHERE content_hash = 'expired-hash'",
    ).get().count, 0);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("isolates persisted counters by guild, user, and detection module", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config spam enabled true"));
    await handler(message("?automod config spam count 2"));
    await handler(message("?automod config spam action warn"));
    await handler(message("?automod config duplicate enabled true"));
    await handler(message("?automod config duplicate count 2"));
    await handler(message("?automod enable"));

    await handleAutoModMessage(message("alpha", { messageId: "100000000000000141" }), database, { clock: () => 10_000 });
    const isolatedGuild = message("beta", {
      guildId: "100000000000000299",
      messageId: "100000000000000142",
    });
    const isolatedGuildHandler = makeHandler(database);
    await isolatedGuildHandler(message("?automod config spam enabled true", { guildId: isolatedGuild.guild.id }));
    await isolatedGuildHandler(message("?automod config spam count 2", { guildId: isolatedGuild.guild.id }));
    await isolatedGuildHandler(message("?automod config spam action warn", { guildId: isolatedGuild.guild.id }));
    await isolatedGuildHandler(message("?automod enable", { guildId: isolatedGuild.guild.id }));
    assert.deepEqual(await handleAutoModMessage(isolatedGuild, database, { clock: () => 11_000 }), []);

    const differentContent = await handleAutoModMessage(
      message("beta", { messageId: "100000000000000143" }),
      database,
      { clock: () => 12_000 },
    );
    assert.deepEqual(differentContent.map(({ module }) => module), ["spam"]);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM automod_message_history WHERE module = 'duplicate'",
    ).get().count, 2);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM automod_message_history WHERE guild_id = ?",
    ).get("100000000000000299").count, 1);
  } finally {
    database.close();
  }
});

test("concurrent delivery of one message increments persisted counters once", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config spam enabled true"));
    await handler(message("?automod config spam count 2"));
    await handler(message("?automod config spam action warn"));
    await handler(message("?automod enable"));
    const first = message("burst", { messageId: "100000000000000151" });
    const deliveries = await Promise.all([
      handleAutoModMessage(first, database, { clock: () => 10_000 }),
      handleAutoModMessage(first, database, { clock: () => 10_000 }),
    ]);
    assert.deepEqual(deliveries, [[], []]);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM automod_message_history").get().count, 1);

    const second = await handleAutoModMessage(
      message("next", { messageId: "100000000000000152" }),
      database,
      { clock: () => 11_000 },
    );
    assert.equal(second[0].status, "completed");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 1);
  } finally {
    database.close();
  }
});

test("retries explicit Discord rate limits with bounded backoff and records exhaustion", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    let now = 20_000;
    let calls = 0;
    const target = message("LOUD MESSAGE", { messageId: "100000000000000161" });
    target.delete = async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error("rate limited");
        error.status = 429;
        error.rawError = { retry_after: 1 };
        throw error;
      }
    };
    const delays = [];
    const retried = await handleAutoModMessage(target, database, {
      clock: () => now,
      sleep: async (delay) => { delays.push(delay); now += delay; },
    });
    assert.equal(retried[0].status, "completed");
    assert.equal(calls, 2);
    assert.deepEqual(delays, [1_000]);
    assert.equal(database.prepare("SELECT attempt_count FROM automod_events").get().attempt_count, 2);
    assert.equal(database.prepare("SELECT retry_after_ms FROM automod_events").get().retry_after_ms, null);

    const exhaustedTarget = message("LOUD AGAIN", { messageId: "100000000000000162" });
    let exhaustedCalls = 0;
    exhaustedTarget.delete = async () => {
      exhaustedCalls += 1;
      const error = new Error("rate limited");
      error.status = 429;
      throw error;
    };
    const exhausted = await handleAutoModMessage(exhaustedTarget, database, {
      clock: () => now,
      sleep: async (delay) => { now += delay; },
    });
    assert.equal(exhausted[0].status, "failed");
    assert.equal(exhaustedCalls, 3);
    const stored = database.prepare(
      "SELECT status, attempt_count, retry_after_ms, last_error FROM automod_events WHERE message_id = ?",
    ).get(exhaustedTarget.id);
    assert.equal(stored.status, "failed");
    assert.equal(stored.attempt_count, 3);
    assert.equal(stored.retry_after_ms, null);
    assert.match(stored.last_error, /rate limited/);

    const unsafeRetryTarget = message("LOUD ONCE MORE", { messageId: "100000000000000163" });
    let unsafeRetryCalls = 0;
    unsafeRetryTarget.delete = async () => {
      unsafeRetryCalls += 1;
      const error = new Error("rate limited");
      error.status = 429;
      error.rawError = { retry_after: 120 };
      throw error;
    };
    const unsafeRetry = await handleAutoModMessage(unsafeRetryTarget, database, {
      clock: () => now,
      sleep: async (delay) => { now += delay; },
    });
    assert.equal(unsafeRetry[0].status, "retry_scheduled");
    assert.equal(unsafeRetryCalls, 1);
    const unsafeRetryRecord = database.prepare(
      "SELECT attempt_count, retry_after_ms, retry_kind, last_error FROM automod_events WHERE message_id = ?",
    ).get(unsafeRetryTarget.id);
    assert.equal(unsafeRetryRecord.attempt_count, 1);
    assert.equal(unsafeRetryRecord.retry_after_ms, now + 120_000);
    assert.equal(unsafeRetryRecord.retry_kind, "rate_limited");
    assert.match(unsafeRetryRecord.last_error, /rate limited/);
  } finally {
    database.close();
  }
});

test("marks abandoned claims uncertain and never replays their punishment", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    const target = message("LOUD MESSAGE", { messageId: "100000000000000171" });
    database.prepare(
      `INSERT INTO automod_events (guild_id, message_id, user_id, module, action, status)
       VALUES (?, ?, ?, 'caps', 'delete', 'processing')`,
    ).run(target.guild.id, target.id, target.author.id);
    database.prepare(
      `INSERT INTO automod_events
       (guild_id, message_id, user_id, module, action, status, processing_stage, context_attempt_count)
       VALUES (?, ?, ?, 'caps', 'delete', 'processing', 'context', 1)`,
    ).run(target.guild.id, "100000000000000172", target.author.id);

    const recovered = recoverAutoModEvents(database);
    assert.equal(recovered.changes, 2);
    assert.equal(recovered.uncertain, 1);
    assert.equal(recovered.recoverableContext, 1);
    let deletes = 0;
    target.delete = async () => { deletes += 1; };
    assert.deepEqual(await handleAutoModMessage(target, database), []);
    assert.equal(deletes, 0);
    const row = database.prepare(
      "SELECT status, outcome_certainty, result, last_error FROM automod_events WHERE message_id = ?",
    ).get(target.id);
    assert.equal(row.status, "failed");
    assert.equal(row.outcome_certainty, "uncertain");
    assert.match(row.result, /"status":"uncertain"/);
    assert.match(row.last_error, /outcome is uncertain/);
    const contextRow = database.prepare(
      "SELECT status, retry_kind, retry_after_ms, outcome_certainty FROM automod_events WHERE message_id = ?",
    ).get("100000000000000172");
    assert.equal(contextRow.status, "failed");
    assert.equal(contextRow.retry_kind, "context_fetch");
    assert.equal(contextRow.retry_after_ms, 0);
    assert.equal(contextRow.outcome_certainty, "confirmed_failure");
  } finally {
    database.close();
  }
});

test("retries transient message-context fetches without issuing premature actions", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    let now = 400_000;
    const target = message("LOUD MESSAGE", { messageId: "100000000000000195" });
    target.delete = async () => {
      const error = new Error("rate limited");
      error.status = 429;
      error.rawError = { retry_after: 40 };
      throw error;
    };
    await handleAutoModMessage(target, database, { clock: () => now, random: () => 0.5 });

    let fetches = 0;
    let actions = 0;
    target.delete = async () => { actions += 1; };
    const channel = { messages: { fetch: async () => target } };
    const client = {
      user: { id: "100000000000000401" },
      channels: { fetch: async () => {
        fetches += 1;
        if (fetches === 1) throw Object.assign(new Error("network unavailable"), { code: "ECONNRESET" });
        return channel;
      } },
    };
    now += 40_001;
    const deferred = await processAutoModRetries(client, database, {
      clock: () => now,
      random: () => 0.5,
      logger: { error() {} },
    });
    assert.equal(deferred[0].status, "retry_scheduled");
    assert.equal(deferred[0].stage, "context_fetch");
    assert.equal(actions, 0);
    const pending = database.prepare(
      `SELECT status, retry_kind, attempt_count, context_attempt_count,
              outcome_certainty FROM automod_events`,
    ).get();
    assert.equal(pending.status, "failed");
    assert.equal(pending.retry_kind, "context_fetch");
    assert.equal(pending.attempt_count, 1);
    assert.equal(pending.context_attempt_count, 1);
    assert.equal(pending.outcome_certainty, "confirmed_failure");

    now += 1_000;
    const completed = await processAutoModRetries(client, database, {
      clock: () => now,
      logger: { error() {} },
    });
    assert.equal(completed[0].status, "completed");
    assert.equal(actions, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 1);
  } finally {
    database.close();
  }
});

test("resumes a confirmed rate-limit retry after database restart and records one case", async () => {
  const directory = mkdtempSync(join(tmpdir(), "destrin-automod-retry-worker-"));
  const path = join(directory, "automod.sqlite");
  let database = openDatabase(path);
  const retryAt = 500_000;
  const target = message("LOUD MESSAGE", { messageId: "100000000000000191" });
  let deleteCalls = 0;
  target.delete = async () => {
    deleteCalls += 1;
    if (deleteCalls === 1) {
      const error = new Error("rate limited");
      error.status = 429;
      error.rawError = { retry_after: 40 };
      throw error;
    }
  };
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    const pending = await handleAutoModMessage(target, database, {
      clock: () => retryAt,
      random: () => 0.5,
    });
    assert.equal(pending[0].status, "retry_scheduled");
    assert.equal(deleteCalls, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 0);
    database.close();

    database = openDatabase(path);
    assert.equal(recoverAutoModEvents(database).changes, 0);
    const result = await processAutoModRetries(retryClient(target), database, {
      clock: () => retryAt + 40_001,
      random: () => 0.5,
      logger: { error() {} },
    });
    assert.equal(result.length, 1);
    assert.equal(result[0].status, "completed");
    assert.equal(deleteCalls, 2);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 1);
    const event = database.prepare(
      "SELECT status, attempt_count, retry_kind, outcome_certainty FROM automod_events",
    ).get();
    assert.equal(event.status, "completed");
    assert.equal(event.attempt_count, 2);
    assert.equal(event.retry_kind, null);
    assert.equal(event.outcome_certainty, "completed");
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("concurrent retry workers claim one due action exactly once", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    let now = 700_000;
    const target = message("LOUD MESSAGE", { messageId: "100000000000000192" });
    target.delete = async () => {
      const error = new Error("rate limited");
      error.status = 429;
      throw error;
    };
    await handleAutoModMessage(target, database, {
      clock: () => now,
      random: () => 0.5,
      sleep: async () => { throw new Error("simulated process stop during backoff"); },
    }).catch(() => {});
    assert.equal(database.prepare("SELECT retry_kind FROM automod_events").get().retry_kind, "rate_limited");
    now += 1_000;

    let calls = 0;
    let releaseAction;
    const actionGate = new Promise((resolve) => { releaseAction = resolve; });
    target.delete = async () => {
      calls += 1;
      await actionGate;
    };
    const client = retryClient(target);
    const options = { clock: () => now, logger: { error() {} } };
    const first = processAutoModRetries(client, database, options);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await processAutoModRetries(client, database, options);
    releaseAction();
    const firstResult = await first;
    assert.equal(firstResult.length, 1);
    assert.equal(second.length, 0);
    assert.equal(calls, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM moderation_cases").get().count, 1);
  } finally {
    database.close();
  }
});

test("worker respects Discord retry-after, bounds attempts, and records exhaustion", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    let now = 900_000;
    const target = message("LOUD MESSAGE", { messageId: "100000000000000193" });
    target.delete = async () => {
      const error = new Error("rate limited");
      error.status = 429;
      error.rawError = { retry_after: 40 };
      throw error;
    };
    await handleAutoModMessage(target, database, {
      clock: () => now,
      random: () => 0,
    });
    let calls = 0;
    target.delete = async () => {
      calls += 1;
      const error = new Error("rate limited");
      error.status = 429;
      error.rawError = { retry_after: 2 };
      throw error;
    };
    const client = retryClient(target);
    let first = await processAutoModRetries(client, database, {
      clock: () => now + 40_001,
      random: () => 0.5,
      logger: { error() {} },
    });
    assert.equal(first[0].status, "retry_scheduled");
    assert.equal(calls, 1);
    const scheduled = database.prepare(
      "SELECT attempt_count, retry_after_ms, outcome_certainty FROM automod_events",
    ).get();
    assert.equal(scheduled.attempt_count, 2);
    assert.ok(scheduled.retry_after_ms >= now + 42_001);
    assert.equal(scheduled.outcome_certainty, "confirmed_failure");

    now = scheduled.retry_after_ms + 1;
    first = await processAutoModRetries(client, database, {
      clock: () => now,
      random: () => 0.5,
      logger: { error() {} },
    });
    assert.equal(first[0].status, "failed");
    assert.equal(calls, 2);
    const exhausted = database.prepare(
      "SELECT status, attempt_count, retry_after_ms, retry_kind, outcome_certainty FROM automod_events",
    ).get();
    assert.equal(exhausted.status, "failed");
    assert.equal(exhausted.attempt_count, 3);
    assert.equal(exhausted.retry_after_ms, null);
    assert.equal(exhausted.retry_kind, null);
    assert.equal(exhausted.outcome_certainty, "confirmed_failure");
    assert.deepEqual(await processAutoModRetries(client, database, {
      clock: () => now + 1_000_000,
      logger: { error() {} },
    }), []);
    assert.equal(calls, 2);
  } finally {
    database.close();
  }
});

test("worker marks ambiguous API errors uncertain and never retries them", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config caps enabled true"));
    await handler(message("?automod config caps minLength 5"));
    await handler(message("?automod config caps action delete"));
    await handler(message("?automod enable"));
    let now = 1_200_000;
    const target = message("LOUD MESSAGE", { messageId: "100000000000000194" });
    target.delete = async () => {
      const error = new Error("rate limited");
      error.status = 429;
      throw error;
    };
    await handleAutoModMessage(target, database, {
      clock: () => now,
      random: () => 0.5,
    });
    let calls = 0;
    target.delete = async () => {
      calls += 1;
      const error = new Error("Discord returned server error");
      error.status = 500;
      throw error;
    };
    const client = retryClient(target);
    const result = await processAutoModRetries(client, database, {
      clock: () => now + 1_000,
      logger: { error() {} },
    });
    assert.equal(result[0].status, "uncertain");
    assert.equal(calls, 1);
    const state = database.prepare(
      "SELECT status, retry_kind, outcome_certainty, result FROM automod_events",
    ).get();
    assert.equal(state.status, "failed");
    assert.equal(state.retry_kind, null);
    assert.equal(state.outcome_certainty, "uncertain");
    assert.match(state.result, /"status":"uncertain"/);
    assert.deepEqual(await processAutoModRetries(client, database, {
      clock: () => now + 1_000_000,
      logger: { error() {} },
    }), []);
    assert.equal(calls, 1);
  } finally {
    database.close();
  }
});

test("database failure while recording counters prevents an AutoMod action", async () => {
  const database = openDatabase(":memory:");
  try {
    const handler = makeHandler(database);
    await handler(message("?automod config spam enabled true"));
    await handler(message("?automod config spam count 2"));
    await handler(message("?automod config spam action delete"));
    await handler(message("?automod enable"));
    database.exec("DROP TABLE automod_message_history");
    let deletes = 0;
    const target = message("burst", { messageId: "100000000000000181" });
    target.delete = async () => { deletes += 1; };
    await assert.rejects(handleAutoModMessage(target, database), /no such table/i);
    assert.equal(deletes, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM automod_events").get().count, 0);
  } finally {
    database.close();
  }
});
