/**
 * Validates and L2-normalizes a face embedding vector.
 */
function validateEmbedding(vector, expectedDim = 192) {
  if (!Array.isArray(vector) || vector.length !== expectedDim) {
    return {
      valid: false,
      error: `Face embedding must be an array of ${expectedDim} numbers.`,
    };
  }

  for (let i = 0; i < vector.length; i++) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      return {
        valid: false,
        error: `Face embedding contains invalid number at index ${i}.`,
      };
    }
  }

  return { valid: true };
}

function normalizeVector(vector) {
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSq);
  if (!norm || !Number.isFinite(norm)) {
    throw new Error('Cannot normalize zero-magnitude face embedding.');
  }
  return vector.map(v => v / norm);
}

/**
 * Computes cosine similarity in [-1, 1] between two equal-length vectors.
 */
function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length || vecA.length === 0) {
    throw new Error('Vectors must have the same non-zero length.');
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!denom) return 0;
  return dot / denom;
}

module.exports = { validateEmbedding, normalizeVector, cosineSimilarity };
