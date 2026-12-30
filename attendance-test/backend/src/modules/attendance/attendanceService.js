const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { encryptEmbedding, decryptEmbedding } = require('./crypto');
const { validateEmbedding, normalizeVector, cosineSimilarity } = require('./similarity');
const { notifySessionStarted } = require('./fcmNotifier');
const { KeyedRateLimiter } = require('../../middleware/rateLimiter');

class HttpError extends Error {
  constructor(status, message, code = null, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

/**
 * Isolated Attendance Domain Service.
 * Depends ONLY on `userProvider` (single user interface) and `repository`.
 */
class AttendanceService {
  constructor({ userProvider, repository, config, notifier = notifySessionStarted, markRateLimiter }) {
    this.userProvider = userProvider;
    this.repository = repository;
    this.config = config;
    this.notifier = notifier;
    this.markRateLimiter =
      markRateLimiter ||
      new KeyedRateLimiter({
        maxAttempts: config.markMaxFailedAttempts || 5,
        windowMs: config.markRateWindowMs || 2 * 60 * 1000,
      });

    // Short-lived in-memory cache of active session metadata for 100-300 student bursts
    this.sessionCache = new Map();
  }

  async listSubjects() {
    return this.userProvider.listSubjects();
  }

  /**
   * Step 1: Student gives consent and enrolls their face embedding.
   * - Real students (192-dim) -> `face_embeddings`
   * - Dev-only DEMO students (128-dim browser face model) -> `demo_face_embeddings`
   * Photos are never accepted or stored; embeddings are encrypted with AES-256-GCM.
   */
  async enrollFace(studentId, { consentAccepted, embedding, modelVersion }) {
    if (consentAccepted !== true) {
      throw new HttpError(400, 'Explicit consent (consentAccepted: true) is required before face enrollment.', 'CONSENT_REQUIRED');
    }

    const user = typeof this.userProvider.findById === 'function'
      ? await this.userProvider.findById(studentId)
      : null;
    const isDemo = user?.section === 'DEMO';

    if (isDemo && this.config.nodeEnv !== 'development') {
      throw new HttpError(403, 'Demo face enrollment is disabled outside development mode.', 'DEMO_DISABLED');
    }

    const hasFaculty = Boolean(
      user && (user.role === 'faculty' || (Array.isArray(user.roles) && user.roles.includes('faculty')))
    );
    if (
      !isDemo &&
      !hasFaculty &&
      typeof this.repository.getOpenEnrollmentWindowForSection === 'function'
    ) {
      const openWin = await this.repository.getOpenEnrollmentWindowForSection(user?.section);
      if (!openWin) {
        throw new HttpError(
          403,
          `Enrollment window is closed for Section ${user?.section || '?'}. Ask faculty to open the 15-minute enrollment window first.`,
          'ENROLLMENT_WINDOW_CLOSED'
        );
      }
    }

    const expectedDim = isDemo
      ? (this.config.demoEmbeddingDim || 128)
      : (this.config.embeddingDim || 192);

    const check = validateEmbedding(embedding, expectedDim);
    if (!check.valid) {
      throw new HttpError(400, check.error, 'INVALID_EMBEDDING');
    }

    const normalized = normalizeVector(embedding);
    const { ciphertext, iv, authTag } = encryptEmbedding(normalized, this.config.embeddingEncryptionKey);

    await this.userProvider.recordConsent(studentId);
    const saved = isDemo
      ? await this.repository.upsertDemoFaceEmbedding({
          userId: studentId,
          ciphertext,
          iv,
          authTag,
          embeddingDim: expectedDim,
          keyVersion: 1,
          modelVersion: modelVersion || 'browser-faceapi-128d',
        })
      : await this.repository.upsertFaceEmbedding({
          userId: studentId,
          ciphertext,
          iv,
          authTag,
          keyVersion: 1,
          modelVersion: modelVersion || 'mobilefacenet-v1',
        });

    return {
      enrolled: true,
      enrolledAt: saved.enrolled_at,
      modelVersion: saved.model_version,
      demo: isDemo,
    };
  }

  /**
   * Step 2: Coordinator picks a section (1-4) and subject, and starts a session (Theory=60m, Lab=180m).
   * Server generates random 128-bit BLE Service UUIDs rotating every 30s across the 2-minute window.
   * Prevents two coordinators from running active sessions for the same section at once.
   */
  async startSession(coordinatorId, { subjectId, section, isLab = false, sessionType: requestedType }) {
    if (!subjectId) {
      throw new HttpError(400, 'subjectId is required.', 'SUBJECT_REQUIRED');
    }

    const cleanSection = String(section || '').trim();
    const isDemoSection = cleanSection === 'DEMO';
    const allowedSections = this.config.nodeEnv === 'development'
      ? ['1', '2', '3', '4', 'DEMO']
      : ['1', '2', '3', '4'];

    if (!allowedSections.includes(cleanSection)) {
      throw new HttpError(400, 'section is required and must be one of: 1, 2, 3, 4.', 'INVALID_SECTION');
    }

    const coordinator = typeof this.userProvider.findById === 'function'
      ? await this.userProvider.findById(coordinatorId)
      : null;

    if (coordinator?.section === 'DEMO' && !isDemoSection) {
      throw new HttpError(403, 'Demo coordinator can only start sessions for the DEMO section.', 'DEMO_SECTION_ONLY');
    }
    if (isDemoSection && coordinator && coordinator.section !== 'DEMO') {
      throw new HttpError(403, 'Only the DEMO coordinator can start DEMO section sessions.', 'DEMO_COORDINATOR_ONLY');
    }

    const coordHasFaculty = Boolean(
      coordinator &&
        (coordinator.role === 'faculty' ||
          (Array.isArray(coordinator.roles) && coordinator.roles.includes('faculty')))
    );
    if (!coordHasFaculty && coordinator?.must_change_password) {
      throw new HttpError(
        403,
        'Set your personal password before starting an attendance session.',
        'PASSWORD_CHANGE_REQUIRED'
      );
    }

    const subject = await this.userProvider.findSubjectById(subjectId);
    if (!subject) {
      throw new HttpError(404, 'Subject not found.', 'SUBJECT_NOT_FOUND');
    }

    const normalizedType = String(requestedType || '').trim().toUpperCase();
    let effectiveIsLab;
    if (normalizedType === 'LAB') {
      effectiveIsLab = true;
    } else if (normalizedType === 'THEORY' || normalizedType === 'LECTURE') {
      effectiveIsLab = false;
    } else {
      effectiveIsLab = Boolean(isLab || subject.is_lab);
    }

    const sessionType = effectiveIsLab ? 'LAB' : 'LECTURE';
    const sessionLabel = effectiveIsLab ? 'Lab' : 'Theory';
    const durationMinutes = effectiveIsLab ? 180 : 60;

    const ttlSeconds = this.config.roomCodeTtlSeconds || 120;
    const rotationSeconds = this.config.roomCodeRotationSeconds || 30;
    const slotCount = Math.max(1, Math.ceil(ttlSeconds / rotationSeconds));

    const now = new Date();
    const codeExpiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    const endsAt = new Date(now.getTime() + durationMinutes * 60 * 1000);

    const roomCodeUuids = Array.from({ length: slotCount }, () => crypto.randomUUID());
    const roomCodeSchedule = roomCodeUuids.map((uuid, index) => ({
      slot: index,
      uuid,
      validFrom: new Date(now.getTime() + index * rotationSeconds * 1000).toISOString(),
      validUntil: new Date(
        Math.min(codeExpiresAt.getTime(), now.getTime() + (index + 1) * rotationSeconds * 1000)
      ).toISOString(),
    }));

    const session = await this.repository.createSession({
      subjectId: subject.id,
      section: cleanSection,
      coordinatorId,
      sessionType,
      durationMinutes,
      roomCodeUuid: roomCodeUuids[0],
      roomCodeUuids,
      roomCodeRotationSeconds: rotationSeconds,
      startedAt: now,
      codeExpiresAt,
      endsAt,
    });

    this.cacheSession(session);

    // Fire FCM push notification asynchronously only to students of this section
    // SECURITY: roomCodeUuids are NEVER included in push notifications
    this.userProvider
      .getFcmTokensForSubject(subject.id, cleanSection)
      .then(tokens => this.notifier({ tokens, session, subject }))
      .catch(err => console.error('[AttendanceService] Push notify error:', err.message));

    return {
      session: {
        id: session.id,
        subjectId: session.subject_id,
        section: session.section,
        subjectCode: subject.code,
        subjectName: subject.name,
        sessionType: session.session_type,
        sessionLabel,
        durationMinutes: session.duration_minutes,
        roomCodeUuid: roomCodeUuids[0],
        roomCodeRotationSeconds: rotationSeconds,
        roomCodeSchedule,
        startedAt: session.started_at,
        codeExpiresAt: session.code_expires_at,
        endsAt: session.ends_at,
        status: session.status,
      },
    };
  }

  async listSessions({ subjectId, section, limit } = {}) {
    const sessions = await this.repository.listSessions({ subjectId, section, limit });
    const subjects = await this.userProvider.listSubjects();
    const subjectMap = new Map(subjects.map(s => [s.id, s]));
    const now = new Date();

    return sessions.map(s => {
      const subj = subjectMap.get(s.subject_id);
      const codeActive = s.status === 'ACTIVE' && now <= new Date(s.code_expires_at);
      return {
        id: s.id,
        subjectId: s.subject_id,
        section: s.section,
        subjectCode: subj?.code || 'UNKNOWN',
        subjectName: subj?.name || 'Unknown Subject',
        sessionType: s.session_type,
        sessionLabel: s.session_type === 'LAB' ? 'Lab' : 'Theory',
        durationMinutes: s.duration_minutes,
        startedAt: s.started_at,
        codeExpiresAt: s.code_expires_at,
        endsAt: s.ends_at,
        status: s.status,
        codeActive,
      };
    });
  }

  /**
   * Records a student's live check-in progress stage (e.g. CAMERA_NOT_OPENED) so
   * faculty and coordinator dashboards reflect real student connection state.
   */
  async recordCheckInStage(studentId, sessionId, { stage }) {
    const cleanStage = String(stage || '').trim().toUpperCase();
    if (cleanStage !== 'CAMERA_NOT_OPENED') {
      throw new HttpError(400, 'stage must be CAMERA_NOT_OPENED.', 'INVALID_STAGE');
    }

    const session = await this.getSessionCached(sessionId);
    if (!session) {
      throw new HttpError(404, 'Attendance session not found.', 'SESSION_NOT_FOUND');
    }

    const enrolled = await this.userProvider.isStudentEnrolled(session.subject_id, studentId);
    if (!enrolled) {
      throw new HttpError(403, 'You are not enrolled in this subject.', 'NOT_ENROLLED_IN_SUBJECT');
    }

    const user = await this.userProvider.findById(studentId);
    if (!user || String(user.section || '') !== String(session.section)) {
      throw new HttpError(
        403,
        `This session is for Section ${session.section}. Only students of Section ${session.section} can check in.`,
        'WRONG_SECTION'
      );
    }

    if (session.status !== 'ACTIVE' || new Date() > new Date(session.code_expires_at)) {
      throw new HttpError(410, 'Room code has expired (2-minute window closed).', 'CODE_EXPIRED');
    }

    await this.repository.logAttempt({
      sessionId,
      studentId,
      outcome: 'FAILED',
      failureReason: 'CAMERA_NOT_OPENED',
    });

    return { recorded: true, stage: 'CAMERA_NOT_OPENED', sessionId };
  }

  /**
   * Returns real attendance percentages for the authenticated student from DB records.
   * Returns an empty state when no sessions exist for the student's section.
   */
  async getMyAttendanceStats(studentId) {
    const user = await this.userProvider.findById(studentId);
    if (!user) {
      throw new HttpError(404, 'User not found.', 'USER_NOT_FOUND');
    }

    const rows =
      typeof this.repository.getStudentAttendanceStats === 'function'
        ? await this.repository.getStudentAttendanceStats(studentId, user.section)
        : [];

    let totalSessions = 0;
    let totalAttended = 0;
    let subjectsBelow75 = 0;

    const subjects = rows.map(row => {
      const total = Number(row.total_sessions) || 0;
      const attended = Number(row.attended_sessions) || 0;
      const percentage = total > 0 ? Math.round((attended / total) * 100) : null;
      totalSessions += total;
      totalAttended += attended;
      if (percentage !== null && percentage < 75) {
        subjectsBelow75++;
      }

      return {
        subjectId: row.subject_id,
        subjectCode: row.subject_code,
        subjectName: row.subject_name,
        isLab: Boolean(row.is_lab),
        attended,
        total,
        percentage,
      };
    });

    const overallPercentage =
      totalSessions > 0 ? Math.round((totalAttended / totalSessions) * 100) : null;

    return {
      section: user.section || null,
      totalSessions,
      totalAttended,
      overallPercentage,
      subjectsBelow75,
      subjects,
    };
  }

  /**
   * Allows a coordinator to end an active session early, freeing the section for a new session.
   */
  async closeSession(coordinatorId, sessionId) {
    const session = await this.repository.getSessionById(sessionId);
    if (!session) {
      throw new HttpError(404, 'Attendance session not found.', 'SESSION_NOT_FOUND');
    }

    const closed = await this.repository.closeSessionById(sessionId);
    this.sessionCache.delete(sessionId);

    return {
      session: {
        id: closed.id,
        subjectId: closed.subject_id,
        section: closed.section,
        sessionType: closed.session_type,
        durationMinutes: closed.duration_minutes,
        startedAt: closed.started_at,
        codeExpiresAt: closed.code_expires_at,
        endsAt: closed.ends_at,
        status: closed.status,
      },
    };
  }

  /**
   * Step 6: Server-side attendance verification.
   * - NEVER trusts any `matched` flag from the client app.
   * - Enforces per-student failed-attempt rate limit (safe for shared college Wi-Fi IP).
   * - Enforces per-student device binding.
   * - Accepts only the current or immediately previous 30s rotating BLE Service UUID.
   */
  async markAttendance(
    studentId,
    sessionId,
    { roomCodeUuid, embedding, livenessPassed, livenessChallenge, deviceId, now = new Date() }
  ) {
    const currentTime = now instanceof Date ? now : new Date(now);

    // 0. Per-student failed-mark rate limit (never blocks classmates on shared college Wi-Fi IP)
    const rateCheck = this.markRateLimiter.isBlocked(studentId, currentTime.getTime());
    if (rateCheck.blocked) {
      throw new HttpError(
        429,
        `Too many failed attendance attempts. Try again in ${rateCheck.retryAfterSeconds}s.`,
        'RATE_LIMITED',
        { retryAfterSeconds: rateCheck.retryAfterSeconds }
      );
    }

    // 1. Load session (cache-first for 100-300 student burst)
    const session = await this.getSessionCached(sessionId);
    if (!session) {
      throw new HttpError(404, 'Attendance session not found.', 'SESSION_NOT_FOUND');
    }

    // 2. Verify student is enrolled in this subject
    const enrolled = await this.userProvider.isStudentEnrolled(session.subject_id, studentId);
    if (!enrolled) {
      await this._recordFailure(studentId, sessionId, 'NOT_ENROLLED_IN_SUBJECT', null, currentTime);
      throw new HttpError(403, 'You are not enrolled in this subject.', 'NOT_ENROLLED_IN_SUBJECT');
    }

    // 3. Enforce section membership & per-student device binding
    const user = await this.userProvider.findById(studentId);
    if (!user || String(user.section || '') !== String(session.section)) {
      await this._recordFailure(studentId, sessionId, 'WRONG_SECTION', null, currentTime);
      throw new HttpError(
        403,
        `This session is for Section ${session.section}. Only students of Section ${session.section} can mark attendance.`,
        'WRONG_SECTION'
      );
    }

    const cleanDeviceId = String(deviceId || '').trim();
    if (!cleanDeviceId) {
      await this._recordFailure(studentId, sessionId, 'DEVICE_ID_REQUIRED', null, currentTime);
      throw new HttpError(400, 'deviceId (body.deviceId or x-device-id header) is required.', 'DEVICE_ID_REQUIRED');
    }

    const stuHasFaculty = Boolean(
      user.role === 'faculty' || (Array.isArray(user.roles) && user.roles.includes('faculty'))
    );
    if (!stuHasFaculty && user.must_change_password) {
      throw new HttpError(
        403,
        'Set your personal password before marking attendance.',
        'PASSWORD_CHANGE_REQUIRED'
      );
    }
    if (user?.bound_device_id && user.bound_device_id !== cleanDeviceId) {
      await this._recordFailure(studentId, sessionId, 'DEVICE_MISMATCH', null, currentTime);
      throw new HttpError(
        403,
        'Device mismatch. This account is bound to a different phone; ask faculty to reset it.',
        'DEVICE_MISMATCH'
      );
    }

    // 4. Validate session status and 2-minute room code expiry
    const startedAt = new Date(session.started_at);
    const expiresAt = new Date(session.code_expires_at);

    if (session.status !== 'ACTIVE' || currentTime > expiresAt) {
      await this._recordFailure(studentId, sessionId, 'CODE_EXPIRED', null, currentTime);
      throw new HttpError(410, 'Room code has expired (2-minute window closed).', 'CODE_EXPIRED');
    }

    // 5. Validate rotating 30s BLE Service UUID (accepts ONLY current or previous slot)
    const receivedCode = String(roomCodeUuid || '').trim().toLowerCase();
    const validCodes = this._getAcceptableRoomCodes(session, startedAt, currentTime);
    const codeMatches = Boolean(receivedCode) && validCodes.some(c => safeEqual(receivedCode, c));

    if (!codeMatches) {
      await this._recordFailure(studentId, sessionId, 'INVALID_CODE', null, currentTime);
      throw new HttpError(
        403,
        'Invalid or stale room code. Stay near the coordinator and scan the current BLE broadcast.',
        'INVALID_CODE'
      );
    }

    // 6. Require liveness check passed (blink or head-turn)
    const isDemoSession = String(session.section) === 'DEMO';
    if (isDemoSession && this.config.nodeEnv !== 'development') {
      throw new HttpError(403, 'Demo sessions are disabled outside development mode.', 'DEMO_DISABLED');
    }

    if (livenessPassed !== true) {
      await this._recordFailure(studentId, sessionId, 'LIVENESS_FAILED', null, currentTime);
      throw new HttpError(400, `Liveness check (${livenessChallenge || 'blink/head-turn'}) did not pass.`, 'LIVENESS_FAILED');
    }

    // 7. Validate submitted embedding (192-d for mobile, separate 128-d for dev browser demo)
    const expectedDim = isDemoSession
      ? (this.config.demoEmbeddingDim || 128)
      : (this.config.embeddingDim || 192);
    const check = validateEmbedding(embedding, expectedDim);
    if (!check.valid) {
      await this._recordFailure(studentId, sessionId, 'INVALID_EMBEDDING', null, currentTime);
      throw new HttpError(400, check.error, 'INVALID_EMBEDDING');
    }

    // 8. Fetch and decrypt stored embedding (separate demo_face_embeddings table for DEMO section)
    const stored = isDemoSession
      ? await this.repository.getDemoFaceEmbedding(studentId)
      : await this.repository.getFaceEmbedding(studentId);
    if (!stored) {
      await this._recordFailure(studentId, sessionId, 'FACE_NOT_ENROLLED', null, currentTime);
      throw new HttpError(400, 'Face not enrolled. Complete consent and face enrollment first.', 'FACE_NOT_ENROLLED');
    }

    const storedVector = decryptEmbedding(
      stored.embedding_ciphertext,
      stored.iv,
      stored.auth_tag,
      this.config.embeddingEncryptionKey
    );

    // 9. Server-side cosine similarity verdict (separate match threshold for DEMO)
    const threshold = isDemoSession
      ? (this.config.demoFaceSimilarityThreshold || 0.8)
      : this.config.faceSimilarityThreshold;
    const submittedNormalized = normalizeVector(embedding);
    const similarity = cosineSimilarity(storedVector, submittedNormalized);
    const roundedSimilarity = Number(similarity.toFixed(4));

    if (similarity < threshold) {
      await this._recordFailure(studentId, sessionId, 'FACE_MISMATCH', roundedSimilarity, currentTime);
      throw new HttpError(403, 'Face verification failed. Please retry in clear lighting.', 'FACE_MISMATCH');
    }

    // 10. Enforce strictly ONE mark per student per session (DB UNIQUE constraint)
    const { inserted, record } = await this.repository.insertAttendanceMarkOnce({
      sessionId,
      studentId,
      status: 'PRESENT',
      similarityScore: roundedSimilarity,
      markedBy: 'SYSTEM',
    });

    if (!inserted) {
      await this.repository.logAttempt({
        sessionId,
        studentId,
        outcome: 'FAILED',
        failureReason: 'DUPLICATE_ATTEMPT',
        similarityScore: roundedSimilarity,
      });
      throw new HttpError(409, 'Attendance has already been marked for this session.', 'DUPLICATE_ATTEMPT');
    }

    this.markRateLimiter.reset(studentId);
    await this.repository.logAttempt({
      sessionId,
      studentId,
      outcome: 'SUCCESS',
      similarityScore: roundedSimilarity,
    });

    return {
      status: 'PRESENT',
      similarityScore: roundedSimilarity,
      markedAt: record.marked_at,
      sessionId,
    };
  }

  /**
   * Faculty resets a student's bound device (e.g. phone lost/replaced) with audit log.
   */
  async resetStudentDevice(facultyId, studentId, { reason }) {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new HttpError(400, 'A reason (at least 3 characters) is required to reset a student device.', 'REASON_REQUIRED');
    }

    const result = await this.userProvider.resetDeviceBinding({
      studentId,
      facultyId,
      reason: cleanReason,
    });
    if (!result) {
      throw new HttpError(404, 'Student not found.', 'STUDENT_NOT_FOUND');
    }
    return result;
  }

  /**
   * Faculty resets a student's face enrollment (e.g. bad lighting / re-enrollment needed)
   * with a mandatory reason and immutable audit log.
   */
  async resetStudentFace(facultyId, studentId, { reason }) {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new HttpError(400, 'A reason (at least 3 characters) is required to reset face enrollment.', 'REASON_REQUIRED');
    }

    const student = await this.userProvider.findById(studentId);
    if (!student) {
      throw new HttpError(404, 'Student not found.', 'STUDENT_NOT_FOUND');
    }

    return this.repository.resetFaceEnrollmentWithAudit({
      studentId,
      facultyId,
      reason: cleanReason,
      isDemo: student.section === 'DEMO',
    });
  }

