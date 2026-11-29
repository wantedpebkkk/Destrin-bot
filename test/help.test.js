import test from "node:test";
import assert from "node:assert/strict";
import { showHelp } from "../src/help.js";
import { createRegistry } from "../src/registry.js";
import { openDatabase } from "../src/database.js";

function command(name, category, extra = {}) {
  return {
    name,
    category,
    description: `Description for ${name}`,
    usage: name,
    example: name,
    execute: async () => {},
    ...extra,
  };
}

test("private help filters commands and rechecks access after permissions change", async () => {
  const database = openDatabase(":memory:");
  database.prepare("INSERT INTO guild_settings (guild_id) VALUES (?)").run("guild-1");
  database
    .prepare(
      "INSERT INTO permission_grants (guild_id, target_type, target_id, permission, granted_by) VALUES (?, 'user', ?, ?, ?)",
    )
    .run("guild-1", "100000000000000001", "moderation:warn", "owner-1");
  const registry = createRegistry([
    command("help", "General"),
    command("ping", "General"),
    command("warn", "Moderation", { requiredPermissions: ["moderation:warn"] }),
    command("translate", "Utilities", { availability: "unavailable" }),
  ]);
  const handlers = {};
  const sent = [];
  const dm = {
    createMessageComponentCollector() {
      return {
        on(event, handler) {
          handlers[event] = handler;
          return this;
        },
      };
    },
    async edit() {},
  };
  const message = {
    author: {
      id: "100000000000000001",
      async send(payload) {
        sent.push(payload);
        return dm;
      },
    },
    guild: {
      id: "guild-1",
      members: {
        async fetch() {
          return {
            permissions: { has: () => false },
            roles: { cache: new Map() },
          };
        },
      },
    },
    member: {},
    async reply() {
      assert.fail("Help should remain private when delivery succeeds.");
    },
  };
  await showHelp(message, {
    message,
    registry,
    database,
    ownerId: "owner-1",
    prefix: "?",
    client: { generateInvite: () => "https://discord.com/invite/example" },
  });

  const initialOptions = sent[0].components[0].components[0].toJSON().options;
  assert.deepEqual(initialOptions.map(({ label }) => label), ["General", "Moderation"]);
  database.prepare("DELETE FROM permission_grants WHERE permission = ?").run("moderation:warn");

  const interaction = {
    user: { id: message.author.id },
    customId: "destrin-help:category",
    values: ["Moderation"],
    isStringSelectMenu: () => true,
    async update(payload) {
      this.updated = payload;
    },
    async reply() {
      assert.fail("The menu owner should be allowed to interact.");
    },
  };
  await handlers.collect(interaction);

  assert.equal(interaction.updated.embeds[0].data.title, "Welcome to Destrin");
  const remainingOptions =
    interaction.updated.components[0].components[0].toJSON().options;
  assert.deepEqual(remainingOptions.map(({ label }) => label), ["General"]);
  database.close();
});
