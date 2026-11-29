import test from "node:test";
import assert from "node:assert/strict";
import { commands, createMessageHandler } from "../src/commands.js";

function message(content, { bot = false } = {}) {
  return {
    author: { bot },
    content,
    replies: [],
    async reply(text) {
      this.replies.push(text);
    },
  };
}

test("help lists registered commands dynamically", async () => {
  const registry = new Map(commands);
  registry.set("custom", { description: "A test command", async execute() {} });
  const incoming = message("?help");

  await createMessageHandler({ prefix: "?", registry })(incoming);

  assert.equal(
    incoming.replies[0],
    [
      "`?custom` — A test command",
      "`?help` — List available commands",
      "`?ping` — Check whether the bot is responding",
    ].join("\n"),
  );
});

test("ignores other messages and unknown commands", async () => {
  const handle = createMessageHandler({ prefix: "?" });
  const ordinary = message("hello");
  const unknown = message("?not-a-command");
  const botMessage = message("?help", { bot: true });

  await handle(ordinary);
  await handle(unknown);
  await handle(botMessage);

  assert.deepEqual(ordinary.replies, []);
  assert.deepEqual(unknown.replies, []);
  assert.deepEqual(botMessage.replies, []);
});
