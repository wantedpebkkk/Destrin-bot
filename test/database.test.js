import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/database.js";

test("initializes guild settings and linked moderation action tables", () => {
  const database = openDatabase(":memory:");

  try {
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => name);
    assert.deepEqual(tables, ["guild_settings", "moderation_actions"]);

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
  } finally {
    database.close();
  }
});
