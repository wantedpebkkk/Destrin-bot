export function loadConfig(env = process.env) {
  const token = env.DISCORD_TOKEN?.trim();
  if (!token) {
    throw new Error("DISCORD_TOKEN must be set");
  }

  const prefix = env.COMMAND_PREFIX ?? "?";
  if (!prefix || prefix.length > 5 || /\s/.test(prefix)) {
    throw new Error("COMMAND_PREFIX must be 1-5 non-whitespace characters");
  }

  return {
    token,
    prefix,
    databasePath: env.DATABASE_PATH || "data/destrin.sqlite",
  };
}