  /**
   * Development-only helper for the browser demo's simulated Bluetooth "Class found" button.
   * Returns the REAL active 30-second rotating roomCodeUuid for the DEMO section and records
   * CAMERA_NOT_OPENED so Faculty sees the live status change immediately.
   */
  async discoverDemoRoomCode(studentId) {
    if (this.config.nodeEnv !== 'development') {
      throw new HttpError(403, 'Demo endpoints are disabled outside development mode.', 'DEMO_DISABLED');
    }

    const user = await this.userProvider.findById(studentId);
    if (!user || user.section !== 'DEMO') {
      throw new HttpError(403, 'Simulated Bluetooth discovery is restricted to DEMO accounts.', 'DEMO_ONLY');
    }

    const session = await this.repository.getActiveSessionForSection('DEMO');
    if (!session) {
      return { found: false, session: null };
    }

    const subject = await this.userProvider.findSubjectById(session.subject_id);
    const now = new Date();
    const startedAt = new Date(session.started_at);
    const rawList =
      Array.isArray(session.room_code_uuids) && session.room_code_uuids.length > 0
        ? session.room_code_uuids
        : [session.room_code_uuid];
    const rotationSeconds = session.room_code_rotation_seconds || this.config.roomCodeRotationSeconds || 30;
    const elapsedMs = Math.max(0, now.getTime() - startedAt.getTime());
    const currentSlot = Math.min(rawList.length - 1, Math.floor(elapsedMs / (rotationSeconds * 1000)));
    const currentRoomCodeUuid = rawList[currentSlot];

    // Record CAMERA_NOT_OPENED if student hasn't marked PRESENT yet
    const records = await this.repository.getRecordsForSession(session.id);
    const alreadyMarked = records.some(r => r.student_id === studentId && r.status === 'PRESENT');
    if (!alreadyMarked) {
      await this.repository.logAttempt({
        sessionId: session.id,
        studentId,
        outcome: 'FAILED',
        failureReason: 'CAMERA_NOT_OPENED',
      });
    }

    return {
      found: true,
      alreadyMarked,
      session: {
        id: session.id,
        section: session.section,
        subjectId: session.subject_id,
        subjectCode: subject?.code || 'UNKNOWN',
        subjectName: subject?.name || 'Unknown Subject',
        sessionType: session.session_type,
        sessionLabel: session.session_type === 'LAB' ? 'Lab' : 'Theory',
        codeExpiresAt: session.code_expires_at,
        currentRoomCodeUuid,
        slotNumber: currentSlot + 1,
        totalSlots: rawList.length,
      },
    };
  }

