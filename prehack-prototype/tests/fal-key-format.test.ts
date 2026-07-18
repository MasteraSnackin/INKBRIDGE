import assert from "node:assert/strict";
import test from "node:test";
import {
  envFileContainsFalKey,
  rewriteFalKeyEnv,
  validateFalCredential,
} from "../lib/fal-key-format.ts";

const CANARY_KEY = "kid_1234567890:secret_ABCDEFGHIJKLMNOPQRSTUVWXYZ";

test("fal credentials require a bounded key_id:key_secret value", () => {
  assert.equal(validateFalCredential(CANARY_KEY), CANARY_KEY);
  for (const invalid of [
    "",
    "missing_separator_123456",
    ":missing_key_id_123456",
    "missing_secret_123456:",
    "kid_1234567890:secret with space",
    "kid_1234567890:secret\nsecond-line",
    "kid_1234567890:secret\0suffix",
    `kid:${"a".repeat(513)}`,
  ]) {
    assert.throws(() => validateFalCredential(invalid));
  }
});

test("rewriting .env.local preserves unrelated settings and replaces every old key", () => {
  const original = [
    "# local settings",
    "FOO=bar",
    "export FAL_KEY=old:key",
    "FAL_KEY=duplicate:key",
    "BAZ=qux",
    "",
  ].join("\n");
  const rewritten = rewriteFalKeyEnv(original, CANARY_KEY);

  assert.match(rewritten, /# local settings/);
  assert.match(rewritten, /FOO=bar/);
  assert.match(rewritten, /BAZ=qux/);
  assert.equal(rewritten.match(/^FAL_KEY=/gm)?.length, 1);
  assert.match(rewritten, new RegExp(`FAL_KEY=${CANARY_KEY}$`, "m"));
  assert.equal(envFileContainsFalKey(rewritten), true);
});

test("removing a fal key leaves unrelated .env.local settings intact", () => {
  const withoutKey = rewriteFalKeyEnv(`FOO=bar\nFAL_KEY=${CANARY_KEY}\nBAZ=qux\n`);
  assert.equal(withoutKey, "FOO=bar\nBAZ=qux\n");
  assert.equal(envFileContainsFalKey(withoutKey), false);
});
