require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { withTransaction, query, closePool } = require('../config/db');

const CSV_PATH = path.resolve(__dirname, '../../data/students.csv');
const PINS_OUT_PATH = path.resolve(__dirname, '../../data/student-onetime-pins.csv');

function parseStudentsCsv(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    throw new Error('students.csv has no student rows.');
  }

  const header = lines[0].split(',').map(h => h.trim().toLowerCase());
  const rollIdx = header.indexOf('roll_number');
  const nameIdx = header.indexOf('name');
  const secIdx = header.indexOf('section');
  const roleIdx = header.indexOf('role');

  if (rollIdx === -1 || nameIdx === -1 || secIdx === -1 || roleIdx === -1) {
    throw new Error('students.csv must contain columns: roll_number,name,section,role');
  }

  const students = [];
  const seenRolls = new Set();

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    const rollNumber = (parts[rollIdx] || '').trim();
    const fullName = (parts[nameIdx] || '').trim();
    const section = (parts[secIdx] || '').trim();
    const role = (parts[roleIdx] || 'student').trim().toLowerCase();

    if (!rollNumber || !fullName) continue;
    if (seenRolls.has(rollNumber.toUpperCase())) {
      throw new Error(`Duplicate roll_number in CSV: ${rollNumber}`);
    }
    seenRolls.add(rollNumber.toUpperCase());

    students.push({
      rollNumber,
      email: `${rollNumber.toLowerCase()}@student.college.local`,
      fullName,
      section,
      role: ['student', 'coordinator', 'faculty'].includes(role) ? role : 'student',
    });
  }

  return students;
}

async function hashPinsInBatches(students, batchSize = 16) {
  const results = [];
  for (let i = 0; i < students.length; i += batchSize) {
    const batch = students.slice(i, i + batchSize);
    const hashed = await Promise.all(
      batch.map(async s => {
        const oneTimePin = String(crypto.randomInt(100000, 1000000));
        const pinHash = await bcrypt.hash(oneTimePin, 10);
        return { ...s, oneTimePin, pinHash };
      })
    );
    results.push(...hashed);
  }
  return results;
}

async function importStudents() {
  if (!fs.existsSync(CSV_PATH)) {
    throw new Error(`CSV file not found at ${CSV_PATH}`);
  }

  const parsed = parseStudentsCsv(CSV_PATH);
  console.log(`[Import] Parsed ${parsed.length} students from students.csv. Generating one-time PIN hashes...`);

  const prepared = await hashPinsInBatches(parsed);

  const rollNumbers = prepared.map(s => s.rollNumber);
  const emails = prepared.map(s => s.email);
  const fullNames = prepared.map(s => s.fullName);
  const sections = prepared.map(s => s.section);
  const roles = prepared.map(s => s.role);
  const pinHashes = prepared.map(s => s.pinHash);

  let removedFakeCount = 0;

  await withTransaction(async client => {
    // 1. Remove fake seeded test students & fake COORD001-003 accounts (keeps faculty)
    const delRes = await client.query(
      `DELETE FROM users
       WHERE (role = 'student' AND (roll_number LIKE 'STU%' OR email LIKE 'student%@college.test'))
          OR (role = 'coordinator' AND (roll_number LIKE 'COORD%' OR email LIKE 'coord%@college.test'))`
    );
    removedFakeCount = delRes.rowCount;

    // 2. Bulk upsert real students from CSV (preserves faculty multi-role accounts & passwords)
    await client.query(
      `INSERT INTO users (roll_number, email, full_name, section, role, roles, password_hash, pin_hash, pin_used_at, bound_device_id, device_bound_at)
       SELECT r, e, n, sec, rl,
              CASE WHEN rl = 'coordinator' THEN ARRAY['student', 'coordinator'] ELSE ARRAY[rl] END,
              NULL, ph, NULL, NULL, NULL
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
            AS t(r, e, n, sec, rl, ph)
       ON CONFLICT (roll_number) DO UPDATE
       SET full_name = EXCLUDED.full_name,
           section = EXCLUDED.section,
           role = EXCLUDED.role,
           roles = CASE
             WHEN 'faculty' = ANY(users.roles) THEN users.roles
             ELSE EXCLUDED.roles
           END,
           password_hash = CASE
             WHEN 'faculty' = ANY(users.roles) THEN users.password_hash
             ELSE NULL
           END,
           pin_hash = EXCLUDED.pin_hash,
           pin_used_at = NULL`,
      [rollNumbers, emails, fullNames, sections, roles, pinHashes]
    );

    // 3. Enroll all real students & roster coordinators in all existing subjects
    await client.query(
      `INSERT INTO subject_enrollments (subject_id, user_id)
       SELECT s.id, u.id
       FROM subjects s
       CROSS JOIN users u
       WHERE u.role IN ('student', 'coordinator')
       ON CONFLICT DO NOTHING`
    );
  });

  // 4. Write plaintext one-time PINs ONLY to local gitignored CSV file (NEVER print PINs to stdout)
  const pinLines = ['roll_number,name,section,one_time_pin'];
  for (const s of prepared) {
    const safeName = s.fullName.includes(',') ? `"${s.fullName.replace(/"/g, '""')}"` : s.fullName;
    pinLines.push(`${s.rollNumber},${safeName},${s.section},${s.oneTimePin}`);
  }
  fs.writeFileSync(PINS_OUT_PATH, pinLines.join('\n') + '\n', 'utf8');

  // 5. Query and print counts per section from Neon
  const { rows: sectionCounts } = await query(
    `SELECT section, COUNT(*)::int AS count
     FROM users
     WHERE role = 'student'
     GROUP BY section
     ORDER BY section ASC`
  );

  const total = sectionCounts.reduce((acc, r) => acc + r.count, 0);
  console.log(`[Import] Removed ${removedFakeCount} fake test students.`);
  console.log(`[Import] Imported ${total} students into Neon and saved one-time PINs to data/student-onetime-pins.csv (gitignored).`);
  console.log('[Import] Student count per section:');
  for (const row of sectionCounts) {
    console.log(`  Section ${row.section}: ${row.count}`);
  }
  console.log(`  Total: ${total}`);
}

if (require.main === module) {
  importStudents()
    .then(async () => {
      await closePool();
    })
    .catch(async err => {
      console.error('[Import] Failed:', err.message);
      await closePool();
      process.exit(1);
    });
}

module.exports = { importStudents };
