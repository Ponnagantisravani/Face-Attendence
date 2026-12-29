require('dotenv').config();
const bcrypt = require('bcryptjs');
const { withTransaction, closePool } = require('../config/db');
const { env } = require('../config/env');

const DEMO_PIN = '123456';

const DEMO_ACCOUNTS = [
  { rollNumber: 'DEMO-COORD', fullName: 'Demo Coordinator', role: 'coordinator' },
  { rollNumber: 'DEMO-STU-01', fullName: 'Demo Student 01', role: 'student' },
  { rollNumber: 'DEMO-STU-02', fullName: 'Demo Student 02', role: 'student' },
  { rollNumber: 'DEMO-STU-03', fullName: 'Demo Student 03', role: 'student' },
  { rollNumber: 'DEMO-STU-04', fullName: 'Demo Student 04', role: 'student' },
];

async function seedDemoData() {
  if (env.nodeEnv !== 'development') {
    throw new Error('Demo data can ONLY be seeded when NODE_ENV=development.');
  }

  const pinHash = await bcrypt.hash(DEMO_PIN, 10);

  await withTransaction(async client => {
    const userIds = [];
    for (const acc of DEMO_ACCOUNTS) {
      const email = `${acc.rollNumber.toLowerCase()}@demo.local`;
      const { rows } = await client.query(
        `INSERT INTO users
           (roll_number, email, full_name, section, role, password_hash, pin_hash, pin_used_at, bound_device_id, device_bound_at, consent_given_at)
         VALUES ($1, $2, $3, 'DEMO', $4, NULL, $5, NULL, NULL, NULL, NULL)
         ON CONFLICT (roll_number) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             section = 'DEMO',
             role = EXCLUDED.role,
             password_hash = NULL,
             pin_hash = EXCLUDED.pin_hash,
             pin_used_at = NULL,
             bound_device_id = NULL,
             device_bound_at = NULL,
             consent_given_at = NULL
         RETURNING id`,
        [acc.rollNumber, email, acc.fullName, acc.role, pinHash]
      );
      userIds.push(rows[0].id);
    }

    // Clear any previous demo face embeddings so fresh enrollment can be tested cleanly
    await client.query(`DELETE FROM demo_face_embeddings WHERE user_id = ANY($1::uuid[])`, [userIds]);

    // Enroll all 5 demo accounts in existing subjects
    await client.query(
      `INSERT INTO subject_enrollments (subject_id, user_id)
       SELECT s.id, u.id
       FROM subjects s
       CROSS JOIN users u
       WHERE u.section = 'DEMO'
       ON CONFLICT DO NOTHING`
    );
  });

  console.log('[Demo Seed] Seeded 5 isolated DEMO accounts (1 coordinator, 4 students in section DEMO).');
  console.log('[Demo Seed] Real students in Sections 1-4 were NOT touched.');
}

async function deleteDemoData() {
  let deletedSessions = 0;
  let deletedDemoFaces = 0;
  let deletedUsers = 0;

  await withTransaction(async client => {
    const sessRes = await client.query(
      `DELETE FROM attendance_sessions
       WHERE section = 'DEMO'
          OR coordinator_id IN (SELECT id FROM users WHERE section = 'DEMO' OR roll_number LIKE 'DEMO-%')`
    );
    deletedSessions = sessRes.rowCount;

    // Delete all rows from separate demo_face_embeddings table
    const faceRes = await client.query(`DELETE FROM demo_face_embeddings`);
    deletedDemoFaces = faceRes.rowCount;

    const userRes = await client.query(
      `DELETE FROM users WHERE section = 'DEMO' OR roll_number LIKE 'DEMO-%'`
    );
    deletedUsers = userRes.rowCount;
  });

  console.log(
    `[Demo Clean] Deleted ${deletedSessions} demo session(s), ${deletedDemoFaces} demo face embedding(s), and ${deletedUsers} demo account(s).`
  );
  console.log('[Demo Clean] Real students in Sections 1-4 remain completely intact.');
}

if (require.main === module) {
  const cmd = (process.argv[2] || '').toLowerCase();
  const runner = cmd === 'seed' ? seedDemoData : cmd === 'clean' ? deleteDemoData : null;
  if (!runner) {
    console.error('Usage: node src/db/demoData.js <seed|clean>');
    process.exit(1);
  }
  runner()
    .then(async () => {
      await closePool();
    })
    .catch(async err => {
      console.error('[Demo Data Error]', err.message);
      await closePool();
      process.exit(1);
    });
}

module.exports = { seedDemoData, deleteDemoData, DEMO_ACCOUNTS };
