const db = require('../../config/db');

class AttendanceRepository {
  constructor(database = db) {
    this.db = database;
  }

  async hasFaceEmbedding(userId) {
    const { rows } = await this.db.query(
      'SELECT 1 FROM face_embeddings WHERE user_id = $1 LIMIT 1',
      [userId]
    );
    return rows.length > 0;
  }

  async getFaceEmbedding(userId) {
    const { rows } = await this.db.query(
      `SELECT user_id, embedding_ciphertext, iv, auth_tag, key_version, model_version, enrolled_at
       FROM face_embeddings
       WHERE user_id = $1
       LIMIT 1`,
      [userId]
    );
    return rows[0] || null;
  }

  async upsertFaceEmbedding({ userId, ciphertext, iv, authTag, keyVersion = 1, modelVersion = 'mobilefacenet-v1' }) {
    const { rows } = await this.db.query(
      `INSERT INTO face_embeddings (user_id, embedding_ciphertext, iv, auth_tag, key_version, model_version, enrolled_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET embedding_ciphertext = EXCLUDED.embedding_ciphertext,
           iv = EXCLUDED.iv,
           auth_tag = EXCLUDED.auth_tag,
           key_version = EXCLUDED.key_version,
           model_version = EXCLUDED.model_version,
           enrolled_at = NOW()
       RETURNING user_id, enrolled_at, model_version`,
      [userId, ciphertext, iv, authTag, keyVersion, modelVersion]
    );
    return rows[0];
  }

  async hasDemoFaceEmbedding(userId) {
    const { rows } = await this.db.query(
      'SELECT 1 FROM demo_face_embeddings WHERE user_id = $1 LIMIT 1',
      [userId]
    );
    return rows.length > 0;
  }

  async getDemoFaceEmbedding(userId) {
    const { rows } = await this.db.query(
      `SELECT user_id, embedding_ciphertext, iv, auth_tag, embedding_dim, key_version, model_version, enrolled_at
       FROM demo_face_embeddings
       WHERE user_id = $1
       LIMIT 1`,
      [userId]
    );
    return rows[0] || null;
  }

  async upsertDemoFaceEmbedding({
    userId,
    ciphertext,
    iv,
    authTag,
    embeddingDim = 128,
    keyVersion = 1,
    modelVersion = 'browser-faceapi-128d',
  }) {
    const { rows } = await this.db.query(
      `INSERT INTO demo_face_embeddings
         (user_id, embedding_ciphertext, iv, auth_tag, embedding_dim, key_version, model_version, enrolled_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET embedding_ciphertext = EXCLUDED.embedding_ciphertext,
           iv = EXCLUDED.iv,
           auth_tag = EXCLUDED.auth_tag,
           embedding_dim = EXCLUDED.embedding_dim,
           key_version = EXCLUDED.key_version,
           model_version = EXCLUDED.model_version,
           enrolled_at = NOW()
       RETURNING user_id, enrolled_at, model_version`,
      [userId, ciphertext, iv, authTag, embeddingDim, keyVersion, modelVersion]
    );
    return rows[0];
  }

