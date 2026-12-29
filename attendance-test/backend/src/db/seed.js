require('dotenv').config();
const bcrypt = require('bcryptjs');
const { withTransaction, closePool } = require('../config/db');
const { env } = require('../config/env');
const { encryptEmbedding } = require('../modules/attendance/crypto');
const { normalizeVector } = require('../modules/attendance/similarity');

const STUDENT_COUNT = 105;
const COORDINATOR_COUNT = 3;
const FACULTY_COUNT = 3;

function buildDeterministicVector(seedIndex, dim) {
  const vec = new Array(dim);
  for (let i = 0; i < dim; i++) {
    vec[i] = Math.sin((seedIndex + 1) * 13.37 + i * 0.61803398875);
  }
  return normalizeVector(vec);
}

async function seed() {
  const studentPassword = process.env.SEED_STUDENT_PASSWORD;
  const coordinatorPassword = process.env.SEED_COORDINATOR_PASSWORD;
  const facultyPassword = process.env.SEED_FACULTY_PASSWORD;
  const enrollFaces = String(process.env.SEED_ENROLL_FACES || 'false').toLowerCase() === 'true';

  if (!studentPassword || !coordinatorPassword || !facultyPassword) {
    throw new Error(
      'Missing seed password environment variables. Set SEED_STUDENT_PASSWORD, SEED_COORDINATOR_PASSWORD, and SEED_FACULTY_PASSWORD in .env.'
    );
  }

  if (enrollFaces && !/^[0-9a-fA-F]{64}$/.test(env.embeddingEncryptionKey)) {
    throw new Error('EMBEDDING_ENCRYPTION_KEY (64 hex chars) is required when SEED_ENROLL_FACES=true.');
  }

  console.log('[Seed] Hashing role passwords from environment variables...');
  const [studentHash, coordHash, facultyHash] = await Promise.all([
    bcrypt.hash(studentPassword, 10),
    bcrypt.hash(coordinatorPassword, 10),
    bcrypt.hash(facultyPassword, 10),
  ]);

  const subjects = [
    { code: 'CS301', name: 'Data Structures & Algorithms', isLab: false },
    { code: 'CS302', name: 'Operating Systems', isLab: false },
    { code: 'CS305L', name: 'Computer Networks Lab (3 Hours)', isLab: true },
  ];

  await withTransaction(async client => {
    const subjectIds = [];
    for (const s of subjects) {
      const { rows } = await client.query(
        `INSERT INTO subjects (code, name, is_lab)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_lab = EXCLUDED.is_lab
         RETURNING id`,
        [s.code, s.name, s.isLab]
      );
      subjectIds.push(rows[0].id);
    }

    // Seed Faculty
    for (let i = 1; i <= FACULTY_COUNT; i++) {
      const roll = `FAC${String(i).padStart(3, '0')}`;
      const email = `faculty${i}@college.test`;
      await client.query(
        `INSERT INTO users (roll_number, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'faculty')
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [roll, email, `Prof. Faculty ${i}`, facultyHash]
      );
    }

    // Seed Coordinators (also enrolled in subjects)
    const enrolledUserIds = [];
    for (let i = 1; i <= COORDINATOR_COUNT; i++) {
      const roll = `COORD${String(i).padStart(3, '0')}`;
      const email = `coord${i}@college.test`;
      const { rows } = await client.query(
        `INSERT INTO users (roll_number, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'coordinator')
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
         RETURNING id`,
        [roll, email, `Student Coordinator ${i}`, coordHash]
      );
      enrolledUserIds.push({ id: rows[0].id, seedIndex: 1000 + i });
    }

    // Seed 105 Students
    for (let i = 1; i <= STUDENT_COUNT; i++) {
      const padded = String(i).padStart(3, '0');
      const roll = `STU${padded}`;
      const email = `student${padded}@college.test`;
      const { rows } = await client.query(
        `INSERT INTO users (roll_number, email, full_name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'student')
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
         RETURNING id`,
        [roll, email, `Test Student ${padded}`, studentHash]
      );
      enrolledUserIds.push({ id: rows[0].id, seedIndex: i });
    }

    // Enroll all students + coordinators in all seeded subjects
    for (const subjectId of subjectIds) {
      for (const u of enrolledUserIds) {
        await client.query(
          `INSERT INTO subject_enrollments (subject_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [subjectId, u.id]
        );
      }
    }

    // Optional synthetic face enrollment for k6 load testing
    if (enrollFaces) {
      console.log('[Seed] SEED_ENROLL_FACES=true — enrolling encrypted synthetic embeddings...');
      for (const u of enrolledUserIds) {
        const vec = buildDeterministicVector(u.seedIndex, env.embeddingDim);
        const encrypted = encryptEmbedding(vec, env.embeddingEncryptionKey);

        await client.query(
          `UPDATE users SET consent_given_at = COALESCE(consent_given_at, NOW()) WHERE id = $1`,
          [u.id]
        );
        await client.query(
          `INSERT INTO face_embeddings (user_id, embedding_ciphertext, iv, auth_tag, key_version, model_version)
           VALUES ($1, $2, $3, $4, 1, 'seed-synthetic-v1')
           ON CONFLICT (user_id) DO UPDATE
           SET embedding_ciphertext = EXCLUDED.embedding_ciphertext,
               iv = EXCLUDED.iv,
               auth_tag = EXCLUDED.auth_tag`,
          [u.id, encrypted.ciphertext, encrypted.iv, encrypted.authTag]
        );
      }
    }
  });

  const totalAccounts = STUDENT_COUNT + COORDINATOR_COUNT + FACULTY_COUNT;
  console.log(
    `[Seed] Done! Seeded ${totalAccounts} accounts (${STUDENT_COUNT} students, ${COORDINATOR_COUNT} coordinators, ${FACULTY_COUNT} faculty) and ${subjects.length} subjects.`
  );
  console.log('[Seed] Sample logins:');
  console.log('  - Faculty:     faculty1@college.test  (password: SEED_FACULTY_PASSWORD)');
  console.log('  - Coordinator: coord1@college.test    (password: SEED_COORDINATOR_PASSWORD)');
  console.log('  - Student:     student001@college.test .. student105@college.test (password: SEED_STUDENT_PASSWORD)');
}

if (require.main === module) {
  seed()
    .then(async () => {
      await closePool();
    })
    .catch(async err => {
      console.error('[Seed] Failed:', err.message);
      await closePool();
      process.exit(1);
    });
}

module.exports = { seed, buildDeterministicVector };
