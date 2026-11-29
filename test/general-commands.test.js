import test from "node:test";
import assert from "node:assert/strict";
import { createMessageHandler } from "../src/commands.js";
import { createGeneralCommands } from "../src/general-commands.js";
import { createRegistry } from "../src/registry.js";

test("user lookup commands handle unknown users without an unhandled rejection", async () => {
  const client = {
    users: {
      async fetch() {
        throw new Error("Unknown user");
      },
    },
  };
  const avatar = createGeneralCommands(client).find(({ name }) => name === "avatar");
  const registry = createRegistry([avatar]);
  const replies = [];
  const message = {
    author: { id: "100000000000000001", bot: false },
    content: "?avatar 100000000000000002",
    mentions: { users: { first: () => null } },
    replies,
    async reply(content) {
      replies.push(content);
    },
  };

  await createMessageHandler({ registry, client })(message);

  assert.equal(replies.length, 1);
  assert.equal(replies[0].embeds[0].data.title, "User not found");
});
