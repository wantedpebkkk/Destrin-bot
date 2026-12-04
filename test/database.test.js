import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "../src/database.js";

test("initializes guild settings and linked moderation action tables", () => {
  const database = openDatabase(":memory:");

  try {
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => name);
    assert.deepEqual(tables, [
      "audit_log",
      "automod_events",
      "automod_lists",
      "automod_message_history",
      "automod_settings",
      "guild_settings",
      "logging_events",
      "logging_settings",
      "moderation_actions",
      "moderation_cases",
      "moderation_notes",
      "moderation_reports",
      "no_prefix_grants",
      "permission_grants",
      "security_events",
      "security_lockdowns",
      "security_quarantines",
      "security_settings",
      "security_whitelist",
      "sqlite_sequence",
      "temporary_moderation",
    ]);

    database
      .prepare("INSERT INTO guild_settings (guild_id) VALUES (?)")
      .run("guild-1");
    database
      .prepare(
        "INSERT INTO moderation_actions (guild_id, moderator_id, target_id, action) VALUES (?, ?, ?, ?)",
      )
      .run("guild-1", "moderator-1", "target-1", "warn");
    assert.throws(() => {
      database
        .prepare(
          "INSERT INTO moderation_actions (guild_id, moderator_id, target_id, action) VALUES (?, ?, ?, ?)",
        )
        .run("missing-guild", "moderator-1", "target-1", "warn");
    });

    test("adds prefix columns when opening an existing database", () => {
      const directory = mkdtempSync(join(tmpdir(), "destrin-db-"));
      const path = join(directory, "legacy.sqlite");
      const legacy = new Database(path);
      legacy.exec(`
        CREATE TABLE guild_settings (
          guild_id TEXT PRIMARY KEY,
          command_prefix TEXT NOT NULL DEFAULT '?',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO guild_settings (guild_id, command_prefix) VALUES ('guild-1', '!');
      `);
      legacy.close();

      try {
        const database = openDatabase(path);
        const settings = database
          .prepare("SELECT * FROM guild_settings WHERE guild_id = ?")
          .get("guild-1");
        assert.equal(settings.command_prefix, "!");
        assert.equal(settings.additional_prefixes_enabled, 0);
        assert.equal(settings.additional_prefixes, "[]");
        database.close();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    const caseColumns = database
      .pragma("table_info(moderation_cases)")
      .map(({ name }) => name);
    assert.ok(caseColumns.includes("duration_ms"));
    assert.ok(caseColumns.includes("expires_at"));
    assert.ok(caseColumns.includes("status"));
    for (const table of [
      "logging_settings",
      "security_settings",
      "security_whitelist",
      "security_events",
      "security_lockdowns",
      "security_quarantines",
    ]) {
      assert.ok(database.pragma(`table_info(${table})`).length > 0, `${table} schema exists`);
    }
    assert.equal(database.pragma("integrity_check")[0].integrity_check, "ok");
  } finally {
    database.close();
  }
});

test("adds retry metadata to existing temporary moderation schedules", () => {
  const directory = mkdtempSync(join(tmpdir(), "destrin-expiry-migration-"));
  const path = join(directory, "legacy.sqlite");
  const legacy = new Database(path);
  legacy.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE temporary_moderation (
      case_id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      action TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'failed',
      last_error TEXT
    );
    INSERT INTO guild_settings VALUES ('guild-1');
    INSERT INTO temporary_moderation
      (case_id, guild_id, target_id, action, expires_at)
      VALUES (1, 'guild-1', 'user-1', 'ban', '2099-01-01 00:00:00');
  `);
  legacy.close();

  try {
    const database = openDatabase(path);
    const columns = new Set(database.pragma("table_info(temporary_moderation)").map(({ name }) => name));
    assert.ok(columns.has("attempt_count"));
    assert.ok(columns.has("retry_after"));
    assert.ok(columns.has("punishment_reason"));
    const restored = database.prepare("SELECT case_id, status, retry_after, punishment_reason FROM temporary_moderation").get();
    assert.equal(restored.case_id, 1);
    assert.equal(restored.status, "pending");
    assert.equal(restored.retry_after, null);
    assert.equal(restored.punishment_reason, "");
    database.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("adds AutoMod retry metadata to existing event claims", () => {
  const directory = mkdtempSync(join(tmpdir(), "destrin-automod-migration-"));
  const path = join(directory, "legacy.sqlite");
  const legacy = new Database(path);
  legacy.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY);
    CREATE TABLE automod_events (
      id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      UNIQUE (guild_id, message_id, module)
    );
    INSERT INTO guild_settings VALUES ('guild-1');
    INSERT INTO automod_events (guild_id, message_id, user_id, module, action, status)
      VALUES ('guild-1', 'message-1', 'user-1', 'spam', 'delete', 'failed');
  `);
  legacy.close();

  try {
    const database = openDatabase(path);
    const columns = new Set(database.pragma("table_info(automod_events)").map(({ name }) => name));
    assert.ok(columns.has("attempt_count"));
    assert.ok(columns.has("context_attempt_count"));
    assert.ok(columns.has("retry_after_ms"));
    assert.ok(columns.has("last_error"));
    assert.ok(columns.has("retry_kind"));
    assert.ok(columns.has("outcome_certainty"));
    assert.ok(columns.has("processing_stage"));
    assert.ok(columns.has("channel_id"));
    assert.ok(columns.has("action_config"));
    const event = database.prepare(
      `SELECT attempt_count, context_attempt_count, retry_after_ms, last_error, retry_kind,
              outcome_certainty, processing_stage, channel_id, action_config
       FROM automod_events WHERE message_id = ?`,
    ).get("message-1");
    assert.equal(event.attempt_count, 0);
    assert.equal(event.context_attempt_count, 0);
    assert.equal(event.retry_after_ms, null);
    assert.equal(event.last_error, null);
    assert.equal(event.retry_kind, null);
    assert.equal(event.outcome_certainty, "pending");
    assert.equal(event.processing_stage, null);
    assert.equal(event.channel_id, null);
    assert.equal(event.action_config, null);
    database.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
