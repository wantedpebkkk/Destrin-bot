export const commands = new Map([
  [
    "help",
    {
      description: "List available commands",
      async execute(message, { prefix, registry }) {
        const lines = [...registry.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, command]) => `\`${prefix}${name}\` — ${command.description}`);
        await message.reply(lines.join("\n"));
      },
    },
  ],
  [
    "ping",
    {
      description: "Check whether the bot is responding",
      async execute(message) {
        await message.reply("Pong!");
      },
    },
  ],
]);

export function createMessageHandler({ prefix, registry = commands }) {
  return async function handleMessage(message) {
    if (message.author.bot || !message.content.startsWith(prefix)) {
      return;
    }

    const [name] = message.content.slice(prefix.length).trim().split(/\s+/, 1);
    if (!name) {
      return;
    }

    const command = registry.get(name.toLowerCase());
    if (command) {
      await command.execute(message, { prefix, registry });
    }
  };
}
