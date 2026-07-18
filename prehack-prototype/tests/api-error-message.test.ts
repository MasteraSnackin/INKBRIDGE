import assert from "node:assert/strict";
import test from "node:test";
import { apiErrorMessage } from "../lib/api-error-message.ts";

test("API error copy preserves the current string contract", () => {
  assert.equal(
    apiErrorMessage({ error: "Transition settings are invalid" }, 400),
    "Transition settings are invalid",
  );
});

test("API error copy accepts a future structured contract", () => {
  assert.equal(
    apiErrorMessage({ error: { code: "INVALID", message: "Try a different value" } }, 422),
    "Try a different value",
  );
});

test("API error copy falls back safely for missing or malformed errors", () => {
  assert.equal(apiErrorMessage({}, 502), "Local request failed (502)");
  assert.equal(apiErrorMessage({ error: { message: 123 } }, 500), "Local request failed (500)");
  assert.equal(apiErrorMessage("not an object", 503), "Local request failed (503)");
});
