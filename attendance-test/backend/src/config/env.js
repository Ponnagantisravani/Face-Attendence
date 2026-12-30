require('dotenv').config();

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

function parseIntOr(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseFloatOr(value, fallback) {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

const DEFAULT_RENDER_ORIGIN = 'https://face-attendence-a1y2.onrender.com';
const configuredOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const corsOriginSet = new Set(configuredOrigins);
corsOriginSet.add(DEFAULT_RENDER_ORIGIN);
if (process.env.RENDER_EXTERNAL_URL) {
  corsOriginSet.add(process.env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, ''));
}

const env = {
  port: parseIntOr(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigins: Array.from(corsOriginSet),

  databaseUrl: process.env.DATABASE_URL || '',
  databaseSsl: parseBool(process.env.DATABASE_SSL, true),
  dbPoolMax: parseIntOr(process.env.DB_POOL_MAX, 20),

  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',

  commonFirstLoginPassword: process.env.COMMON_FIRST_LOGIN_PASSWORD || '123456',
  enrollmentWindowMinutes: parseIntOr(process.env.ENROLLMENT_WINDOW_MINUTES, 15),

  embeddingEncryptionKey: process.env.EMBEDDING_ENCRYPTION_KEY || '',
  embeddingDim: parseIntOr(process.env.EMBEDDING_DIM, 192),
  faceSimilarityThreshold: parseFloatOr(process.env.FACE_SIMILARITY_THRESHOLD, 0.72),
  demoEmbeddingDim: parseIntOr(process.env.DEMO_EMBEDDING_DIM, 128),
  demoFaceSimilarityThreshold: parseFloatOr(process.env.DEMO_FACE_SIMILARITY_THRESHOLD, 0.8),
  roomCodeTtlSeconds: parseIntOr(process.env.ROOM_CODE_TTL_SECONDS, 120),
  roomCodeRotationSeconds: parseIntOr(process.env.ROOM_CODE_ROTATION_SECONDS, 30),
  loginMaxFailedAttempts: parseIntOr(process.env.LOGIN_MAX_FAILED_ATTEMPTS, 5),
  loginRateWindowMs: parseIntOr(process.env.LOGIN_RATE_WINDOW_MS, 15 * 60 * 1000),
  markMaxFailedAttempts: parseIntOr(process.env.MARK_MAX_FAILED_ATTEMPTS, 5),
  markRateWindowMs: parseIntOr(process.env.MARK_RATE_WINDOW_MS, 2 * 60 * 1000),

  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
};

function validateRuntimeEnv() {
  const missing = [];
  if (!env.databaseUrl) missing.push('DATABASE_URL');
  if (!env.jwtSecret) missing.push('JWT_SECRET');
  if (!env.embeddingEncryptionKey) missing.push('EMBEDDING_ENCRYPTION_KEY');

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  if (!/^[0-9a-fA-F]{64}$/.test(env.embeddingEncryptionKey)) {
    throw new Error('EMBEDDING_ENCRYPTION_KEY must be a 64-character hex string (32 bytes for AES-256-GCM)');
  }
}

module.exports = { env, validateRuntimeEnv };
