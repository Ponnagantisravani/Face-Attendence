const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function parseKey(hexKey) {
  if (!hexKey || !/^[0-9a-fA-F]{64}$/.test(hexKey)) {
    throw new Error('Invalid AES-256-GCM key: expected 64 hex characters (32 bytes).');
  }
  return Buffer.from(hexKey, 'hex');
}

/**
 * Encrypts a float32 face embedding array using AES-256-GCM.
 * Raw embeddings are never stored in plaintext and photos are never accepted.
 */
function encryptEmbedding(embeddingArray, hexKey) {
  if (!Array.isArray(embeddingArray) || embeddingArray.length === 0) {
    throw new Error('Embedding must be a non-empty numeric array.');
  }

  const key = parseKey(hexKey);
  const float32 = Float32Array.from(embeddingArray);
  const plaintext = Buffer.from(float32.buffer, float32.byteOffset, float32.byteLength);

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return { ciphertext, iv, authTag };
}

/**
 * Decrypts an AES-256-GCM encrypted embedding back into a Float32Array.
 */
function decryptEmbedding(ciphertext, iv, authTag, hexKey) {
  const key = parseKey(hexKey);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(iv));
  decipher.setAuthTag(Buffer.from(authTag));

  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertext)),
    decipher.final(),
  ]);

  if (plaintext.byteLength % 4 !== 0) {
    throw new Error('Corrupted embedding buffer length.');
  }

  const count = plaintext.byteLength / 4;
  const result = new Array(count);
  for (let i = 0; i < count; i++) {
    result[i] = plaintext.readFloatLE(i * 4);
  }
  return result;
}

module.exports = { encryptEmbedding, decryptEmbedding };
