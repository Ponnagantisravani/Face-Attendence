const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-http-integration';
process.env.EMBEDDING_ENCRYPTION_KEY =
  process.env.EMBEDDING_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

const { createApp } = require('../src/app');
const { AttendanceService } = require('../src/modules/attendance/attendanceService');
const { normalizeVector } = require('../src/modules/attendance/similarity');

function makeEmbedding(seed) {
  return normalizeVector(Array.from({ length: 192 }, (_, i) => Math.sin(seed * 9.1 + i * 0.37)));
}

async function createHttpTestServer({ nodeEnv = 'development' } = {}) {
  const pwHash = await bcrypt.hash('TestPass123!', 4);
  const subjects = [
    { id: '11111111-1111-1111-1111-111111111111', code: 'CS301', name: 'Algorithms', is_lab: false },
    { id: '22222222-2222-2222-2222-222222222222', code: 'CS305L', name: 'Networks Lab', is_lab: true },
  ];

  const users = new Map([
    [
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      {
        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        roll_number: 'COORD001',
        email: 'coord1@college.test',
        full_name: 'Student Coordinator 1',
        section: '3',
        password_hash: pwHash,
        role: 'coordinator',
        consent_given_at: null,
        bound_device_id: null,
      },
    ],
    [
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      {
        id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        roll_number: 'STU001',
        email: 'student001@college.test',
        full_name: 'Test Student 001',
        section: '1',
        password_hash: pwHash,
        role: 'student',
        consent_given_at: null,
        bound_device_id: null,
      },
    ],
    [
      'cccccccc-cccc-cccc-cccc-cccccccccccc',
      {
        id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        roll_number: 'FAC001',
        email: 'faculty1@college.test',
        full_name: 'Prof. Faculty 1',
        password_hash: pwHash,
        role: 'faculty',
        consent_given_at: null,
        bound_device_id: null,
      },
    ],
  ]);

  const embeddings = new Map();
  const demoEmbeddings = new Map();
  const sessions = new Map();
  const records = new Map();
  const attempts = [];
  const auditLogs = [];
  const faceResetAuditLogs = [];
  const passwordResetAuditLogs = [];
  const enrollmentWindows = [];

  const userProvider = {
    async findByIdentifier(id) {
      const q = String(id).toLowerCase();
      for (const u of users.values()) {
        if (u.email.toLowerCase() === q || u.roll_number.toLowerCase() === q) return u;
      }
      return null;
    },
    async findById(id) { return users.get(id) || null; },
    async findManyByIds(ids) { return ids.map(i => users.get(i)).filter(Boolean); },
    async recordConsent(id) {
      const u = users.get(id);
      u.consent_given_at = new Date();
      return { id, consent_given_at: u.consent_given_at };
    },
    async bindDeviceIfUnbound(id, deviceId) {
      const u = users.get(id);
      if (!u.bound_device_id) {
        u.bound_device_id = deviceId;
        u.device_bound_at = new Date();
      }
      return { boundDeviceId: u.bound_device_id, deviceBoundAt: u.device_bound_at };
    },
    async consumeOneTimePinAndBindDevice(id, deviceId) {
      const u = users.get(id);
      u.pin_hash = null;
      u.pin_used_at = new Date();
      if (!u.bound_device_id) {
        u.bound_device_id = deviceId;
        u.device_bound_at = new Date();
      }
      return { boundDeviceId: u.bound_device_id, deviceBoundAt: u.device_bound_at, pinUsedAt: u.pin_used_at };
    },
    async resetDeviceBinding({ studentId, facultyId, reason }) {
      const u = users.get(studentId);
      if (!u) return null;
      const prev = u.bound_device_id;
      u.bound_device_id = null;
      return { studentId, previousDeviceId: prev, facultyId, reason };
    },
    async updateFcmToken(id, token) { users.get(id).fcm_token = token; },
    async updateUserPassword(id, passwordHash) {
      const u = users.get(id);
      u.password_hash = passwordHash;
      u.must_change_password = false;
      u.password_changed_at = new Date();
      return { id, must_change_password: false, password_changed_at: u.password_changed_at };
    },
    async resetUserPasswordWithAudit({ studentId, facultyId, reason, commonPasswordHash }) {
      const u = users.get(studentId);
      if (!u) return null;
      u.password_hash = commonPasswordHash;
      u.must_change_password = false;
      u.password_changed_at = null;
      const auditLog = {
        id: crypto.randomUUID(),
        student_id: studentId,
        faculty_id: facultyId,
        reason,
        reset_at: new Date(),
      };
      passwordResetAuditLogs.push(auditLog);
      return {
        studentId,
        rollNumber: u.roll_number,
        passwordReset: true,
        mustChangePassword: false,
        auditLog,
      };
    },
    async listStudentsForFaculty({ section, search, includeDemo = false } = {}) {
      return [...users.values()]
        .filter(u => {
          const roles = u.roles || [u.role];
          const isStuOrCoord = roles.includes('student') || roles.includes('coordinator');
          if (!isStuOrCoord) return false;
          if (!includeDemo && u.section === 'DEMO') return false;
          if (section && String(u.section) !== String(section)) return false;
          if (search) {
            const q = String(search).toLowerCase();
            if (!u.full_name.toLowerCase().includes(q) && !u.roll_number.toLowerCase().includes(q)) return false;
          }
          return true;
        })
        .map(u => ({
          id: u.id,
          rollNumber: u.roll_number,
          fullName: u.full_name,
          section: u.section || null,
          role: u.role,
          roles: u.roles || [u.role],
          deviceBound: Boolean(u.bound_device_id),
          faceEnrolled: embeddings.has(u.id) || demoEmbeddings.has(u.id),
          mustChangePassword: Boolean(u.must_change_password),
        }));
    },
    async listSubjects() { return subjects; },
    async findSubjectById(id) { return subjects.find(s => s.id === id) || null; },
    async isStudentEnrolled(subjectId, studentId) { return users.has(studentId); },
    async listEnrolledStudents(subjectId, section = null) {
      return [...users.values()].filter(
        u =>
          (u.role === 'student' || u.role === 'coordinator') &&
          (!section || String(u.section) === String(section))
      );
    },
    async getFcmTokensForSubject() { return []; },
  };

  const repository = {
    async hasFaceEmbedding(userId) { return embeddings.has(userId); },
    async getFaceEmbedding(userId) { return embeddings.get(userId) || null; },
    async hasDemoFaceEmbedding(userId) { return demoEmbeddings.has(userId); },
    async getDemoFaceEmbedding(userId) { return demoEmbeddings.get(userId) || null; },
    async upsertDemoFaceEmbedding({ userId, ciphertext, iv, authTag, embeddingDim, keyVersion, modelVersion }) {
      const row = {
        user_id: userId,
        embedding_ciphertext: ciphertext,
        iv,
        auth_tag: authTag,
        embedding_dim: embeddingDim,
        key_version: keyVersion,
        model_version: modelVersion,
        enrolled_at: new Date(),
      };
      demoEmbeddings.set(userId, row);
      return row;
    },
    async getActiveSessionForSection(section) {
      await this.closeExpiredSessions();
      for (const s of sessions.values()) {
        if (s.section === String(section) && s.status === 'ACTIVE' && new Date(s.code_expires_at) > new Date()) {
          return s;
        }
      }
      return null;
    },
    async upsertFaceEmbedding({ userId, ciphertext, iv, authTag, keyVersion, modelVersion }) {
      const row = {
        user_id: userId,
        embedding_ciphertext: ciphertext,
        iv,
        auth_tag: authTag,
        key_version: keyVersion,
        model_version: modelVersion,
        enrolled_at: new Date(),
      };
      embeddings.set(userId, row);
      return row;
    },
    async closeExpiredSessions() {
      const now = new Date();
      for (const s of sessions.values()) {
        if (s.status === 'ACTIVE' && new Date(s.code_expires_at) <= now) {
          s.status = 'CLOSED';
        }
      }
    },
    async closeSessionById(id) {
      const s = sessions.get(id);
      if (!s) return null;
      s.status = 'CLOSED';
      return s;
    },
    async createSession(data) {
      await this.closeExpiredSessions();
      for (const existing of sessions.values()) {
        if (existing.section === String(data.section) && existing.status === 'ACTIVE') {
          const err = new Error(`An active attendance session is already running for Section ${data.section}.`);
          err.status = 409;
          err.code = 'SECTION_SESSION_ACTIVE';
          throw err;
        }
      }
      const row = {
        id: crypto.randomUUID(),
        subject_id: data.subjectId,
        section: String(data.section),
        coordinator_id: data.coordinatorId,
        session_type: data.sessionType,
        duration_minutes: data.durationMinutes,
        room_code_uuid: data.roomCodeUuid,
        room_code_uuids: data.roomCodeUuids,
        room_code_rotation_seconds: data.roomCodeRotationSeconds,
        started_at: data.startedAt,
        code_expires_at: data.codeExpiresAt,
        ends_at: data.endsAt,
        status: 'ACTIVE',
      };
      sessions.set(row.id, row);
      return row;
    },
    async getSessionById(id) {
      await this.closeExpiredSessions();
      return sessions.get(id) || null;
    },
    async listSessions({ subjectId, section } = {}) {
      await this.closeExpiredSessions();
      return [...sessions.values()].filter(
        s => (!subjectId || s.subject_id === subjectId) && (!section || s.section === String(section))
      );
    },
    async insertAttendanceMarkOnce({ sessionId, studentId, status, similarityScore, markedBy }) {
      const key = `${sessionId}:${studentId}`;
      if (records.has(key)) return { inserted: false, record: null };
      const record = {
        id: crypto.randomUUID(),
        session_id: sessionId,
        student_id: studentId,
        status,
        similarity_score: similarityScore,
        marked_by: markedBy,
        marked_at: new Date(),
      };
      records.set(key, record);
      return { inserted: true, record };
    },
    async logAttempt(data) {
      const row = {
        id: crypto.randomUUID(),
        session_id: data.sessionId,
        student_id: data.studentId,
        outcome: data.outcome,
        failure_reason: data.failureReason || null,
        similarity_score: data.similarityScore ?? null,
        ...data,
        attempted_at: new Date(),
      };
      attempts.push(row);
      return row;
    },
    async getAttemptsForSession(sessionId) {
      return attempts
        .filter(a => a.sessionId === sessionId)
        .sort((a, b) => new Date(b.attempted_at) - new Date(a.attempted_at));
    },
    async getStudentAttendanceStats(studentId, section) {
      const sectionSessions = [...sessions.values()].filter(s => s.section === String(section));
      const bySubject = new Map();
      for (const s of sectionSessions) {
        const subj = subjects.find(x => x.id === s.subject_id);
        if (!subj) continue;
        if (!bySubject.has(subj.id)) {
          bySubject.set(subj.id, {
            subject_id: subj.id,
            subject_code: subj.code,
            subject_name: subj.name,
            is_lab: subj.is_lab,
            total_sessions: 0,
            attended_sessions: 0,
          });
        }
        const entry = bySubject.get(subj.id);
        entry.total_sessions++;
        const rec = records.get(`${s.id}:${studentId}`);
        if (rec && rec.status === 'PRESENT') {
          entry.attended_sessions++;
        }
      }
      return [...bySubject.values()];
    },
    async getRecordsForSession(sessionId) {
      return [...records.values()].filter(r => r.session_id === sessionId);
    },
    async getFailedAttemptsForSession(sessionId) {
      return attempts.filter(a => a.sessionId === sessionId && a.outcome === 'FAILED');
    },
    async getAuditLogsForSession(sessionId) {
      return auditLogs.filter(a => a.session_id === sessionId);
    },
    async overrideAttendanceWithAudit({ sessionId, studentId, facultyId, newStatus, reason }) {
      const key = `${sessionId}:${studentId}`;
      const previousStatus = records.get(key)?.status || 'ABSENT';
      const record = {
        id: crypto.randomUUID(),
        session_id: sessionId,
        student_id: studentId,
        status: newStatus,
        similarity_score: null,
        marked_by: 'FACULTY',
        marked_at: new Date(),
      };
      records.set(key, record);
      const auditLog = {
        id: crypto.randomUUID(),
        session_id: sessionId,
        student_id: studentId,
        faculty_id: facultyId,
        previous_status: previousStatus,
        new_status: newStatus,
        reason,
        changed_at: new Date(),
      };
      auditLogs.push(auditLog);
      return { record, auditLog };
    },
    async resetFaceEnrollmentWithAudit({ studentId, facultyId, reason, isDemo = false }) {
      const hadEmbedding = isDemo ? demoEmbeddings.delete(studentId) : embeddings.delete(studentId);
      const auditLog = {
        id: crypto.randomUUID(),
        student_id: studentId,
        faculty_id: facultyId,
        action: 'RESET',
        had_embedding: hadEmbedding,
        reason,
        reset_at: new Date(),
      };
      faceResetAuditLogs.push(auditLog);
      return { studentId, faceReset: true, hadEmbedding, auditLog };
    },
    async closeExpiredEnrollmentWindows() {
      const now = Date.now();
      for (const w of enrollmentWindows) {
        if (w.status === 'OPEN' && new Date(w.expires_at).getTime() <= now) {
          w.status = 'CLOSED';
          w.closed_at = w.closed_at || new Date(w.expires_at);
        }
      }
    },
    async getOpenEnrollmentWindow() {
      await this.closeExpiredEnrollmentWindows();
      return enrollmentWindows.find(w => w.status === 'OPEN') || null;
    },
    async getOpenEnrollmentWindowForSection(section) {
      await this.closeExpiredEnrollmentWindows();
      return enrollmentWindows.find(w => w.status === 'OPEN' && w.section === String(section)) || null;
    },
    async openEnrollmentWindow({ section, facultyId, durationMinutes = 15 }) {
      await this.closeExpiredEnrollmentWindows();
      if (enrollmentWindows.some(w => w.status === 'OPEN')) {
        const err = new Error('Another enrollment window is currently open. Close it before opening a new section.');
        err.status = 409;
        err.code = 'ENROLLMENT_WINDOW_ACTIVE';
        throw err;
      }
      const now = new Date();
      const row = {
        id: crypto.randomUUID(),
        section: String(section),
        opened_by: facultyId,
        closed_by: null,
        duration_minutes: durationMinutes,
        status: 'OPEN',
        opened_at: now,
        expires_at: new Date(now.getTime() + durationMinutes * 60 * 1000),
        closed_at: null,
      };
      enrollmentWindows.push(row);
      return row;
    },
    async closeEnrollmentWindowById(windowId, facultyId) {
      const w = enrollmentWindows.find(x => x.id === windowId);
      if (!w) return null;
      w.status = 'CLOSED';
      w.closed_by = facultyId;
      w.closed_at = new Date();
      return w;
    },
    async listRecentEnrollmentWindows(limit = 15) {
      await this.closeExpiredEnrollmentWindows();
      return [...enrollmentWindows].reverse().slice(0, limit);
    },
  };

  const testConfig = {
    nodeEnv,
    corsOrigins: ['http://localhost:5173', 'https://face-attendence-a1y2.onrender.com'],
    commonFirstLoginPassword: '123456',
    enrollmentWindowMinutes: 15,
    loginMaxFailedAttempts: 5,
    loginRateWindowMs: 900_000,
    embeddingEncryptionKey: process.env.EMBEDDING_ENCRYPTION_KEY,
    embeddingDim: 192,
    faceSimilarityThreshold: 0.72,
    demoEmbeddingDim: 128,
    demoFaceSimilarityThreshold: 0.8,
    roomCodeTtlSeconds: 120,
    roomCodeRotationSeconds: 30,
    markMaxFailedAttempts: 5,
    markRateWindowMs: 120_000,
  };

  const attendanceService = new AttendanceService({
    userProvider,
    repository,
    config: testConfig,
    notifier: async () => ({ sent: 0, mode: 'test' }),
  });

  const app = createApp({
    userProvider,
    attendanceRepository: repository,
    attendanceService,
    config: testConfig,
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    baseUrl,
    sessions,
    attendanceService,
    users,
    faceResetAuditLogs,
    passwordResetAuditLogs,
    enrollmentWindows,
    embeddings,
    demoEmbeddings,
  };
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

test('HTTP end-to-end: login, device binding + faculty reset, coordinator-only start, rejections', async () => {
  const { server, baseUrl, sessions, attendanceService } = await createHttpTestServer();
  try {
    const facLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: 'TestPass123!' },
    });
    assert.equal(facLogin.status, 200);
    const facToken = facLogin.data.token;

    // Open Section 3 window for coordinator first login
    const openWin3 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '3' },
    });
    assert.equal(openWin3.status, 201);

    const coordLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'COORD-PHONE-1',
      body: { identifier: 'coord1@college.test', password: 'TestPass123!' },
    });
    assert.equal(coordLogin.status, 200);

    await api(baseUrl, `/api/attendance/enrollment-windows/${openWin3.data.window.id}/close`, {
      method: 'POST',
      token: facToken,
    });

    // Open Section 1 window for student first login, rebind after reset, and enrollment
    const openWin1 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '1' },
    });
    assert.equal(openWin1.status, 201);

    const stuLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'STU-PHONE-A',
      body: { identifier: 'student001@college.test', password: 'TestPass123!' },
    });
    assert.equal(stuLogin.status, 200);

    // Different device rejected on login
    const stuOtherPhone = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'STU-PHONE-B',
      body: { identifier: 'student001@college.test', password: 'TestPass123!' },
    });
    assert.equal(stuOtherPhone.status, 403);
    assert.equal(stuOtherPhone.data.code, 'DEVICE_MISMATCH');

    // Faculty resets student001 device binding -> new phone allowed (window is open)
    const resetRes = await api(
      baseUrl,
      `/api/attendance/students/${stuLogin.data.user.id}/reset-device`,
      {
        method: 'POST',
        token: facToken,
        body: { reason: 'Student replaced phone' },
      }
    );
    assert.equal(resetRes.status, 200);

    const stuRebind = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'STU-PHONE-B',
      body: { identifier: 'student001@college.test', password: 'TestPass123!' },
    });
    assert.equal(stuRebind.status, 200);

    const stuToken = stuRebind.data.token;
    const coordToken = coordLogin.data.token;

    // Enroll face
    const stuEmbedding = makeEmbedding(1);
    const wrongEmbedding = makeEmbedding(42);
    const enrollRes = await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: stuToken,
      body: { consentAccepted: true, embedding: stuEmbedding },
    });
    assert.equal(enrollRes.status, 201);

    // Only coordinator can start session
    assert.equal(
      (await api(baseUrl, '/api/attendance/sessions', {
        method: 'POST',
        token: stuToken,
        body: { subjectId: '11111111-1111-1111-1111-111111111111' },
      })).status,
      403
    );
    assert.equal(
      (await api(baseUrl, '/api/attendance/sessions', {
        method: 'POST',
        token: facToken,
        body: { subjectId: '11111111-1111-1111-1111-111111111111' },
      })).status,
      403
    );

    const coordStart = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '22222222-2222-2222-2222-222222222222', section: '1', isLab: true },
    });
    assert.equal(coordStart.status, 201);
    const session = coordStart.data.session;

    // Second active session for the SAME section (1) is blocked (409 SECTION_SESSION_ACTIVE)
    const dupSectionStart = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1', isLab: false },
    });
    assert.equal(dupSectionStart.status, 409);
    assert.equal(dupSectionStart.data.code, 'SECTION_SESSION_ACTIVE');

    // Wrong code -> 403
    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
        method: 'POST',
        token: stuToken,
        deviceId: 'STU-PHONE-B',
        body: { roomCodeUuid: crypto.randomUUID(), embedding: stuEmbedding, livenessPassed: true },
      })).data.code,
      'INVALID_CODE'
    );

    // Wrong embedding -> 403
    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
        method: 'POST',
        token: stuToken,
        deviceId: 'STU-PHONE-B',
        body: { roomCodeUuid: session.roomCodeUuid, embedding: wrongEmbedding, livenessPassed: true, matched: true },
      })).data.code,
      'FACE_MISMATCH'
    );

    // Valid mark -> 200
    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
        method: 'POST',
        token: stuToken,
        deviceId: 'STU-PHONE-B',
        body: { roomCodeUuid: session.roomCodeUuid, embedding: stuEmbedding, livenessPassed: true },
      })).status,
      200
    );

    // Duplicate -> 409
    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${session.id}/mark`, {
        method: 'POST',
        token: stuToken,
        deviceId: 'STU-PHONE-B',
        body: { roomCodeUuid: session.roomCodeUuid, embedding: stuEmbedding, livenessPassed: true },
      })).status,
      409
    );

    // Expired session -> 410 (start on section 2 so it doesn't collide with active section 1 session)
    const expStart = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '2' },
    });
    const expId = expStart.data.session.id;
    const stored = sessions.get(expId);
    stored.section = '1'; // match student001's section so expiry check is reached
    stored.code_expires_at = new Date(Date.now() - 5_000);
    attendanceService.sessionCache.set(expId, stored);

    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${expId}/mark`, {
        method: 'POST',
        token: stuToken,
        deviceId: 'STU-PHONE-B',
        body: { roomCodeUuid: expStart.data.session.roomCodeUuid, embedding: stuEmbedding, livenessPassed: true },
      })).status,
      410
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Roll number + one-time PIN login: required first time, consumed, subsequent login needs only bound device', async () => {
  const { server, baseUrl, users } = await createHttpTestServer();
  try {
    const pinHash = await bcrypt.hash('654321', 4);
    users.set('dddddddd-dddd-dddd-dddd-dddddddddddd', {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      roll_number: '324103210001',
      email: '324103210001@student.college.local',
      full_name: 'Adireddi Sashikala',
      section: '1',
      password_hash: null,
      pin_hash: pinHash,
      pin_used_at: null,
      role: 'student',
      consent_given_at: null,
      bound_device_id: null,
    });

    // Missing PIN on first login -> 400 PIN_REQUIRED
    const noPin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'REAL-STU-PHONE-1',
      body: { rollNumber: '324103210001' },
    });
    assert.equal(noPin.status, 400);
    assert.equal(noPin.data.code, 'PIN_REQUIRED');

    // Wrong PIN -> 401 INVALID_PIN
    const badPin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'REAL-STU-PHONE-1',
      body: { rollNumber: '324103210001', pin: '000000' },
    });
    assert.equal(badPin.status, 401);
    assert.equal(badPin.data.code, 'INVALID_PIN');

    // Correct one-time PIN -> 200 OK, binds device, consumes PIN
    const firstOk = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'REAL-STU-PHONE-1',
      body: { rollNumber: '324103210001', pin: '654321' },
    });
    assert.equal(firstOk.status, 200);
    assert.equal(firstOk.data.user.section, '1');
    assert.equal(firstOk.data.user.deviceBound, true);

    // Second login on same bound phone -> works WITHOUT PIN!
    const secondOk = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'REAL-STU-PHONE-1',
      body: { rollNumber: '324103210001' },
    });
    assert.equal(secondOk.status, 200);

    // Reusing old PIN on a different phone -> 403 DEVICE_MISMATCH
    const otherPhone = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'OTHER-PHONE-2',
      body: { rollNumber: '324103210001', pin: '654321' },
    });
    assert.equal(otherPhone.status, 403);
    assert.equal(otherPhone.data.code, 'DEVICE_MISMATCH');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Faculty can reset student face enrollment with reason + audit log, and coordinator can enroll & mark own attendance', async () => {
  const { server, baseUrl, users, faceResetAuditLogs } = await createHttpTestServer();
  try {
    // Login faculty
    const facLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: 'TestPass123!' },
    });
    const facToken = facLogin.data.token;

    // Roster student promoted to coordinator (section 3, common coordinator for all 4 sections)
    const coordPinHash = await bcrypt.hash('246810', 4);
    const rosterCoordId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    users.set(rosterCoordId, {
      id: rosterCoordId,
      roll_number: '324103210147',
      email: '324103210147@student.college.local',
      full_name: 'Neelam Mali',
      section: '3',
      password_hash: null,
      pin_hash: coordPinHash,
      pin_used_at: null,
      role: 'coordinator',
      consent_given_at: null,
      bound_device_id: null,
    });

    // Confirm only 1 account exists for roll number 324103210147
    const matchingAccounts = [...users.values()].filter(u => u.roll_number === '324103210147');
    assert.equal(matchingAccounts.length, 1);

    const coordLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'COORD-ROSTER-PHONE',
      body: { rollNumber: '324103210147', pin: '246810' },
    });
    assert.equal(coordLogin.status, 200);
    assert.equal(coordLogin.data.user.role, 'coordinator');
    assert.equal(coordLogin.data.user.section, '3');
    const coordToken = coordLogin.data.token;

    // Open Section 3 enrollment window so roster coordinator can enroll face
    const openWin3 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '3' },
    });
    assert.equal(openWin3.status, 201);

    // 1. Coordinator enrolls their own face (no faculty approval needed)
    const coordVec = makeEmbedding(77);
    const enrollRes = await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: coordToken,
      body: { consentAccepted: true, embedding: coordVec },
    });
    assert.equal(enrollRes.status, 201);

    // 2a. Coordinator (section 3) starts a session for Section 1 -> CANNOT mark their own attendance (403 WRONG_SECTION)
    const sec1Sess = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1', isLab: false },
    });
    assert.equal(sec1Sess.status, 201);

    const wrongSecMark = await api(baseUrl, `/api/attendance/sessions/${sec1Sess.data.session.id}/mark`, {
      method: 'POST',
      token: coordToken,
      deviceId: 'COORD-ROSTER-PHONE',
      body: { roomCodeUuid: sec1Sess.data.session.roomCodeUuid, embedding: coordVec, livenessPassed: true },
    });
    assert.equal(wrongSecMark.status, 403);
    assert.equal(wrongSecMark.data.code, 'WRONG_SECTION');

    // Dashboard for Section 1 ONLY includes Section 1 students (excludes Section 3 coordinator)
    const sec1Dash = await api(baseUrl, `/api/attendance/sessions/${sec1Sess.data.session.id}/dashboard`, {
      token: facToken,
    });
    assert.equal(sec1Dash.status, 200);
    const allListedIds = [...sec1Dash.data.present, ...sec1Dash.data.absent].map(s => s.studentId);
    assert.ok(!allListedIds.includes(rosterCoordId));

    // 2b. Coordinator starts a session for Section 3 -> CAN mark their own attendance (200 PRESENT)
    const sessRes = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '3', isLab: false },
    });
    assert.equal(sessRes.status, 201);

    const selfMark = await api(baseUrl, `/api/attendance/sessions/${sessRes.data.session.id}/mark`, {
      method: 'POST',
      token: coordToken,
      deviceId: 'COORD-ROSTER-PHONE',
      body: { roomCodeUuid: sessRes.data.session.roomCodeUuid, embedding: coordVec, livenessPassed: true },
    });
    assert.equal(selfMark.status, 200);
    assert.equal(selfMark.data.status, 'PRESENT');

    // 3. Non-faculty cannot reset face enrollment (403)
    const nonFacReset = await api(baseUrl, `/api/attendance/students/${rosterCoordId}/reset-face`, {
      method: 'POST',
      token: coordToken,
      body: { reason: 'Self reset attempt' },
    });
    assert.equal(nonFacReset.status, 403);

    // 4. Faculty reset requires reason (400 REASON_REQUIRED)
    const noReasonReset = await api(baseUrl, `/api/attendance/students/${rosterCoordId}/reset-face`, {
      method: 'POST',
      token: facToken,
      body: { reason: '' },
    });
    assert.equal(noReasonReset.status, 400);
    assert.equal(noReasonReset.data.code, 'REASON_REQUIRED');

    // 5. Faculty resets face enrollment with reason -> clears embedding + creates audit log
    const facReset = await api(baseUrl, `/api/attendance/students/${rosterCoordId}/reset-face`, {
      method: 'POST',
      token: facToken,
      body: { reason: 'Initial enrollment was captured in dim lighting' },
    });
    assert.equal(facReset.status, 200);
    assert.equal(facReset.data.faceReset, true);
    assert.equal(facReset.data.hadEmbedding, true);
    assert.equal(faceResetAuditLogs.length, 1);
    assert.equal(faceResetAuditLogs[0].reason, 'Initial enrollment was captured in dim lighting');

    // Confirm /api/auth/me now shows faceEnrolled: false
    const meAfter = await api(baseUrl, '/api/auth/me', { token: coordToken });
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.data.user.faceEnrolled, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Session auto-closes after 2-min expiry and coordinator can end early; new session for same section works after both', async () => {
  const { server, baseUrl, sessions, attendanceService } = await createHttpTestServer();
  try {
    const facLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: 'TestPass123!' },
    });
    const facToken = facLogin.data.token;

    const w3 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '3' },
    });
    const coordLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'COORD-CLOSE-TEST',
      body: { identifier: 'coord1@college.test', password: 'TestPass123!' },
    });
    await api(baseUrl, `/api/attendance/enrollment-windows/${w3.data.window.id}/close`, {
      method: 'POST',
      token: facToken,
    });

    await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '1' },
    });
    const stuLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'STU-CLOSE-TEST',
      body: { identifier: 'student001@college.test', password: 'TestPass123!' },
    });

    const coordToken = coordLogin.data.token;
    const stuToken = stuLogin.data.token;
    const stuVec = makeEmbedding(5);

    await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: stuToken,
      body: { consentAccepted: true, embedding: stuVec },
    });

    // --- Part A: Coordinator ends session early ---
    const s1 = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1' },
    });
    assert.equal(s1.status, 201);

    // Concurrent session for section 1 blocked while active
    const blocked1 = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1' },
    });
    assert.equal(blocked1.status, 409);
    assert.equal(blocked1.data.code, 'SECTION_SESSION_ACTIVE');

    // Non-coordinator (student) cannot close session
    const stuClose = await api(baseUrl, `/api/attendance/sessions/${s1.data.session.id}/close`, {
      method: 'POST',
      token: stuToken,
    });
    assert.equal(stuClose.status, 403);

    // Coordinator ends session early -> 200 CLOSED
    const closed1 = await api(baseUrl, `/api/attendance/sessions/${s1.data.session.id}/close`, {
      method: 'POST',
      token: coordToken,
    });
    assert.equal(closed1.status, 200);
    assert.equal(closed1.data.session.status, 'CLOSED');

    // Marking on closed session rejected with 410
    const markClosed = await api(baseUrl, `/api/attendance/sessions/${s1.data.session.id}/mark`, {
      method: 'POST',
      token: stuToken,
      deviceId: 'STU-CLOSE-TEST',
      body: { roomCodeUuid: s1.data.session.roomCodeUuid, embedding: stuVec, livenessPassed: true },
    });
    assert.equal(markClosed.status, 410);
    assert.equal(markClosed.data.code, 'CODE_EXPIRED');

    // New session for the SAME section (1) now succeeds!
    const s2 = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1' },
    });
    assert.equal(s2.status, 201);
    assert.equal(s2.data.session.status, 'ACTIVE');

    // --- Part B: Session auto-closes after 2-min code expires ---
    const storedS2 = sessions.get(s2.data.session.id);
    storedS2.code_expires_at = new Date(Date.now() - 1_000);
    attendanceService.sessionCache.delete(s2.data.session.id);

    // Dashboard auto-closes expired session to status='CLOSED'
    const dashAfterExpiry = await api(baseUrl, `/api/attendance/sessions/${s2.data.session.id}/dashboard`, {
      token: facToken,
    });
    assert.equal(dashAfterExpiry.status, 200);
    assert.equal(dashAfterExpiry.data.session.status, 'CLOSED');
    assert.equal(dashAfterExpiry.data.session.codeActive, false);

    // New session for the SAME section (1) succeeds after expiry!
    const s3 = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '22222222-2222-2222-2222-222222222222', section: '1', isLab: true },
    });
    assert.equal(s3.status, 201);
    assert.equal(s3.data.session.status, 'ACTIVE');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Live session statuses (Present, Camera not opened, Face mismatch, Not connected), Absent on close, and real student stats', async () => {
  const { server, baseUrl, users } = await createHttpTestServer();
  try {
    // Seed 3 more section-1 students (total 4 in section 1)
    const pwHash = await bcrypt.hash('TestPass123!', 4);
    for (const [id, roll, name] of [
      ['10000000-0000-0000-0000-000000000002', 'STU002', 'Student Two'],
      ['10000000-0000-0000-0000-000000000003', 'STU003', 'Student Three'],
      ['10000000-0000-0000-0000-000000000004', 'STU004', 'Student Four'],
    ]) {
      users.set(id, {
        id,
        roll_number: roll,
        email: `${roll.toLowerCase()}@college.test`,
        full_name: name,
        section: '1',
        password_hash: pwHash,
        role: 'student',
        consent_given_at: null,
        bound_device_id: null,
      });
    }

    const fac = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: 'TestPass123!' },
    });

    const w3 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: fac.data.token,
      body: { section: '3' },
    });
    const coord = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'COORD-DEV',
      body: { identifier: 'coord1@college.test', password: 'TestPass123!' },
    });
    await api(baseUrl, `/api/attendance/enrollment-windows/${w3.data.window.id}/close`, {
      method: 'POST',
      token: fac.data.token,
    });

    const openWin1 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: fac.data.token,
      body: { section: '1' },
    });
    assert.equal(openWin1.status, 201);

    const stu1 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEV-1',
      body: { identifier: 'student001@college.test', password: 'TestPass123!' },
    });
    const stu2 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEV-2',
      body: { identifier: 'stu002@college.test', password: 'TestPass123!' },
    });
    const stu3 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEV-3',
      body: { identifier: 'stu003@college.test', password: 'TestPass123!' },
    });

    // Empty state before any sessions exist
    const emptyStats = await api(baseUrl, '/api/attendance/me/stats', { token: stu1.data.token });
    assert.equal(emptyStats.status, 200);
    assert.equal(emptyStats.data.totalSessions, 0);
    assert.equal(emptyStats.data.overallPercentage, null);
    assert.equal(emptyStats.data.subjects.length, 0);

    // Enroll stu1 and stu2
    const vec1 = makeEmbedding(11);
    const vec2 = makeEmbedding(22);
    const wrongVec = makeEmbedding(99);
    await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: stu1.data.token,
      body: { consentAccepted: true, embedding: vec1 },
    });
    await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: stu2.data.token,
      body: { consentAccepted: true, embedding: vec2 },
    });

    // Start Theory session for Section 1
    const sess = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coord.data.token,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1', sessionType: 'THEORY' },
    });
    assert.equal(sess.status, 201);
    assert.equal(sess.data.session.sessionLabel, 'Theory');
    const sessionId = sess.data.session.id;
    const roomCodeUuid = sess.data.session.roomCodeUuid;

    // stu1 -> Present
    const m1 = await api(baseUrl, `/api/attendance/sessions/${sessionId}/mark`, {
      method: 'POST',
      token: stu1.data.token,
      deviceId: 'DEV-1',
      body: { roomCodeUuid, embedding: vec1, livenessPassed: true },
    });
    assert.equal(m1.status, 200);

    // stu2 -> Face mismatch
    const m2 = await api(baseUrl, `/api/attendance/sessions/${sessionId}/mark`, {
      method: 'POST',
      token: stu2.data.token,
      deviceId: 'DEV-2',
      body: { roomCodeUuid, embedding: wrongVec, livenessPassed: true },
    });
    assert.equal(m2.status, 403);

    // stu3 -> Camera not opened
    const st3 = await api(baseUrl, `/api/attendance/sessions/${sessionId}/status`, {
      method: 'POST',
      token: stu3.data.token,
      body: { stage: 'CAMERA_NOT_OPENED' },
    });
    assert.equal(st3.status, 200);

    // Live dashboard statuses (stu4 never connected -> Not connected)
    const liveDash = await api(baseUrl, `/api/attendance/sessions/${sessionId}/dashboard`, {
      token: fac.data.token,
    });
    assert.equal(liveDash.status, 200);
    const byRoll = new Map(liveDash.data.roster.map(r => [r.rollNumber, r.displayStatus]));
    assert.equal(byRoll.get('STU001'), 'Present');
    assert.equal(byRoll.get('STU002'), 'Face mismatch');
    assert.equal(byRoll.get('STU003'), 'Camera not opened');
    assert.equal(byRoll.get('STU004'), 'Not connected');

    // Close session -> all non-Present become Absent
    await api(baseUrl, `/api/attendance/sessions/${sessionId}/close`, {
      method: 'POST',
      token: coord.data.token,
    });

    const closedDash = await api(baseUrl, `/api/attendance/sessions/${sessionId}/dashboard`, {
      token: fac.data.token,
    });
    const closedByRoll = new Map(closedDash.data.roster.map(r => [r.rollNumber, r.displayStatus]));
    assert.equal(closedByRoll.get('STU001'), 'Present');
    assert.equal(closedByRoll.get('STU002'), 'Absent');
    assert.equal(closedByRoll.get('STU003'), 'Absent');
    assert.equal(closedByRoll.get('STU004'), 'Absent');

    // Real stats after 1 session
    const stu1Stats = await api(baseUrl, '/api/attendance/me/stats', { token: stu1.data.token });
    assert.equal(stu1Stats.data.totalSessions, 1);
    assert.equal(stu1Stats.data.totalAttended, 1);
    assert.equal(stu1Stats.data.overallPercentage, 100);
    assert.equal(stu1Stats.data.subjectsBelow75, 0);

    const stu2Stats = await api(baseUrl, '/api/attendance/me/stats', { token: stu2.data.token });
    assert.equal(stu2Stats.data.totalSessions, 1);
    assert.equal(stu2Stats.data.totalAttended, 0);
    assert.equal(stu2Stats.data.overallPercentage, 0);
    assert.equal(stu2Stats.data.subjectsBelow75, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Dev-only DEMO workflow: separate 128-d face store + threshold, Class found real code, and impossible in production', async () => {
  const pinHash = await bcrypt.hash('123456', 4);
  const make128 = seed => normalizeVector(Array.from({ length: 128 }, (_, i) => Math.sin(seed * 5.7 + i * 0.29)));

  // Part A: Development mode works end-to-end on isolated DEMO accounts & demo_face_embeddings
  const dev = await createHttpTestServer({ nodeEnv: 'development' });
  try {
    dev.users.set('90000000-0000-0000-0000-000000000001', {
      id: '90000000-0000-0000-0000-000000000001',
      roll_number: 'DEMO-COORD',
      email: 'demo-coord@demo.local',
      full_name: 'Demo Coordinator',
      section: 'DEMO',
      password_hash: null,
      pin_hash: pinHash,
      pin_used_at: null,
      role: 'coordinator',
      consent_given_at: null,
      bound_device_id: null,
    });
    dev.users.set('90000000-0000-0000-0000-000000000002', {
      id: '90000000-0000-0000-0000-000000000002',
      roll_number: 'DEMO-STU-01',
      email: 'demo-stu-01@demo.local',
      full_name: 'Demo Student 01',
      section: 'DEMO',
      password_hash: null,
      pin_hash: pinHash,
      pin_used_at: null,
      role: 'student',
      consent_given_at: null,
      bound_device_id: null,
    });

    const dCoord = await api(dev.baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEMO-TAB-COORD',
      body: { rollNumber: 'DEMO-COORD', pin: '123456' },
    });
    const dStu = await api(dev.baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEMO-TAB-STU1',
      body: { rollNumber: 'DEMO-STU-01', pin: '123456' },
    });
    assert.equal(dCoord.status, 200);
    assert.equal(dStu.status, 200);

    // Demo coordinator CANNOT start a session for real Section 1
    const badSec = await api(dev.baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: dCoord.data.token,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '1' },
    });
    assert.equal(badSec.status, 403);

    // Enroll 128-d vector -> stored in demoEmbeddings ONLY (embeddings stays empty!)
    const stuVec128 = make128(1);
    const otherVec128 = make128(9);
    const enr = await api(dev.baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: dStu.data.token,
      body: { consentAccepted: true, embedding: stuVec128 },
    });
    assert.equal(enr.status, 201);
    assert.equal(dev.demoEmbeddings.size, 1);
    assert.equal(dev.embeddings.size, 0);

    // Start DEMO session
    const sess = await api(dev.baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: dCoord.data.token,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: 'DEMO' },
    });
    assert.equal(sess.status, 201);

    // "Class found" returns real current room code
    const found = await api(dev.baseUrl, '/api/demo/active-room-code', {
      token: dStu.data.token,
    });
    assert.equal(found.status, 200);
    assert.equal(found.data.found, true);
    assert.equal(found.data.session.currentRoomCodeUuid, sess.data.session.roomCodeUuid);

    // Wrong face rejected by demo threshold
    const badMark = await api(dev.baseUrl, `/api/attendance/sessions/${sess.data.session.id}/mark`, {
      method: 'POST',
      token: dStu.data.token,
      deviceId: 'DEMO-TAB-STU1',
      body: {
        roomCodeUuid: found.data.session.currentRoomCodeUuid,
        embedding: otherVec128,
        livenessChallenge: 'BLINK',
        livenessPassed: true,
      },
    });
    assert.equal(badMark.status, 403);
    assert.equal(badMark.data.code, 'FACE_MISMATCH');

    // Matching face succeeds -> PRESENT
    const okMark = await api(dev.baseUrl, `/api/attendance/sessions/${sess.data.session.id}/mark`, {
      method: 'POST',
      token: dStu.data.token,
      deviceId: 'DEMO-TAB-STU1',
      body: {
        roomCodeUuid: found.data.session.currentRoomCodeUuid,
        embedding: stuVec128,
        livenessChallenge: 'BLINK',
        livenessPassed: true,
      },
    });
    assert.equal(okMark.status, 200);
    assert.equal(okMark.data.status, 'PRESENT');
  } finally {
    await new Promise(resolve => dev.server.close(resolve));
  }

  // Part B: Production mode completely disables DEMO logins and /api/demo/* endpoints
  const prod = await createHttpTestServer({ nodeEnv: 'production' });
  try {
    prod.users.set('90000000-0000-0000-0000-000000000001', {
      id: '90000000-0000-0000-0000-000000000001',
      roll_number: 'DEMO-COORD',
      email: 'demo-coord@demo.local',
      full_name: 'Demo Coordinator',
      section: 'DEMO',
      password_hash: null,
      pin_hash: pinHash,
      pin_used_at: null,
      role: 'coordinator',
      consent_given_at: null,
      bound_device_id: null,
    });

    const prodDemoLogin = await api(prod.baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'DEMO-TAB-COORD',
      body: { rollNumber: 'DEMO-COORD', pin: '123456' },
    });
    assert.equal(prodDemoLogin.status, 403);
    assert.equal(prodDemoLogin.data.code, 'DEMO_DISABLED');

    const prodDemoRoute = await api(prod.baseUrl, '/api/demo/active-room-code');
    assert.equal(prodDemoRoute.status, 404);
  } finally {
    await new Promise(resolve => prod.server.close(resolve));
  }
});

