import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const { decryptSecret, encryptSecret } = await import('../server/youtube.mjs');

test('refresh tokens encrypt and decrypt with their owner/channel context', () => {
  const token = 'google-refresh-token-test-value';
  const ciphertext = encryptSecret(token, 'owner-1:channel-1');
  assert.notEqual(ciphertext, token);
  assert.equal(ciphertext.includes(token), false);
  assert.equal(decryptSecret(ciphertext, 'owner-1:channel-1'), token);
});

test('encrypted refresh tokens cannot be moved to another owner or channel', () => {
  const ciphertext = encryptSecret('refresh-token', 'owner-1:channel-1');
  assert.throws(() => decryptSecret(ciphertext, 'owner-2:channel-1'), /could not be decrypted/);
  assert.throws(() => decryptSecret(ciphertext, 'owner-1:channel-2'), /could not be decrypted/);
});

test('malformed encrypted token values are rejected', () => {
  assert.throws(() => decryptSecret('plaintext-token', 'owner-1:channel-1'), /is invalid/);
});
