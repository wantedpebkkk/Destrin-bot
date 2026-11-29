import test from "node:test";
import assert from "node:assert/strict";
import { createRegistry } from "../src/registry.js";

const handler = async () => {};
const definition = (name, aliases = []) => ({
  name,
  aliases,
  category: "General",
  description: name,
  execute: handler,
});

test("aliases resolve to one canonical command", () => {
  const registry = createRegistry([definition("purge", ["p", "clean"])]);

  assert.equal(registry.get("P"), registry.get("purge"));
  assert.equal(registry.get("CLEAN"), registry.get("purge"));
  assert.deepEqual(registry.canonicalCommands().map(({ name }) => name), ["purge"]);
});

test("rejects duplicate names and aliases", () => {
  assert.throws(
    () => createRegistry([definition("help", ["h"]), definition("h")]),
    /Duplicate command/,
  );
});
