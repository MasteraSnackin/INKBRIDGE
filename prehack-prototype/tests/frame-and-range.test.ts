import assert from "node:assert/strict";
import test from "node:test";
import { parseByteRange } from "../lib/byte-range.ts";
import {
  finalFrameSeconds,
  frameForSeconds,
  snapSecondsToFrame,
} from "../lib/render-spec.ts";

test("transition times snap to the 25 fps output grid", () => {
  assert.equal(snapSecondsToFrame(2.1), 2.12);
  assert.equal(snapSecondsToFrame(3.7), 3.72);
  assert.equal(frameForSeconds(2.12), 53);
});

test("the final timestamp is the last real output frame", () => {
  assert.equal(finalFrameSeconds(6), 5.96);
  assert.equal(frameForSeconds(finalFrameSeconds(6)), 149);
});

test("byte ranges support bounded, open and suffix forms", () => {
  assert.deepEqual(parseByteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99 });
});

test("unsatisfiable or malformed byte ranges are rejected", () => {
  assert.equal(parseByteRange("bytes=100-", 100), null);
  assert.equal(parseByteRange("bytes=20-10", 100), null);
  assert.equal(parseByteRange("bytes=-0", 100), null);
  assert.equal(parseByteRange("bytes=", 100), null);
});
