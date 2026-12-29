const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { AttendanceService } = require('../src/modules/attendance/attendanceService');
const { normalizeVector } = require('../src/modules/attendance/similarity');

const TEST_KEY = crypto.randomBytes(32).toString('hex');

function makeEmbedding(seed) {
  return normalizeVector(Array.from({ length: 192 }, (_, i) => Math.sin(seed * 7.3 + i * 0.41)));
}

function createMockHarness() {
  const subjects = [
    { id: 'subj-1', code: 'CS301', name: 'Algorithms', is_lab: false },
    { id: 'subj-lab', code: 'CS305L', name: 'Networks Lab', is_lab: true },
  ];
  const users = new Map([
    [
      'stu-1',
      {
        id: 'stu-1',
        roll_number: 'STU001',
        email: 'student001@college.test',
        full_name: 'Student One',
        section: '1',
        role: 'student',
        consent_given_at: null,
        bound_device_id: 'DEV-STU-1',
      },
    ],
    [
      'coord-1',
      {
        id: 'coord-1',
        roll_number: 'COORD001',
        email: 'coord1@college.test',
        full_name: 'Coord One',
        section: '3',
        role: 'coordinator',
        consent_given_at: null,
        bound_device_id: 'DEV-COORD-1',
      },
    ],
    [
      'fac-1',
      {
        id: 'fac-1',
        roll_number: 'FAC001',
        email: 'faculty1@college.test',
        full_name: 'Prof One',
        role: 'faculty',
        consent_given_at: null,
        bound_device_id: null,
      },
    ],
  ]);

  const embeddings = new Map();
  const sessions = new Map();
  const records = new Map();
  const attempts = [];
  const auditLogs = [];

  const userProvider = {
    async listSubjects() { return subjects; },
    async findSubjectById(id) { return subjects.find(s => s.id === id) || null; },
    async findById(id) { return users.get(id) || null; },
    async isStudentEnrolled(subjectId, studentId) { return studentId === 'stu-1' || studentId === 'coord-1'; },
    async listEnrolledStudents() { return [users.get('stu-1')]; },
    async findManyByIds(ids) { return ids.map(id => users.get(id)).filter(Boolean); },
    async recordConsent(userId) {
      const u = users.get(userId);
      u.consent_given_at = new Date();
      return { id: userId, consent_given_at: u.consent_given_at };
    },
    async resetDeviceBinding({ studentId, facultyId, reason }) {
      const u = users.get(studentId);
      if (!u) return null;
      const prev = u.bound_device_id;
      u.bound_device_id = null;
      return { studentId, previousDeviceId: prev, reason, facultyId };
    },
    async getFcmTokensForSubject() { return ['fake-fcm-token-1']; },
  };

  const repository = {
    async hasFaceEmbedding(userId) { return embeddings.has(userId); },
    async getFaceEmbedding(userId) { return embeddings.get(userId) || null; },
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
    async createSession(data) {
      for (const existing of sessions.values()) {
        if (existing.section === String(data.section) && existing.status === 'ACTIVE' && new Date(existing.code_expires_at) > new Date()) {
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
    async getSessionById(id) { return sessions.get(id) || null; },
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
      const row = { id: crypto.randomUUID(), ...data, attempted_at: new Date() };
      attempts.push(row);
      return row;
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
      const prev = records.get(key)?.status || 'ABSENT';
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
        previous_status: prev,
        new_status: newStatus,
        reason,
        changed_at: new Date(),
      };
      auditLogs.push(auditLog);
      return { record, auditLog };
    },
  };

  const service = new AttendanceService({
    userProvider,
    repository,
    config: {
      embeddingEncryptionKey: TEST_KEY,
      embeddingDim: 192,
      faceSimilarityThreshold: 0.72,
      roomCodeTtlSeconds: 120,
      roomCodeRotationSeconds: 30,
      markMaxFailedAttempts: 10,
      markRateWindowMs: 120_000,
    },
    notifier: async () => ({ sent: 1, mode: 'test' }),
  });

  return { service, embeddings, attempts, auditLogs };
}

test('30s rotating room codes accept current and previous slot, reject stale/future codes, and enforce device binding', async () => {
  const { service } = createMockHarness();
  const stuVec = makeEmbedding(1);
  await service.enrollFace('stu-1', { consentAccepted: true, embedding: stuVec });

  const { session } = await service.startSession('coord-1', { subjectId: 'subj-lab', section: '1', isLab: true });
  assert.equal(session.sessionType, 'LAB');
  assert.equal(session.durationMinutes, 180);
  assert.equal(session.roomCodeSchedule.length, 4);

  const startedAt = new Date(session.startedAt).getTime();
  const [slot0, slot1, slot2] = session.roomCodeSchedule.map(s => s.uuid);

  // Wrong device rejected
  await assert.rejects(
    () =>
      service.markAttendance('stu-1', session.id, {
        roomCodeUuid: slot0,
        embedding: stuVec,
        livenessPassed: true,
        deviceId: 'WRONG-PHONE',
        now: new Date(startedAt + 5_000),
      }),
    err => err.code === 'DEVICE_MISMATCH'
  );

  // Future slot2 rejected at t=5s
  await assert.rejects(
    () =>
      service.markAttendance('stu-1', session.id, {
        roomCodeUuid: slot2,
        embedding: stuVec,
        livenessPassed: true,
        deviceId: 'DEV-STU-1',
        now: new Date(startedAt + 5_000),
      }),
    err => err.code === 'INVALID_CODE'
  );

  // Stale slot0 rejected at t=65s (current slot is 2; only slot 2 and slot 1 valid)
  await assert.rejects(
    () =>
      service.markAttendance('stu-1', session.id, {
        roomCodeUuid: slot0,
        embedding: stuVec,
        livenessPassed: true,
        deviceId: 'DEV-STU-1',
        now: new Date(startedAt + 65_000),
      }),
    err => err.code === 'INVALID_CODE'
  );

  // Previous slot1 ACCEPTED at t=65s (grace period during rotation!)
  const okRes = await service.markAttendance('stu-1', session.id, {
    roomCodeUuid: slot1,
    embedding: stuVec,
    livenessPassed: true,
    deviceId: 'DEV-STU-1',
    now: new Date(startedAt + 65_000),
  });
  assert.equal(okRes.status, 'PRESENT');

  // Duplicate rejected with 409
  await assert.rejects(
    () =>
      service.markAttendance('stu-1', session.id, {
        roomCodeUuid: slot2,
        embedding: stuVec,
        livenessPassed: true,
        deviceId: 'DEV-STU-1',
        now: new Date(startedAt + 66_000),
      }),
    err => err.code === 'DUPLICATE_ATTEMPT' && err.status === 409
  );
});