test('Multi-role account (324103210170) has student, coordinator, and faculty access and CANNOT use common password', async () => {
  const { server, baseUrl, users } = await createHttpTestServer({ nodeEnv: 'development' });
  try {
    const sravaniHash = await bcrypt.hash('FacultySecret!9', 4);
    const sravaniId = '77777777-7777-7777-7777-777777777777';
    users.set(sravaniId, {
      id: sravaniId,
      roll_number: '324103210170',
      email: '324103210170@student.college.local',
      full_name: 'Ponnaganti Sravani',
      section: '3',
      password_hash: sravaniHash,
      pin_hash: null,
      pin_used_at: null,
      role: 'coordinator',
      roles: ['student', 'coordinator', 'faculty'],
      consent_given_at: null,
      bound_device_id: null,
      must_change_password: false,
    });

    // 0. Faculty account MUST NEVER accept the common first-time password
    const commonTry = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: '324103210170', password: '123456' },
    });
    assert.equal(commonTry.status, 403);
    assert.equal(commonTry.data.code, 'FACULTY_COMMON_PASSWORD_FORBIDDEN');

    // 1. Faculty Web login with personal faculty password (no deviceId required)
    const webLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: '324103210170', password: 'FacultySecret!9' },
    });
    assert.equal(webLogin.status, 200);
    assert.deepEqual(webLogin.data.user.roles, ['student', 'coordinator', 'faculty']);

    // 2. Mobile login (binds phone)
    const mobileFirst = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'SRAVANI-PHONE',
      body: { rollNumber: '324103210170', pin: 'FacultySecret!9' },
    });
    assert.equal(mobileFirst.status, 200);
    assert.equal(mobileFirst.data.user.deviceBound, true);

    // Subsequent mobile login on bound phone without PIN succeeds
    const mobileSecond = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'SRAVANI-PHONE',
      body: { rollNumber: '324103210170' },
    });
    assert.equal(mobileSecond.status, 200);

    // Different phone fails with 403 DEVICE_MISMATCH
    const otherPhone = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'OTHER-PHONE',
      body: { rollNumber: '324103210170', pin: 'FacultySecret!9' },
    });
    assert.equal(otherPhone.status, 403);
    assert.equal(otherPhone.data.code, 'DEVICE_MISMATCH');

    // 3. Enroll face (student role)
    const vec = makeEmbedding(170);
    const enrollRes = await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: mobileFirst.data.token,
      body: { consentAccepted: true, embedding: vec },
    });
    assert.equal(enrollRes.status, 201);

    // 4. Start Section 3 session (coordinator role)
    const sessRes = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: mobileFirst.data.token,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '3' },
    });
    assert.equal(sessRes.status, 201);
    const sessId = sessRes.data.session.id;

    // 5. Mark own attendance (student role)
    const markRes = await api(baseUrl, `/api/attendance/sessions/${sessId}/mark`, {
      method: 'POST',
      token: mobileFirst.data.token,
      deviceId: 'SRAVANI-PHONE',
      body: { roomCodeUuid: sessRes.data.session.roomCodeUuid, embedding: vec, livenessPassed: true },
    });
    assert.equal(markRes.status, 200);
    assert.equal(markRes.data.status, 'PRESENT');

    // 6. View Faculty Dashboard (faculty role via web token)
    const dashRes = await api(baseUrl, `/api/attendance/sessions/${sessId}/dashboard`, {
      token: webLogin.data.token,
    });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.summary.presentCount, 1);

    // 7. Faculty override works with reason and writes audit log
    const badOverride = await api(baseUrl, `/api/attendance/sessions/${sessId}/override`, {
      method: 'PATCH',
      token: webLogin.data.token,
      body: { studentId: sravaniId, newStatus: 'PRESENT', reason: '' },
    });
    assert.equal(badOverride.status, 400);
    assert.equal(badOverride.data.code, 'REASON_REQUIRED');

    const okOverride = await api(baseUrl, `/api/attendance/sessions/${sessId}/override`, {
      method: 'PATCH',
      token: webLogin.data.token,
      body: { studentId: sravaniId, newStatus: 'ABSENT', reason: 'Verified override test' },
    });
    assert.equal(okOverride.status, 200);
    assert.equal(okOverride.data.record.status, 'ABSENT');
    assert.equal(okOverride.data.auditLog.reason, 'Verified override test');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('15-min enrollment window, mandatory personal password, password reset audit, strict coordinator limits & Render CORS', async () => {
  const { server, baseUrl, users, enrollmentWindows, passwordResetAuditLogs } = await createHttpTestServer({
    nodeEnv: 'production',
  });
  try {
    const commonHash = await bcrypt.hash('123456', 4);
    const stuSec1Id = '88888888-8888-8888-8888-888888888881';
    const coordSec3Id = '88888888-8888-8888-8888-888888888883';

    users.set(stuSec1Id, {
      id: stuSec1Id,
      roll_number: '324103210010',
      email: '324103210010@student.college.local',
      full_name: 'Window Student',
      section: '1',
      password_hash: commonHash,
      role: 'student',
      roles: ['student'],
      consent_given_at: null,
      bound_device_id: null,
      must_change_password: true,
    });
    users.set(coordSec3Id, {
      id: coordSec3Id,
      roll_number: '324103210147',
      email: '324103210147@student.college.local',
      full_name: 'Pure Coordinator',
      section: '3',
      password_hash: commonHash,
      role: 'coordinator',
      roles: ['student', 'coordinator'],
      consent_given_at: null,
      bound_device_id: null,
      must_change_password: true,
    });

    // CORS check for Render faculty website origin (preflight avoids live DB call in offline test)
    const corsRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://face-attendence-a1y2.onrender.com',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(
      corsRes.headers.get('access-control-allow-origin'),
      'https://face-attendence-a1y2.onrender.com'
    );

    // Built Faculty Website is served from backend/public/ at "/"
    const webHome = await fetch(`${baseUrl}/`);
    assert.equal(webHome.status, 200);
    const webHtml = await webHome.text();
    assert.ok(webHtml.includes('Attendance — Faculty Portal'));

    const facLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'faculty1@college.test', password: 'TestPass123!' },
    });
    assert.equal(facLogin.status, 200);
    const facToken = facLogin.data.token;

    // Faculty cannot reset a faculty account to common password
    const badFacReset = await api(
      baseUrl,
      `/api/attendance/students/cccccccc-cccc-cccc-cccc-cccccccccccc/reset-password`,
      {
        method: 'POST',
        token: facToken,
        body: { reason: 'Should fail on faculty' },
      }
    );
    assert.equal(badFacReset.status, 403);
    assert.equal(badFacReset.data.code, 'CANNOT_RESET_FACULTY_TO_COMMON');

    // 1. First login blocked when enrollment window is closed
    const closedLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-PHONE-1',
      body: { rollNumber: '324103210010', pin: '123456' },
    });
    assert.equal(closedLogin.status, 403);
    assert.equal(closedLogin.data.code, 'ENROLLMENT_WINDOW_CLOSED');

    // 2. Faculty opens 15-min window for Section 1
    const win1 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '1' },
    });
    assert.equal(win1.status, 201);
    assert.equal(win1.data.window.section, '1');
    assert.equal(win1.data.window.durationMinutes, 15);

    // Second open window blocked (strictly one section at a time)
    const win2Blocked = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '3' },
    });
    assert.equal(win2Blocked.status, 409);
    assert.equal(win2Blocked.data.code, 'ENROLLMENT_WINDOW_ACTIVE');

    // Section 3 coordinator still blocked while only Section 1 is open
    const wrongSecLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-COORD-PHONE',
      body: { rollNumber: '324103210147', pin: '123456' },
    });
    assert.equal(wrongSecLogin.status, 403);
    assert.equal(wrongSecLogin.data.code, 'ENROLLMENT_WINDOW_CLOSED');

    // Section 1 student logs in with reusable default password during open window
    const stuLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-PHONE-1',
      body: { rollNumber: '324103210010', pin: '123456' },
    });
    assert.equal(stuLogin.status, 200);
    assert.equal(stuLogin.data.user.mustChangePassword, false);
    const stuToken = stuLogin.data.token;

    // Enroll face succeeds while Section 1 window is open
    const stuVec = makeEmbedding(88);
    const stuEnroll = await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: stuToken,
      body: { consentAccepted: true, embedding: stuVec },
    });
    assert.equal(stuEnroll.status, 201);

    // Auto-close simulation: expire Section 1 window -> Section 3 can now open!
    enrollmentWindows[0].expires_at = new Date(Date.now() - 1000);
    const win3 = await api(baseUrl, '/api/attendance/enrollment-windows', {
      method: 'POST',
      token: facToken,
      body: { section: '3' },
    });
    assert.equal(win3.status, 201);
    assert.equal(win3.data.window.section, '3');

    // Bound student can STILL log in repeatedly with default password even AFTER Section 1 window closed
    const stuAgain1 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-PHONE-1',
      body: { rollNumber: '324103210010', password: '123456' },
    });
    assert.equal(stuAgain1.status, 200);
    assert.equal(stuAgain1.data.user.mustChangePassword, false);

    const stuAgain2 = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-PHONE-1',
      body: { rollNumber: '324103210010', password: '123456' },
    });
    assert.equal(stuAgain2.status, 200);

    // Different unbound phone still blocked by DEVICE_MISMATCH
    const stuOther = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-PHONE-OTHER',
      body: { rollNumber: '324103210010', password: '123456' },
    });
    assert.equal(stuOther.status, 403);
    assert.equal(stuOther.data.code, 'DEVICE_MISMATCH');

    // Coordinator signs in during Section 3 window with reusable default password & enrolls face
    const coordLogin = await api(baseUrl, '/api/auth/login', {
      method: 'POST',
      deviceId: 'WIN-COORD-PHONE',
      body: { rollNumber: '324103210147', pin: '123456' },
    });
    assert.equal(coordLogin.status, 200);
    const coordToken = coordLogin.data.token;
    const coordVec = makeEmbedding(147);
    await api(baseUrl, '/api/attendance/enroll', {
      method: 'POST',
      token: coordToken,
      body: { consentAccepted: true, embedding: coordVec },
    });

    // Close window early
    assert.equal(
      (await api(baseUrl, `/api/attendance/enrollment-windows/${win3.data.window.id}/close`, {
        method: 'POST',
        token: facToken,
      })).status,
      200
    );

    // Coordinator can IMMEDIATELY start a session with the default password (no forced change)
    const coordSess = await api(baseUrl, '/api/attendance/sessions', {
      method: 'POST',
      token: coordToken,
      body: { subjectId: '11111111-1111-1111-1111-111111111111', section: '3' },
    });
    assert.equal(coordSess.status, 201);
    const sessId = coordSess.data.session.id;

    // Coordinator dashboard returns LIVE COUNTS ONLY (no roster, present, absent, failedAttempts, auditLogs)
    const coordDash = await api(baseUrl, `/api/attendance/sessions/${sessId}/dashboard`, {
      token: coordToken,
    });
    assert.equal(coordDash.status, 200);
    assert.ok(coordDash.data.summary);
    assert.equal(coordDash.data.roster, undefined);
    assert.equal(coordDash.data.present, undefined);
    assert.equal(coordDash.data.absent, undefined);
    assert.equal(coordDash.data.failedAttempts, undefined);
    assert.equal(coordDash.data.auditLogs, undefined);

    // Pure coordinator is strictly forbidden from faculty routes
    assert.equal((await api(baseUrl, '/api/attendance/sessions', { token: coordToken })).status, 403);
    assert.equal((await api(baseUrl, '/api/attendance/students', { token: coordToken })).status, 403);
    assert.equal((await api(baseUrl, '/api/attendance/enrollment-windows', { token: coordToken })).status, 403);
    assert.equal(
      (await api(baseUrl, '/api/attendance/enrollment-windows', {
        method: 'POST',
        token: coordToken,
        body: { section: '1' },
      })).status,
      403
    );
    assert.equal(
      (await api(baseUrl, `/api/attendance/sessions/${sessId}/override`, {
        method: 'PATCH',
        token: coordToken,
        body: { studentId: stuSec1Id, newStatus: 'PRESENT', reason: 'Illegal coord override' },
      })).status,
      403
    );
    assert.equal(
      (await api(baseUrl, `/api/attendance/students/${stuSec1Id}/reset-password`, {
        method: 'POST',
        token: coordToken,
        body: { reason: 'Illegal coord reset' },
      })).status,
      403
    );

    // Faculty resets student password to reusable default with mandatory reason -> writes password_reset_audit_logs
    const pwReset = await api(baseUrl, `/api/attendance/students/${stuSec1Id}/reset-password`, {
      method: 'POST',
      token: facToken,
      body: { reason: 'Student forgot password' },
    });
    assert.equal(pwReset.status, 200);
    assert.equal(pwReset.data.mustChangePassword, false);
    assert.equal(passwordResetAuditLogs.length, 1);
    assert.equal(passwordResetAuditLogs[0].reason, 'Student forgot password');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
