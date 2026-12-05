import { test } from "node:test";
import assert from "node:assert/strict";
import { passwordRule, weakPassword } from "../src/password";

test("the web wallet's password: 8+ characters, or 10+ digits; a 6-digit PIN is refused", () => {
  for (const weak of ["246810", "58301492", "123456789", "password", "aaaaaaaa", "abcabcabc", "qwerty123", "x".repeat(129)]) assert.ok(weakPassword(weak, 10), weak);
  for (const fine of ["5830149217", "Orbit-Hat-2046", "correct horse battery", "kXr9!pq2"]) assert.equal(weakPassword(fine, 10), null, fine);
  assert.equal(passwordRule(10), "At least 8 characters. Avoid runs, repeats and dates.");
});

test("the extension keeps its rule: 6 or more digits allowed", () => {
  assert.equal(weakPassword("246810", 6), null);
  assert.ok(weakPassword("123456", 6));
  assert.match(passwordRule(6), /6 or more digits/);
});