  /**
   * Step 7: Faculty live dashboard — Present, Absent, Failed Attempts, and Audit Logs.
   * When `includeDetails === false` (pure student coordinator), returns ONLY live counts.
   */
  async getSessionDashboard(sessionId, { includeDetails = true } = {}) {
    const session = await this.repository.getSessionById(sessionId);
    if (!session) {
      throw new HttpError(404, 'Attendance session not found.', 'SESSION_NOT_FOUND');
    }

    const [subject, enrolledStudents, records, failedAttempts, allAttempts, auditLogs] = await Promise.all([
      this.userProvider.findSubjectById(session.subject_id),
      this.userProvider.listEnrolledStudents(session.subject_id, session.section),
      this.repository.getRecordsForSession(sessionId),
      this.repository.getFailedAttemptsForSession(sessionId),
      typeof this.repository.getAttemptsForSession === 'function'
        ? this.repository.getAttemptsForSession(sessionId)
        : Promise.resolve([]),
      this.repository.getAuditLogsForSession(sessionId),
    ]);

    const codeActive = session.status === 'ACTIVE' && new Date() <= new Date(session.code_expires_at);
    const recordMap = new Map(records.map(r => [r.student_id, r]));
    const studentMap = new Map(enrolledStudents.map(s => [s.id, s]));

    // Latest attempt per student (attempts are ordered newest first)
    const latestAttemptMap = new Map();
    for (const attempt of allAttempts.length > 0 ? allAttempts : failedAttempts) {
      if (!latestAttemptMap.has(attempt.student_id)) {
        latestAttemptMap.set(attempt.student_id, attempt);
      }
    }

    const facultyIds = [...new Set(auditLogs.map(a => a.faculty_id))];
    const facultyUsers = await this.userProvider.findManyByIds(facultyIds);
    const facultyMap = new Map(facultyUsers.map(f => [f.id, f]));

    const present = [];
    const absent = [];
    const roster = [];

    let cameraNotOpenedCount = 0;
    let faceMismatchCount = 0;
    let notConnectedCount = 0;

    for (const student of enrolledStudents) {
      const rec = recordMap.get(student.id);
      const latestAttempt = latestAttemptMap.get(student.id) || null;
      const lastFailureReason = latestAttempt?.outcome === 'FAILED' ? latestAttempt.failure_reason : null;
      const lastAttemptAt = latestAttempt?.attempted_at || null;

      let displayStatus;
      let normalizedStatus;

      if (rec && rec.status === 'PRESENT') {
        displayStatus = 'Present';
        normalizedStatus = 'PRESENT';
      } else if (rec && rec.status === 'ABSENT') {
        displayStatus = 'Absent';
        normalizedStatus = 'ABSENT';
      } else if (codeActive) {
        if (lastFailureReason === 'FACE_MISMATCH' || lastFailureReason === 'LIVENESS_FAILED') {
          displayStatus = 'Face mismatch';
          faceMismatchCount++;
        } else if (latestAttempt) {
          displayStatus = 'Camera not opened';
          cameraNotOpenedCount++;
        } else {
          displayStatus = 'Not connected';
          notConnectedCount++;
        }
        normalizedStatus = 'ABSENT';
      } else {
        displayStatus = 'Absent';
        normalizedStatus = 'ABSENT';
      }

      const rosterEntry = {
        studentId: student.id,
        rollNumber: student.roll_number,
        fullName: student.full_name,
        status: normalizedStatus,
        displayStatus,
        similarityScore: rec?.similarity_score ?? latestAttempt?.similarity_score ?? null,
        markedBy: rec?.marked_by || null,
        markedAt: rec?.marked_at || null,
        lastFailureReason,
        lastAttemptAt,
      };
      roster.push(rosterEntry);

      if (normalizedStatus === 'PRESENT') {
        present.push({
          studentId: student.id,
          rollNumber: student.roll_number,
          fullName: student.full_name,
          email: student.email,
          status: 'PRESENT',
          displayStatus: 'Present',
          similarityScore: rec.similarity_score,
          markedBy: rec.marked_by,
          markedAt: rec.marked_at,
        });
      } else {
        absent.push({
          studentId: student.id,
          rollNumber: student.roll_number,
          fullName: student.full_name,
          email: student.email,
          status: 'ABSENT',
          displayStatus,
          markedBy: rec?.marked_by || null,
          markedAt: rec?.marked_at || null,
          lastFailureReason,
          lastAttemptAt,
        });
      }
    }

    const formattedFailures = failedAttempts.map(a => {
      const stu = studentMap.get(a.student_id);
      return {
        id: a.id,
        studentId: a.student_id,
        rollNumber: stu?.roll_number || 'UNKNOWN',
        fullName: stu?.full_name || 'Unknown Student',
        failureReason: a.failure_reason,
        similarityScore: a.similarity_score,
        attemptedAt: a.attempted_at,
      };
    });

    const formattedAudit = auditLogs.map(log => {
      const stu = studentMap.get(log.student_id);
      const fac = facultyMap.get(log.faculty_id);
      return {
        id: log.id,
        studentId: log.student_id,
        studentRollNumber: stu?.roll_number || 'UNKNOWN',
        studentName: stu?.full_name || 'Unknown Student',
        facultyId: log.faculty_id,
        facultyName: fac?.full_name || 'Faculty',
        previousStatus: log.previous_status,
        newStatus: log.new_status,
        reason: log.reason,
        changedAt: log.changed_at,
      };
    });

    const sessionPayload = {
      id: session.id,
      subjectId: session.subject_id,
      section: session.section,
      subjectCode: subject?.code || 'UNKNOWN',
      subjectName: subject?.name || 'Unknown Subject',
      sessionType: session.session_type,
      sessionLabel: session.session_type === 'LAB' ? 'Lab' : 'Theory',
      durationMinutes: session.duration_minutes,
      startedAt: session.started_at,
      codeExpiresAt: session.code_expires_at,
      endsAt: session.ends_at,
      status: session.status,
      codeActive,
    };

    const summaryPayload = {
      totalEnrolled: enrolledStudents.length,
      presentCount: present.length,
      absentCount: absent.length,
      cameraNotOpenedCount,
      faceMismatchCount,
      notConnectedCount,
      reviewCount: cameraNotOpenedCount + faceMismatchCount,
      failedAttemptsCount: formattedFailures.length,
    };

    // Pure coordinators receive live counts ONLY — never student rosters, failures, or audit logs
    if (!includeDetails) {
      return {
        session: sessionPayload,
        summary: summaryPayload,
      };
    }

    return {
      session: sessionPayload,
      summary: summaryPayload,
      roster,
      present,
      absent,
      failedAttempts: formattedFailures,
      auditLogs: formattedAudit,
    };
  }

