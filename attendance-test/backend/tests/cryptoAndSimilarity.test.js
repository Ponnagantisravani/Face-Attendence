const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { encryptEmbedding, decryptEmbedding } = require('../src/modules/attendance/crypto');
const { validateEmbedding, normalizeVector, cosineSimilarity } = require('../src/modules/attendance/similarity');

const TEST_KEY = crypto.randomBytes(32).toString('hex');

test('AES-256-GCM embedding encryption round-trips 192-dim float vector', () => {
  const original = Array.from({ length: 192 }, (_, i) => Math.sin(i * 0.25));
  const normalized = normalizeVector(original);

  const { ciphertext, iv, authTag } = encryptEmbedding(normalized, TEST_KEY);
  assert.equal(iv.length, 12);
  assert.equal(authTag.length, 16);

  const decrypted = decryptEmbedding(ciphertext, iv, authTag, TEST_KEY);
  assert.equal(decrypted.length, 192);

  const sim = cosineSimilarity(normalized, decrypted);
  assert.ok(sim > 0.999999, `Expected similarity ~1.0, got ${sim}`);
});

test('AES-256-GCM rejects tampered ciphertext', () => {
  const vec = normalizeVector(Array.from({ length: 192 }, (_, i) => i + 1));
  const { ciphertext, iv, authTag } = encryptEmbedding(vec, TEST_KEY);

  const tampered = Buffer.from(ciphertext);
  tampered[0] ^= 0xff;

  assert.throws(() => decryptEmbedding(tampered, iv, authTag, TEST_KEY));
});

test('validateEmbedding rejects wrong dimension or NaN', () => {
  assert.equal(validateEmbedding([1, 2, 3], 192).valid, false);
  const bad = new Array(192).fill(0.1);
  bad[10] = Number.NaN;
  assert.equal(validateEmbedding(bad, 192).valid, false);
});

test('cosineSimilarity distinguishes matching vs non-matching vectors', () => {
  const a = normalizeVector(Array.from({ length: 192 }, (_, i) => Math.sin(i + 1)));
  const b = normalizeVector(Array.from({ length: 192 }, (_, i) => Math.cos(i * 3.1)));
  assert.ok(cosineSimilarity(a, a) > 0.9999);
  assert.ok(cosineSimilarity(a, b) < 0.72);
});
