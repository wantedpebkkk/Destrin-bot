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

    CREATE TABLE IF NOT EXISTS moderation_cases (
      case_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'No reason provided',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      duration_ms INTEGER,
      expires_at TEXT,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'expired', 'revoked', 'deleted')),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id)
    );
    CREATE INDEX IF NOT EXISTS moderation_cases_guild_created
      ON moderation_cases(guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS moderation_cases_target
      ON moderation_cases(guild_id, target_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS temporary_moderation (
      case_id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('ban', 'timeout')),
      expires_at TEXT NOT NULL,
      punishment_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      retry_after TEXT,
      last_error TEXT,
      FOREIGN KEY (case_id) REFERENCES moderation_cases(case_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id)
    );
    CREATE INDEX IF NOT EXISTS temporary_moderation_due
      ON temporary_moderation(status, expires_at);

    CREATE TABLE IF NOT EXISTS moderation_reports (
      report_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      reporter_id TEXT NOT NULL,
      target_id TEXT,
      details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'resolved', 'rejected')),
      resolved_by TEXT,
      resolution TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id)
    );
    CREATE INDEX IF NOT EXISTS moderation_reports_open
      ON moderation_reports(guild_id, status, report_id DESC);

    CREATE TABLE IF NOT EXISTS moderation_notes (
      note_id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id)
    );
    CREATE INDEX IF NOT EXISTS moderation_notes_target
      ON moderation_notes(guild_id, target_id, note_id DESC);

    CREATE TABLE IF NOT EXISTS automod_settings (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS automod_lists (
      id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      list_type TEXT NOT NULL CHECK (list_type IN ('whitelist', 'blacklist')),
      entry_type TEXT NOT NULL CHECK (entry_type IN ('user', 'role', 'channel', 'term', 'domain')),
      value TEXT NOT NULL,
      added_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (guild_id, list_type, entry_type, value),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS automod_lists_lookup
      ON automod_lists(guild_id, list_type, entry_type);

    CREATE TABLE IF NOT EXISTS automod_events (
      id INTEGER PRIMARY KEY,
      guild_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      context_attempt_count INTEGER NOT NULL DEFAULT 0,
      retry_after_ms INTEGER,
      retry_kind TEXT,
      outcome_certainty TEXT NOT NULL DEFAULT 'pending',
      processing_stage TEXT,
      channel_id TEXT,
      primary_module TEXT,
      matched_modules TEXT,
      action_config TEXT,
      last_error TEXT,
      result TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      UNIQUE (guild_id, message_id, module),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS automod_events_recent
      ON automod_events(guild_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS automod_message_history (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      module TEXT NOT NULL CHECK (module IN ('spam', 'duplicate')),
      message_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, module, message_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS automod_message_history_window
      ON automod_message_history(guild_id, user_id, module, occurred_at);

    CREATE TABLE IF NOT EXISTS logging_settings (
      guild_id TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN
        ('messages', 'members', 'moderation', 'roles', 'channels', 'voice', 'server', 'security', 'bot')),
      channel_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      include_message_content INTEGER NOT NULL DEFAULT 0 CHECK (include_message_content IN (0, 1)),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, category),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS logging_events (
      guild_id TEXT NOT NULL,
      category TEXT NOT NULL,
      source_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('processing', 'sent', 'failed')),
      error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, category, source_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS logging_events_recent
      ON logging_events(guild_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS security_settings (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      config_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS security_whitelist (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      added_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, user_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS security_events (
      event_id TEXT NOT NULL,
      guild_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      target_id TEXT,
      actor_id TEXT,
      attribution TEXT NOT NULL CHECK (attribution IN ('confirmed', 'unknown')),
      outcome TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, event_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS security_events_recent
      ON security_events(guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS security_events_actor_window
      ON security_events(guild_id, event_type, actor_id, created_at);

    CREATE TABLE IF NOT EXISTS security_lockdowns (
      guild_id TEXT PRIMARY KEY,
      channel_state TEXT NOT NULL,
      locked_by TEXT NOT NULL,
      locked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS security_quarantines (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      quarantined_by TEXT NOT NULL,
      previous_timeout TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (guild_id, user_id),
      FOREIGN KEY (guild_id) REFERENCES guild_settings(guild_id) ON DELETE CASCADE
    );
  `);
  database.exec(`
    DELETE FROM logging_events WHERE created_at < datetime('now', '-90 days');
    DELETE FROM security_events WHERE created_at < datetime('now', '-90 days');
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

  const temporaryModerationColumns = new Set(
    database.pragma("table_info(temporary_moderation)").map(({ name }) => name),
  );
  if (!temporaryModerationColumns.has("attempt_count")) {
    database.exec("ALTER TABLE temporary_moderation ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!temporaryModerationColumns.has("retry_after")) {
    database.exec("ALTER TABLE temporary_moderation ADD COLUMN retry_after TEXT");
  }
  if (!temporaryModerationColumns.has("punishment_reason")) {
    database.exec("ALTER TABLE temporary_moderation ADD COLUMN punishment_reason TEXT NOT NULL DEFAULT ''");
  }
  database.exec(`UPDATE temporary_moderation
    SET punishment_reason = COALESCE(
      (SELECT reason FROM moderation_cases WHERE moderation_cases.case_id = temporary_moderation.case_id),
      ''
    )
    WHERE punishment_reason = ''`);
  database.exec(`UPDATE temporary_moderation
    SET status = 'pending', retry_after = NULL
    WHERE status = 'failed' AND attempt_count = 0`);

  const automodEventColumns = new Set(
    database.pragma("table_info(automod_events)").map(({ name }) => name),
  );
  if (!automodEventColumns.has("attempt_count")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!automodEventColumns.has("context_attempt_count")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN context_attempt_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!automodEventColumns.has("retry_after_ms")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN retry_after_ms INTEGER");
  }
  if (!automodEventColumns.has("last_error")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN last_error TEXT");
  }
  if (!automodEventColumns.has("retry_kind")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN retry_kind TEXT");
  }
  if (!automodEventColumns.has("outcome_certainty")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN outcome_certainty TEXT NOT NULL DEFAULT 'pending'");
  }
  if (!automodEventColumns.has("processing_stage")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN processing_stage TEXT");
  }
  if (!automodEventColumns.has("channel_id")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN channel_id TEXT");
  }
  if (!automodEventColumns.has("primary_module")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN primary_module TEXT");
  }
  if (!automodEventColumns.has("matched_modules")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN matched_modules TEXT");
  }
  if (!automodEventColumns.has("action_config")) {
    database.exec("ALTER TABLE automod_events ADD COLUMN action_config TEXT");
  }
  database.exec(`CREATE INDEX IF NOT EXISTS automod_events_retry_due
    ON automod_events(status, retry_kind, retry_after_ms, attempt_count)`);

  return database;
}