  /**
   * Faculty-only: list current active enrollment window + recent window history.
   */
  async getEnrollmentWindowsStatus() {
    const [activeWindow, recentWindows] = await Promise.all([
      this.repository.getOpenEnrollmentWindow(),
      this.repository.listRecentEnrollmentWindows(15),
    ]);
    return {
      activeWindow: activeWindow ? this._formatEnrollmentWindow(activeWindow) : null,
      windows: recentWindows.map(w => this._formatEnrollmentWindow(w)),
    };
  }

  async openEnrollmentWindow(facultyId, { section }) {
    const cleanSection = String(section || '').trim();
    const allowedSections =
      this.config.nodeEnv === 'development'
        ? ['1', '2', '3', '4', 'DEMO']
        : ['1', '2', '3', '4'];

    if (!allowedSections.includes(cleanSection)) {
      throw new HttpError(400, 'section must be one of: 1, 2, 3, 4.', 'INVALID_SECTION');
    }

    const durationMinutes = this.config.enrollmentWindowMinutes || 15;
    const row = await this.repository.openEnrollmentWindow({
      section: cleanSection,
      facultyId,
      durationMinutes,
    });

    return {
      window: this._formatEnrollmentWindow(row),
    };
  }

  async closeEnrollmentWindow(facultyId, windowId) {
    if (!windowId) {
      throw new HttpError(400, 'windowId is required.', 'WINDOW_ID_REQUIRED');
    }
    const row = await this.repository.closeEnrollmentWindowById(windowId, facultyId);
    if (!row) {
      throw new HttpError(404, 'Enrollment window not found.', 'WINDOW_NOT_FOUND');
    }
    return {
      window: this._formatEnrollmentWindow(row),
    };
  }

