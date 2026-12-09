import assert from "node:assert/strict";
import test from "node:test";
import { geminiFallbackTarget } from "../src/utils/geminiFallback.js";

test("tries another model after fetch, quota, availability, and server errors", () => {
  for (const status of [0, 400, 404, 429, 500, 502, 503, 504]) {
    assert.equal(geminiFallbackTarget(status), "model");
  }
});

test("tries another key for authentication errors", () => {
  assert.equal(geminiFallbackTarget(401), "key");
  assert.equal(geminiFallbackTarget(403), "key");
});

test("stops model fallback for unrelated statuses", () => {
  assert.equal(geminiFallbackTarget(422), "stop");
});
