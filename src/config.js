export function loadConfig(env = process.env) {
  const token = env.DISCORD_TOKEN?.trim();
  if (!token) {
    throw new Error("DISCORD_TOKEN must be set");
  }

  let supportUrl;
  if (env.SUPPORT_URL) {
    try {
      supportUrl = new URL(env.SUPPORT_URL);
    } catch {
      throw new Error("SUPPORT_URL must be a valid HTTPS URL");
    }
    if (supportUrl.protocol !== "https:") {
      throw new Error("SUPPORT_URL must be a valid HTTPS URL");
    }
  }

  return {
    token,
    prefix: "?",
    databasePath: env.DATABASE_PATH || "data/destrin.sqlite",
    supportUrl: supportUrl?.toString(),
  };
}
