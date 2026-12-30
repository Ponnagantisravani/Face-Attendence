export const EMBEDDING_DIM = 192;
export const DEFAULT_FACE_MODEL_VERSION = 'mobilefacenet-v1';
export const DEFAULT_MATCH_THRESHOLD = 0.72;

export const LIVENESS_CHALLENGES = ['BLINK', 'TURN_LEFT', 'TURN_RIGHT'] as const;
export type LivenessChallenge = (typeof LIVENESS_CHALLENGES)[number];

export interface FaceBoxLike {
  width: number;
  height: number;
}

export function pickRandomLivenessChallenge(rng: () => number = Math.random): LivenessChallenge {
  const idx = Math.floor(rng() * LIVENESS_CHALLENGES.length);
  const clamped = Math.max(0, Math.min(LIVENESS_CHALLENGES.length - 1, idx));
  return LIVENESS_CHALLENGES[clamped];
}

export function getChallengeInstruction(challenge: LivenessChallenge): string {
  switch (challenge) {
    case 'BLINK':
      return 'Blink both eyes naturally';
    case 'TURN_LEFT':
      return 'Turn your head slightly LEFT, then look straight';
    case 'TURN_RIGHT':
      return 'Turn your head slightly RIGHT, then look straight';
  }
}

export function pickLargestFaceIndex(boxes: FaceBoxLike[]): number {
  if (!Array.isArray(boxes) || boxes.length === 0) return -1;
  let bestIdx = 0;
  let bestArea = boxes[0].width * boxes[0].height;
  for (let i = 1; i < boxes.length; i++) {
    const area = boxes[i].width * boxes[i].height;
    if (area > bestArea) {
      bestArea = area;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function validateEmbedding192(
  vec: unknown,
  expectedDim: number = EMBEDDING_DIM
): { valid: boolean; error?: string } {
  if (!Array.isArray(vec)) {
    return { valid: false, error: 'Embedding must be an array of numbers.' };
  }
  if (vec.length !== expectedDim) {
    return {
      valid: false,
      error: `Expected ${expectedDim} embedding values, received ${vec.length}.`,
    };
  }
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const val = vec[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { valid: false, error: `Embedding value at index ${i} is not a finite number.` };
    }
    sumSq += val * val;
  }
  if (sumSq <= 1e-12) {
    return { valid: false, error: 'Embedding vector cannot be all zeros.' };
  }
  return { valid: true };
}

export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) {
    return vec.map(() => 0);
  }
  return vec.map(v => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom <= 1e-12 ? 0 : dot / denom;
}
