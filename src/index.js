import { Client, Events, GatewayIntentBits } from "discord.js";
import { createCommandRegistry, createMessageHandler } from "./commands.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { startModerationExpiryWorker } from "./moderation-commands.js";
import {
  handleAutoModMessage,
  recoverAutoModEvents,
  startAutoModRetryWorker,
} from "./automod.js";

const config = loadConfig();
const database = openDatabase(config.databasePath);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
  ],
});

const registry = createCommandRegistry(client, { supportUrl: config.supportUrl });
const owner = { id: null };
let stopModerationExpiryWorker = () => {};
let stopAutoModRetryWorker = () => {};
const handleMessage = createMessageHandler({
  registry,
  database,
  defaultPrefix: config.prefix,
  ownerId: () => owner.id,
  client,
  supportUrl: config.supportUrl,
});

client.once(Events.ClientReady, async (readyClient) => {
  try {
    const recovered = recoverAutoModEvents(database);
    if (recovered.changes) {
      console.warn(`Marked ${recovered.changes} interrupted AutoMod event(s) as uncertain; no actions were replayed.`);
    }
  } catch (error) {
    console.error("Could not recover interrupted AutoMod events:", error);
  }
  await readyClient.application.fetch().catch((error) => {
    console.error("Could not retrieve Discord application ownership:", error);
  });
  owner.id =
    readyClient.application.owner?.id ??
    readyClient.application.team?.ownerId ??
    null;
  stopModerationExpiryWorker = startModerationExpiryWorker(client, database);
  stopAutoModRetryWorker = startAutoModRetryWorker(client, database);
  console.info(`Logged in as ${readyClient.user.tag}`);
});

client.on(Events.MessageCreate, (message) => {
  handleMessage(message)
    .then((wasCommand) => {
      if (wasCommand) return;
      return handleAutoModMessage(message, database);
    })
    .catch((error) => {
      console.error("Message processing failed:", error);
    });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopModerationExpiryWorker();
    stopAutoModRetryWorker();
    database.close();
    client.destroy();
    process.exit(0);
  });
}

await client.login(config.token);
