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
      "guild_settings",
      "moderation_actions",
      "moderation_cases",
      "moderation_notes",
      "moderation_reports",
      "no_prefix_grants",
      "permission_grants",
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
  } finally {
    database.close();
  }
});
