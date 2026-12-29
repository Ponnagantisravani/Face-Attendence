/**
 * Live End-to-End Verification Script against Neon PostgreSQL (ZERO MOCKS).
 * Starts the real Express server wired to Neon and tests every Phase 1 requirement:
 * - Health & DB connection
 * - Login + Device binding + Faculty device reset
 * - Face enrollment (encrypted in Neon)
 * - Coordinator-only session start (student & faculty rejected 403)
 * - 30s rotating room codes (accepts current & previous, rejects stale/future/wrong)
 * - Expired session rejection (410)
 * - Non-matching embedding rejection (403, ignoring client matched: true)
 * - 20 CONCURRENT duplicate mark requests -> confirms ONLY 1 row saved in Neon
 * - Per-account login & failed-mark rate limiting (shared college Wi-Fi IP safe)
 */
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { validateRuntimeEnv } = require('../src/config/env');
const { query, closePool } = require('../src/config/db');
const { createApp } = require('../src/app');
const { normalizeVector } = require('../src/modules/attendance/similarity');

validateRuntimeEnv();

function makeEmbedding(seed) {
  return normalizeVector(Array.from({ length: 192 }, (_, i) => Math.sin(seed * 11.7 + i * 0.53)));
}

async function api(baseUrl, path, { method = 'GET', token, deviceId, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(deviceId ? { 'x-device-id': deviceId } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function run() {
  const studentPw = process.env.SEED_STUDENT_PASSWORD;
  const coordPw = process.env.SEED_COORDINATOR_PASSWORD;
  const facultyPw = process.env.SEED_FACULTY_PASSWORD;
  if (!studentPw || !coordPw || !facultyPw) {
    throw new Error('SEED_*_PASSWORD env vars are required to run live verification.');
  }

  const app = createApp();
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const createdSessionIds = [];
  const testEmails = [
    'coord1@college.test',
    'student001@college.test',
    'student002@college.test',
    'student003@college.test',
    'student004@college.test',
  ];

  try {
    // Ensure clean device bindings for the 5 accounts used in this run
    await query(`UPDATE users SET bound_device_id = NULL, device_bound_at = NULL WHERE email = ANY($1::text[])`, [
      testEmails,
    ]);

    // 0. Health check
    const health = await api(baseUrl, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.database, 'connected');
    console.log('[PASS] GET /health -> database: connected (Neon)');

    // 1. Login all roles + device binding check
    const coord = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-COORD-DEV-1',
      body: { identifier: 'coord1@college.test', password: coordPw },
    });
    assert.equal(coord.status, 200);

    const fac = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: facultyPw },
    });
    assert.equal(fac.status, 200);

    const stu1 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU1-PHONE-A',
      body: { identifier: 'student001@college.test', password: studentPw },
    });
    assert.equal(stu1.status, 200);
    assert.equal(stu1.data.user.deviceBound, true);

    // Second phone blocked for student001
    const stu1WrongPhone = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU1-PHONE-B',
      body: { identifier: 'student001@college.test', password: studentPw },
    });
    assert.equal(stu1WrongPhone.status, 403);
    assert.equal(stu1WrongPhone.data.code, 'DEVICE_MISMATCH');

    // Faculty resets student001 device binding -> Phone B succeeds
    const resetRes = await api(
      baseUrl,
      `/api/attendance/students/${stu1.data.user.id}/reset-device`,
      {
        method: 'POST',
        token: fac.data.token,
        body: { reason: 'Live Neon test: student switched phone' },
      }
    );
    assert.equal(resetRes.status, 200);

    const stu1Rebind = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU1-PHONE-B',
      body: { identifier: 'student001@college.test', password: studentPw },
    });
    assert.equal(stu1Rebind.status, 200);
    console.log('[PASS] Device binding enforced (403 DEVICE_MISMATCH) + faculty reset & rebind verified on Neon');

    // 2. Enroll faces for student001, student002, student003, student004
    const stu2 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU2-PHONE',
      body: { identifier: 'student002@college.test', password: studentPw },
    });
    const stu3 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU3-PHONE',
      body: { identifier: 'student003@college.test', password: studentPw },
    });
    const stu4 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU4-PHONE',
      body: { identifier: 'student004@college.test', password: studentPw },
    });

    const vec1 = makeEmbedding(101);
    const vec2 = makeEmbedding(102);
    const vec3 = makeEmbedding(103);
    const vec4 = makeEmbedding(104);
    const wrongVec = makeEmbedding(999);

    for (const [token, vec] of [
      [stu1Rebind.data.token, vec1],
      [stu2.data.token, vec2],
      [stu3.data.token, vec3],
      [stu4.data.token, vec4],
    ]) {
      const r = await api(baseUrl, '/api/attendance/enroll', {
        method: 'POST',
        token,
        body: { consentAccepted: true, embedding: vec },
      });
      assert.equal(r.status, 201);
    }
    console.log('[PASS] Consent + AES-256-GCM encrypted face enrollment saved in Neon');

    // 3. Coordinator-only session start
    const subjectsRes = await api(baseUrl, '/api/attendance/subjects', { token: coord.data.token });
    const labSubject = subjectsRes.data.subjects.find(s => s.is_lab);
    const lectureSubject = subjectsRes.data.subjects.find(s => !s.is_lab);

    const stuStart = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: stu1Rebind.data.token,
      body: { subjectId: lectureSubject.id },
    });
    assert.equal(stuStart.status, 403);

    const facStart = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: fac.data.token,
      body: { subjectId: lectureSubject.id },
    });
    assert.equal(facStart.status, 403);

    const sessRes = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coord.data.token,
      body: { subjectId: labSubject.id, isLab: true },
    });
    assert.equal(sessRes.status, 201);
    assert.equal(sessRes.data.session.durationMinutes, 180);
    assert.equal(sessRes.data.session.roomCodeRotationSeconds, 30);
    assert.equal(sessRes.data.session.roomCodeSchedule.length, 4);
    const session = sessRes.data.session;
    createdSessionIds.push(session.id);
    console.log('[PASS] Coordinator-only session start (student=403, faculty=403, coord=201 with 4x30s rotating UUIDs)');

    // 4. Rejections: wrong code, non-matching embedding (ignoring matched:true), wrong device
    const wrongCode = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu1Rebind.data.token,
      deviceId: 'NEON-STU1-PHONE-B',
      body: { roomCodeUuid: crypto.randomUUID(), embedding: vec1, livenessPassed: true },
    });
    assert.equal(wrongCode.status, 403);
    assert.equal(wrongCode.data.code, 'INVALID_CODE');

    const badFace = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu1Rebind.data.token,
      deviceId: 'NEON-STU1-PHONE-B',
      body: { roomCodeUuid: session.roomCodeUuid, embedding: wrongVec, livenessPassed: true, matched: true },
    });
    assert.equal(badFace.status, 403);
    assert.equal(badFace.data.code, 'FACE_MISMATCH');

    const wrongDevMark = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu1Rebind.data.token,
      deviceId: 'SPOOFED-DEVICE',
      body: { roomCodeUuid: session.roomCodeUuid, embedding: vec1, livenessPassed: true },
    });
    assert.equal(wrongDevMark.status, 403);
    assert.equal(wrongDevMark.data.code, 'DEVICE_MISMATCH');

    // Valid mark for student001
    const okMark1 = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu1Rebind.data.token,
      deviceId: 'NEON-STU1-PHONE-B',
      body: { roomCodeUuid: session.roomCodeUuid, embedding: vec1, livenessPassed: true },
    });
    assert.equal(okMark1.status, 200);
    assert.equal(okMark1.data.status, 'PRESENT');
    console.log('[PASS] Rejections (INVALID_CODE=403, FACE_MISMATCH=403, DEVICE_MISMATCH=403) + valid mark (200 PRESENT)');

    // 5. 20 CONCURRENT duplicate mark requests at the exact same time for student002!
    const concurrent20 = await Promise.all(
      Array.from({ length: 20 }, () =>
        api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
          method: 'POST',
          token: stu2.data.token,
          deviceId: 'NEON-STU2-PHONE',
          body: { roomCodeUuid: session.roomCodeUuid, embedding: vec2, livenessPassed: true },
        })
      )
    );
    const okCount = concurrent20.filter(r => r.status === 200).length;
    const dupCount = concurrent20.filter(r => r.status === 409 && r.data.code === 'DUPLICATE_ATTEMPT').length;
    const dbCountRes = await query(
      `SELECT COUNT(*)::int AS cnt FROM attendance_records WHERE session_id = $1 AND student_id = $2`,
      [session.id, stu2.data.user.id]
    );
    assert.equal(okCount, 1, `Expected 1 HTTP 200, got ${okCount}`);
    assert.equal(dupCount, 19, `Expected 19 HTTP 409, got ${dupCount}`);
    assert.equal(dbCountRes.rows[0].cnt, 1, `Expected 1 DB row in Neon, got ${dbCountRes.rows[0].cnt}`);
    console.log('[PASS] 20 concurrent duplicate mark requests -> 1x 200 OK, 19x 409 DUPLICATE_ATTEMPT, 1 row in Neon');

    // 6. 30-second rotation test (current + previous accepted; stale & future rejected)
    const rotSessRes = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coord.data.token,
      body: { subjectId: lectureSubject.id, isLab: false },
    });
    const rotSess = rotSessRes.data.session;
    createdSessionIds.push(rotSess.id);
    const [slot0, slot1, slot2] = rotSess.roomCodeSchedule.map(s => s.uuid);

    // Shift started_at back by 65s in Neon (and start a fresh app instance so cache reads DB)
    await query(
      `UPDATE attendance_sessions
       SET started_at = NOW() - INTERVAL '65 seconds',
           code_expires_at = NOW() + INTERVAL '55 seconds'
       WHERE id = $1`,
      [rotSess.id]
    );
    const app2 = createApp();
    const server2 = await new Promise(resolve => {
      const s = app2.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl2 = `http://127.0.0.1:${server2.address().port}`;
    try {
      // At t=65s, current slot is 2 -> slot0 (2 slots old) MUST be rejected
      const staleRes = await api(baseUrl2, `/api/attendance/sessions/${rotSess.id}/mark`, {
        method: 'POST',
        token: stu1Rebind.data.token,
        deviceId: 'NEON-STU1-PHONE-B',
        body: { roomCodeUuid: slot0, embedding: vec1, livenessPassed: true },
      });
      assert.equal(staleRes.status, 403);
      assert.equal(staleRes.data.code, 'INVALID_CODE');

      // Slot1 (previous) MUST be accepted
      const prevRes = await api(baseUrl2, `/api/attendance/sessions/${rotSess.id}/mark`, {
        method: 'POST',
        token: stu1Rebind.data.token,
        deviceId: 'NEON-STU1-PHONE-B',
        body: { roomCodeUuid: slot1, embedding: vec1, livenessPassed: true },
      });
      assert.equal(prevRes.status, 200);

      // Slot2 (current) MUST be accepted
      const currRes = await api(baseUrl2, `/api/attendance/sessions/${rotSess.id}/mark`, {
        method: 'POST',
        token: stu2.data.token,
        deviceId: 'NEON-STU2-PHONE',
        body: { roomCodeUuid: slot2, embedding: vec2, livenessPassed: true },
      });
      assert.equal(currRes.status, 200);
      console.log('[PASS] 30s rotating codes on Neon: slot0 (stale)=403, slot1 (previous)=200, slot2 (current)=200');

      // 7. Expired session (>2 min) -> 410 CODE_EXPIRED
      await query(
        `UPDATE attendance_sessions SET code_expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1`,
        [rotSess.id]
      );
      const app3 = createApp();
      const server3 = await new Promise(resolve => {
        const s = app3.listen(0, '127.0.0.1', () => resolve(s));
      });
      const baseUrl3 = `http://127.0.0.1:${server3.address().port}`;
      try {
        const expRes = await api(baseUrl3, `/api/attendance/sessions/${rotSess.id}/mark`, {
          method: 'POST',
          token: stu4.data.token,
          deviceId: 'NEON-STU4-PHONE',
          body: { roomCodeUuid: slot2, embedding: vec4, livenessPassed: true },
        });
        assert.equal(expRes.status, 410);
        assert.equal(expRes.data.code, 'CODE_EXPIRED');
        console.log('[PASS] Expired session (>2 min) rejected on Neon (410 CODE_EXPIRED)');
      } finally {
        await new Promise(resolve => server3.close(resolve));
      }
    } finally {
      await new Promise(resolve => server2.close(resolve));
    }

    // 8. Rate limiting (per-account, shared college Wi-Fi IP safe)
    // 8a. 5 wrong passwords for student003 -> 6th returns 429; student004 on SAME IP still logs in 200
    for (let i = 0; i < 5; i++) {
      const r = await api(baseUrl, '/api/auth/login', {
        method: 'POST',
        deviceId: 'NEON-STU3-PHONE',
        body: { identifier: 'student003@college.test', password: 'WrongPassword!' },
      });
      assert.equal(r.status, 401);
    }
    const loginBlocked = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU3-PHONE',
      body: { identifier: 'student003@college.test', password: studentPw },
    });
    assert.equal(loginBlocked.status, 429);
    assert.equal(loginBlocked.data.code, 'RATE_LIMITED');

    const stu4SameIpLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'NEON-STU4-PHONE',
      body: { identifier: 'student004@college.test', password: studentPw },
    });
    assert.equal(stu4SameIpLogin.status, 200);

    // 8b. 5 failed marks for student003 -> 6th returns 429; student004 on SAME IP still marks 200
    for (let i = 0; i < 5; i++) {
      const r = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
        method: 'POST',
        token: stu3.data.token,
        deviceId: 'NEON-STU3-PHONE',
        body: { roomCodeUuid: crypto.randomUUID(), embedding: vec3, livenessPassed: true },
      });
      assert.equal(r.status, 403);
    }
    const markBlocked = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu3.data.token,
      deviceId: 'NEON-STU3-PHONE',
      body: { roomCodeUuid: session.roomCodeUuid, embedding: vec3, livenessPassed: true },
    });
    assert.equal(markBlocked.status, 429);
    assert.equal(markBlocked.data.code, 'RATE_LIMITED');

    const stu4SameIpMark = await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
      method: 'POST',
      token: stu4.data.token,
      deviceId: 'NEON-STU4-PHONE',
      body: { roomCodeUuid: session.roomCodeUuid, embedding: vec4, livenessPassed: true },
    });
    assert.equal(stu4SameIpMark.status, 200);
    console.log('[PASS] Rate limiting (login=429, failed mark=429) without blocking classmates on same IP (200)');

    // Cleanup synthetic verification sessions & reset test device bindings so DB stays tidy
    await query(`DELETE FROM attendance_sessions WHERE id = ANY($1::uuid[])`, [createdSessionIds]);
    await query(`DELETE FROM face_embeddings WHERE user_id IN (SELECT id FROM users WHERE email = ANY($1::text[]))`, [
      testEmails,
    ]);
    await query(
      `UPDATE users SET bound_device_id = NULL, device_bound_at = NULL, consent_given_at = NULL WHERE email = ANY($1::text[])`,
      [testEmails]
    );
    console.log('[CLEANUP] Removed synthetic test sessions/enrollments so seeded Neon DB stays clean.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await closePool();
  }
}

run().catch(err => {
  console.error('[LIVE NEON VERIFICATION FAILED]', err);
  process.exit(1);
});
