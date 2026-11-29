import { Client, Events, GatewayIntentBits } from "discord.js";
import { createMessageHandler } from "./commands.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./database.js";

const config = loadConfig();
const database = openDatabase(config.databasePath);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once(Events.ClientReady, (readyClient) => {
  console.info(`Logged in as ${readyClient.user.tag}`);
});

const handleMessage = createMessageHandler({ prefix: config.prefix });
client.on(Events.MessageCreate, (message) => {
  handleMessage(message).catch((error) => {
    console.error("Command execution failed:", error);
  });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    database.close();
    client.destroy();
    process.exit(0);
  });
}

await client.login(config.token);
