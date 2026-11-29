import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export function openDatabase(path) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }

  const database = new Database(path);
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      command_prefix TEXT NOT NULL DEFAULT '?',
      additional_prefixes_enabled INTEGER NOT NULL DEFAULT 0,
      additional_prefixes TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS permission_grants (
      id INTEGER PRIMARY KEY,
      guild_id TEXT,
      target_type TEXT NOT NULL CHECK (target_type IN ('user', 'role')),
      target_id TEXT NOT NULL,
      permission TEXT NOT NULL,
      effect TEXT NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
      granted_by TEXT NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (guild_id, target_type, target_id, permission)
    );

    CREATE TABLE IF NOT EXISTS no_prefix_grants (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      granted_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, user_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY,
      guild_id TEXT,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT,
      details TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS moderation_actions (
      id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id)
    );
  `);

  const settingsColumns = new Set(
    database.pragma("table_info(guild_settings)").map(({ name }) => name),
  );
  if (!settingsColumns.has("additional_prefixes_enabled")) {
    database.exec(
      "ALTER TABLE guild_settings ADD COLUMN additional_prefixes_enabled INTEGER NOT NULL DEFAULT 0",
    );
  }
  if (!settingsColumns.has("additional_prefixes")) {
    database.exec(
      "ALTER TABLE guild_settings ADD COLUMN additional_prefixes TEXT NOT NULL DEFAULT '[]'",
    );
  }

  return database;
}
