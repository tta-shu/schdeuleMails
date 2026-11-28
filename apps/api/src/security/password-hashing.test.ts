import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword, verifyPassword } from "./password-hashing.ts";

test("password hashes are salted and verify only the original password", async () => {
  const password = "correct horse battery staple";
  const firstHash = await hashPassword(password);
  const secondHash = await hashPassword(password);

  assert.notEqual(firstHash, secondHash);
  assert.equal(await verifyPassword(password, firstHash), true);
  assert.equal(await verifyPassword("different password", firstHash), false);
});

test("password verification rejects malformed hashes", async () => {
  assert.equal(await verifyPassword("password", "invalid"), false);
});