  async getActiveSessionForSection(section) {
    await this.closeExpiredSessions();
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_sessions
       WHERE section = $1 AND status = 'ACTIVE' AND code_expires_at > NOW()
       ORDER BY started_at DESC
       LIMIT 1`,
      [String(section)]
    );
    return rows[0] || null;
  }

  async createSession({
    subjectId,
    section,
    coordinatorId,
    sessionType,
    durationMinutes,
    roomCodeUuid,
    roomCodeUuids,
    roomCodeRotationSeconds,
    startedAt,
    codeExpiresAt,
    endsAt,
  }) {
    return this.db.withTransaction(async client => {
      // Auto-close any expired sessions for this section so a new session can start cleanly
      await client.query(
        `UPDATE attendance_sessions
         SET status = 'CLOSED'
         WHERE section = $1 AND status = 'ACTIVE' AND code_expires_at <= NOW()`,
        [String(section)]
      );

      try {
        const { rows } = await client.query(
          `INSERT INTO attendance_sessions
             (subject_id, section, coordinator_id, session_type, duration_minutes, room_code_uuid,
              room_code_uuids, room_code_rotation_seconds, started_at, code_expires_at, ends_at, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, 'ACTIVE')
           RETURNING *`,
          [
            subjectId,
            String(section),
            coordinatorId,
            sessionType,
            durationMinutes,
            roomCodeUuid,
            JSON.stringify(roomCodeUuids),
            roomCodeRotationSeconds,
            startedAt,
            codeExpiresAt,
            endsAt,
          ]
        );
        return rows[0];
      } catch (err) {
        if (err && err.code === '23505' && String(err.constraint || '').includes('uq_one_active_session_per_section')) {
          const conflictErr = new Error(`An active attendance session is already running for Section ${section}.`);
          conflictErr.status = 409;
          conflictErr.code = 'SECTION_SESSION_ACTIVE';
          throw conflictErr;
        }
        throw err;
      }
    });
  }

  async getSessionById(sessionId) {
    await this.closeExpiredSessions();
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_sessions WHERE id = $1 LIMIT 1`,
      [sessionId]
    );
    return rows[0] || null;
  }

  async closeExpiredSessions() {
    await this.db.query(
      `UPDATE attendance_sessions
       SET status = 'CLOSED'
       WHERE status = 'ACTIVE' AND code_expires_at <= NOW()`
    );
  }

  async closeSessionById(sessionId) {
    const { rows } = await this.db.query(
      `UPDATE attendance_sessions
       SET status = 'CLOSED'
       WHERE id = $1
       RETURNING *`,
      [sessionId]
    );
    return rows[0] || null;
  }

  async listSessions({ subjectId, section, limit = 25 } = {}) {
    await this.closeExpiredSessions();
    const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const conditions = [];
    const params = [];

    if (subjectId) {
      params.push(subjectId);
      conditions.push(`subject_id = $${params.length}`);
    }
    if (section) {
      params.push(String(section));
      conditions.push(`section = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(safeLimit);

    const { rows } = await this.db.query(
      `SELECT * FROM attendance_sessions
       ${whereClause}
       ORDER BY started_at DESC
       LIMIT $${params.length}`,
      params
    );
    return rows;
  }

  /**
   * Atomically inserts ONE attendance mark per student per session.
   * Returns { inserted: true, record } or { inserted: false, record: null } on duplicate.
   */
  async insertAttendanceMarkOnce({ sessionId, studentId, status, similarityScore, markedBy = 'SYSTEM' }) {
    const { rows } = await this.db.query(
      `INSERT INTO attendance_records (session_id, student_id, status, similarity_score, marked_by, marked_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (session_id, student_id) DO NOTHING
       RETURNING *`,
      [sessionId, studentId, status, similarityScore, markedBy]
    );

    if (rows.length === 0) {
      return { inserted: false, record: null };
    }
    return { inserted: true, record: rows[0] };
  }

  async logAttempt({ sessionId, studentId, outcome, failureReason = null, similarityScore = null }) {
    const { rows } = await this.db.query(
      `INSERT INTO attendance_attempts (session_id, student_id, outcome, failure_reason, similarity_score, attempted_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       RETURNING *`,
      [sessionId, studentId, outcome, failureReason, similarityScore]
    );
    return rows[0];
  }

  async getRecordsForSession(sessionId) {
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_records WHERE session_id = $1 ORDER BY marked_at ASC`,
      [sessionId]
    );
    return rows;
  }

  async getAttemptsForSession(sessionId) {
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_attempts
       WHERE session_id = $1
       ORDER BY attempted_at DESC`,
      [sessionId]
    );
    return rows;
  }

  async getStudentAttendanceStats(studentId, section) {
    if (!section) return [];
    const { rows } = await this.db.query(
      `SELECT s.id AS subject_id,
              s.code AS subject_code,
              s.name AS subject_name,
              s.is_lab,
              COUNT(sess.id)::int AS total_sessions,
              COUNT(CASE WHEN r.status = 'PRESENT' THEN 1 END)::int AS attended_sessions
       FROM attendance_sessions sess
       JOIN subjects s ON s.id = sess.subject_id
       LEFT JOIN attendance_records r
         ON r.session_id = sess.id
        AND r.student_id = $1
       WHERE sess.section = $2
       GROUP BY s.id, s.code, s.name, s.is_lab
       ORDER BY s.code ASC`,
      [studentId, String(section)]
    );
    return rows;
  }

  async getFailedAttemptsForSession(sessionId, limit = 100) {
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_attempts
       WHERE session_id = $1 AND outcome = 'FAILED'
       ORDER BY attempted_at DESC
       LIMIT $2`,
      [sessionId, limit]
    );
    return rows;
  }

  async getAuditLogsForSession(sessionId) {
    const { rows } = await this.db.query(
      `SELECT * FROM attendance_audit_logs
       WHERE session_id = $1
       ORDER BY changed_at DESC`,
      [sessionId]
    );
    return rows;
  }

  async overrideAttendanceWithAudit({ sessionId, studentId, facultyId, newStatus, reason }) {
    return this.db.withTransaction(async client => {
      const existing = await client.query(
        `SELECT status FROM attendance_records WHERE session_id = $1 AND student_id = $2 FOR UPDATE`,
        [sessionId, studentId]
      );
      const previousStatus = existing.rows[0]?.status || 'ABSENT';

      const upsertResult = await client.query(
        `INSERT INTO attendance_records (session_id, student_id, status, similarity_score, marked_by, marked_at)
         VALUES ($1, $2, $3, NULL, 'FACULTY', NOW())
         ON CONFLICT (session_id, student_id) DO UPDATE
         SET status = EXCLUDED.status,
             marked_by = 'FACULTY',
             marked_at = NOW()
         RETURNING *`,
        [sessionId, studentId, newStatus]
      );

      const auditResult = await client.query(
        `INSERT INTO attendance_audit_logs (session_id, student_id, faculty_id, previous_status, new_status, reason, changed_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         RETURNING *`,
        [sessionId, studentId, facultyId, previousStatus, newStatus, reason]
      );

      return {
        record: upsertResult.rows[0],
        auditLog: auditResult.rows[0],
      };
    });
  }

  async resetFaceEnrollmentWithAudit({ studentId, facultyId, reason, isDemo = false }) {
    return this.db.withTransaction(async client => {
      const table = isDemo ? 'demo_face_embeddings' : 'face_embeddings';
      const delRes = await client.query(
        `DELETE FROM ${table} WHERE user_id = $1`,
        [studentId]
      );
      const hadEmbedding = delRes.rowCount > 0;

      const auditRes = await client.query(
        `INSERT INTO face_enrollment_audit_logs (student_id, faculty_id, action, had_embedding, reason, reset_at)
         VALUES ($1, $2, 'RESET', $3, $4, NOW())
         RETURNING *`,
        [studentId, facultyId, hadEmbedding, reason]
      );

      return {
        studentId,
        faceReset: true,
        hadEmbedding,
        auditLog: auditRes.rows[0],
      };
    });
  }

  async closeExpiredEnrollmentWindows() {
    await this.db.query(
      `UPDATE enrollment_windows
       SET status = 'CLOSED',
           closed_at = COALESCE(closed_at, expires_at)
       WHERE status = 'OPEN' AND expires_at <= NOW()`
    );
  }

  async getOpenEnrollmentWindow() {
    await this.closeExpiredEnrollmentWindows();
    const { rows } = await this.db.query(
      `SELECT * FROM enrollment_windows
       WHERE status = 'OPEN' AND expires_at > NOW()
       ORDER BY opened_at DESC
       LIMIT 1`
    );
    return rows[0] || null;
  }

  async getOpenEnrollmentWindowForSection(section) {
    await this.closeExpiredEnrollmentWindows();
    const { rows } = await this.db.query(
      `SELECT * FROM enrollment_windows
       WHERE section = $1 AND status = 'OPEN' AND expires_at > NOW()
       ORDER BY opened_at DESC
       LIMIT 1`,
      [String(section)]
    );
    return rows[0] || null;
  }

  async openEnrollmentWindow({ section, facultyId, durationMinutes = 15 }) {
    return this.db.withTransaction(async client => {
      await client.query(
        `UPDATE enrollment_windows
         SET status = 'CLOSED',
             closed_at = COALESCE(closed_at, expires_at)
         WHERE status = 'OPEN' AND expires_at <= NOW()`
      );

      const now = new Date();
      const expiresAt = new Date(now.getTime() + durationMinutes * 60 * 1000);

      try {
        const { rows } = await client.query(
          `INSERT INTO enrollment_windows (section, opened_by, duration_minutes, status, opened_at, expires_at)
           VALUES ($1, $2, $3, 'OPEN', $4, $5)
           RETURNING *`,
          [String(section), facultyId, durationMinutes, now, expiresAt]
        );
        return rows[0];
      } catch (err) {
        if (err && err.code === '23505' && String(err.constraint || '').includes('uq_single_open_enrollment_window')) {
          const conflictErr = new Error('Another enrollment window is currently open. Close it before opening a new section.');
          conflictErr.status = 409;
          conflictErr.code = 'ENROLLMENT_WINDOW_ACTIVE';
          throw conflictErr;
        }
        throw err;
      }
    });
  }

  async closeEnrollmentWindowById(windowId, facultyId) {
    const { rows } = await this.db.query(
      `UPDATE enrollment_windows
       SET status = 'CLOSED',
           closed_by = COALESCE(closed_by, $2),
           closed_at = COALESCE(closed_at, NOW())
       WHERE id = $1
       RETURNING *`,
      [windowId, facultyId]
    );
    return rows[0] || null;
  }

  async listRecentEnrollmentWindows(limit = 15) {
    await this.closeExpiredEnrollmentWindows();
    const safeLimit = Math.min(Math.max(Number(limit) || 15, 1), 50);
    const { rows } = await this.db.query(
      `SELECT * FROM enrollment_windows
       ORDER BY opened_at DESC
       LIMIT $1`,
      [safeLimit]
    );
    return rows;
  }
}

module.exports = { AttendanceRepository };
