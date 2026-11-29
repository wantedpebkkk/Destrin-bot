import test from "node:test";
import assert from "node:assert/strict";
import { calculate } from "../src/calculator.js";

test("calculates arithmetic with precedence and parentheses", () => {
  assert.equal(calculate("(12 + 8) * 3"), 60);
  assert.equal(calculate("2 + 3 * 4"), 14);
  assert.equal(calculate("2 ** 3"), 8);
});

test("rejects code, malformed expressions, division by zero, and non-finite results", () => {
  for (const expression of [
    "process.exit()",
    "1 +",
    "1 / 0",
    "10 ** 10000",
    "1; 2",
  ]) {
    assert.throws(() => calculate(expression));
  }
});
