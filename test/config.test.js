import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

test("loads required token and defaults", () => {
  assert.deepEqual(loadConfig({ DISCORD_TOKEN: " token " }), {
    token: "token",
    prefix: "?",
    databasePath: "data/destrin.sqlite",
  });
});

test("rejects a missing token", () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN must be set/);
});

test("rejects invalid prefixes", () => {
  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: "token", COMMAND_PREFIX: "bad prefix" }),
    /COMMAND_PREFIX/,
  );
  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: "token", COMMAND_PREFIX: "" }),
    /COMMAND_PREFIX/,
  );
});
