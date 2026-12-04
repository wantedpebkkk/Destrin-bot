export function createRegistry(commands) {
  const byName = new Map();
  const canonical = [];

  for (const command of commands) {
    if (!command.name || !command.execute || !command.category) {
      throw new TypeError("Commands require a name, category, and handler");
    }
    if (byName.has(command.name.toLowerCase())) {
      throw new Error(`Duplicate command name: ${command.name}`);
    }
    const aliases = [...new Set((command.aliases ?? []).map((alias) => alias.toLowerCase()))];
    const registered = { ...command, name: command.name.toLowerCase(), aliases };
    for (const name of [registered.name, ...aliases]) {
      if (byName.has(name)) {
        throw new Error(`Duplicate command name or alias: ${name}`);
      }
      byName.set(name, registered);
    }
    canonical.push(registered);
  }

  return {
    get(name) {
      return byName.get(name.toLowerCase());
    },
    canonicalCommands() {
      return [...canonical];
    },
  };
}
