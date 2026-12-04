import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

test("loads required token and defaults", () => {
  assert.deepEqual(loadConfig({ DISCORD_TOKEN: " token " }), {
    token: "token",
    prefix: "?",
    databasePath: "data/destrin.sqlite",
    supportUrl: undefined,
  });
});

test("rejects a missing token", () => {
  assert.throws(() => loadConfig({}), /DISCORD_TOKEN must be set/);
});

test("accepts only HTTPS support links", () => {
  assert.equal(
    loadConfig({ DISCORD_TOKEN: "token", SUPPORT_URL: "https://example.com/help" }).supportUrl,
    "https://example.com/help",
  );
  assert.throws(
    () => loadConfig({ DISCORD_TOKEN: "token", SUPPORT_URL: "http://example.com" }),
    /SUPPORT_URL/,
  );
});