  async listStudentsForFaculty({ section, search, limit } = {}) {
    const students = await this.userProvider.listStudentsForFaculty({
      section: section || undefined,
      search: search || undefined,
      limit,
      includeDemo: this.config.nodeEnv === 'development',
    });
    return { students };
  }

  async resetStudentPassword(facultyId, studentId, { reason }) {
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new HttpError(
        400,
        'A reason (at least 3 characters) is required to reset a student password.',
        'REASON_REQUIRED'
      );
    }

    const student = await this.userProvider.findById(studentId);
    if (!student) {
      throw new HttpError(404, 'Student not found.', 'STUDENT_NOT_FOUND');
    }

    const hasFaculty = Boolean(
      student.role === 'faculty' ||
        (Array.isArray(student.roles) && student.roles.includes('faculty'))
    );
    if (hasFaculty) {
      throw new HttpError(
        403,
        'Faculty accounts cannot be reset to the common student password.',
        'CANNOT_RESET_FACULTY_TO_COMMON'
      );
    }

    const commonPassword = String(this.config.commonFirstLoginPassword || '123456');
    const commonPasswordHash = await bcrypt.hash(commonPassword, 10);

    return this.userProvider.resetUserPasswordWithAudit({
      studentId,
      facultyId,
      reason: cleanReason,
      commonPasswordHash,
    });
  }

  _formatEnrollmentWindow(row) {
    const now = Date.now();
    const expiresMs = new Date(row.expires_at).getTime();
    const isOpen = row.status === 'OPEN' && expiresMs > now;
    return {
      id: row.id,
      section: row.section,
      status: isOpen ? 'OPEN' : 'CLOSED',
      durationMinutes: row.duration_minutes,
      openedBy: row.opened_by,
      closedBy: row.closed_by || null,
      openedAt: row.opened_at,
      expiresAt: row.expires_at,
      closedAt: row.closed_at || null,
    };
  }

  /**
   * Step 7: Faculty manual correction with mandatory audit log reason.
   */
  async overrideMark(facultyId, sessionId, { studentId, newStatus, reason }) {
    if (!studentId) {
      throw new HttpError(400, 'studentId is required.', 'STUDENT_REQUIRED');
    }
    if (!['PRESENT', 'ABSENT'].includes(newStatus)) {
      throw new HttpError(400, 'newStatus must be PRESENT or ABSENT.', 'INVALID_STATUS');
    }
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new HttpError(400, 'A reason (at least 3 characters) is required for faculty overrides.', 'REASON_REQUIRED');
    }

    const session = await this.repository.getSessionById(sessionId);
    if (!session) {
      throw new HttpError(404, 'Attendance session not found.', 'SESSION_NOT_FOUND');
    }

    const enrolled = await this.userProvider.isStudentEnrolled(session.subject_id, studentId);
    if (!enrolled) {
      throw new HttpError(404, 'Student is not enrolled in this session subject.', 'NOT_ENROLLED_IN_SUBJECT');
    }

    return this.repository.overrideAttendanceWithAudit({
      sessionId,
      studentId,
      facultyId,
      newStatus,
      reason: cleanReason,
    });
  }

  _getAcceptableRoomCodes(session, startedAt, currentTime) {
    const rawList = Array.isArray(session.room_code_uuids) && session.room_code_uuids.length > 0
      ? session.room_code_uuids
      : [session.room_code_uuid];

    const rotationSeconds = session.room_code_rotation_seconds || this.config.roomCodeRotationSeconds || 30;
    const elapsedMs = Math.max(0, currentTime.getTime() - startedAt.getTime());
    const currentSlot = Math.min(rawList.length - 1, Math.floor(elapsedMs / (rotationSeconds * 1000)));

    const acceptable = [String(rawList[currentSlot]).trim().toLowerCase()];
    if (currentSlot > 0) {
      acceptable.push(String(rawList[currentSlot - 1]).trim().toLowerCase());
    }
    return acceptable;
  }

  async _recordFailure(studentId, sessionId, failureReason, similarityScore, currentTime) {
    this.markRateLimiter.recordFailure(studentId, currentTime.getTime());
    await this.repository.logAttempt({
      sessionId,
      studentId,
      outcome: 'FAILED',
      failureReason,
      similarityScore,
    });
  }

  cacheSession(session) {
    this.sessionCache.set(session.id, session);
    const msUntilExpiry = Math.max(100, new Date(session.code_expires_at).getTime() - Date.now());
    const timer = setTimeout(() => {
      this.sessionCache.delete(session.id);
      if (typeof this.repository.closeExpiredSessions === 'function') {
        this.repository.closeExpiredSessions().catch(() => {});
      }
    }, msUntilExpiry + 500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async getSessionCached(sessionId) {
    if (this.sessionCache.has(sessionId)) {
      return this.sessionCache.get(sessionId);
    }
    const session = await this.repository.getSessionById(sessionId);
    if (session && session.status === 'ACTIVE') {
      this.cacheSession(session);
    }
    return session;
  }
}

function safeEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = { AttendanceService, HttpError };
