import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { decryptToken, encryptToken } from "./token-encryption.ts";

test("encrypted Slack tokens round-trip and detect tampering", () => {
  const previousKey = process.env.TOKEN_ENCRYPTION_KEY;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

  try {
    const encrypted = encryptToken("test-slack-token");
    assert.equal(
      decryptToken(encrypted.ciphertext, encrypted.iv, encrypted.authTag),
      "test-slack-token",
    );

    const tampered = Buffer.from(encrypted.ciphertext);
    tampered[0] ^= 1;
    assert.throws(() =>
      decryptToken(tampered, encrypted.iv, encrypted.authTag),
    );
  } finally {
    if (previousKey === undefined) {
      delete process.env.TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.TOKEN_ENCRYPTION_KEY = previousKey;
    }
  }
});

test("token encryption rejects a missing key", () => {
  const previousKey = process.env.TOKEN_ENCRYPTION_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY;

  try {
    assert.throws(() => encryptToken("test-slack-token"), {
      message: "TOKEN_ENCRYPTION_KEY is required for Slack token storage",
    });
  } finally {
    if (previousKey !== undefined) {
      process.env.TOKEN_ENCRYPTION_KEY = previousKey;
    }
  }
});
