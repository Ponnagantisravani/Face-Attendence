const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../config/db');

/**
 * Single User Lookup Interface for the attendance system.
 *
 * When merging `attendance-test` into your college portal later, implement
 * these exact methods against your portal's user/enrollment directory and pass
 * the adapter into the auth and attendance modules.
 */
class PostgresUserProvider {
  constructor(database = db) {
    this.db = database;
  }

  async findByIdentifier(identifier) {
    const normalized = String(identifier || '').trim();
    const { rows } = await this.db.query(
      `SELECT id, roll_number, email, full_name, section, password_hash, pin_hash, pin_used_at,
              role, roles, consent_given_at, fcm_token, bound_device_id, device_bound_at,
              must_change_password, password_changed_at
       FROM users
       WHERE LOWER(email) = LOWER($1) OR LOWER(roll_number) = LOWER($1)
       LIMIT 1`,
      [normalized]
    );
    return rows[0] || null;
  }

  async findById(userId) {
    const { rows } = await this.db.query(
      `SELECT id, roll_number, email, full_name, section, password_hash, pin_hash, pin_used_at,
              role, roles, consent_given_at, fcm_token, bound_device_id, device_bound_at,
              must_change_password, password_changed_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId]
    );
    return rows[0] || null;
  }

  async findManyByIds(userIds) {
    if (!userIds || userIds.length === 0) return [];
    const { rows } = await this.db.query(
      `SELECT id, roll_number, email, full_name, role, roles
       FROM users
       WHERE id = ANY($1::uuid[])`,
      [userIds]
    );
    return rows;
  }

  async recordConsent(userId) {
    const { rows } = await this.db.query(
      `UPDATE users
       SET consent_given_at = COALESCE(consent_given_at, NOW())
       WHERE id = $1
       RETURNING id, consent_given_at`,
      [userId]
    );
    return rows[0] || null;
  }

  async updateFcmToken(userId, fcmToken) {
    await this.db.query(
      `UPDATE users SET fcm_token = $2 WHERE id = $1`,
      [userId, fcmToken]
    );
  }

  /**
   * Atomically binds a student/coordinator account to a device if unbound.
   * Returns { boundDeviceId, newlyBound }.
   */
  async bindDeviceIfUnbound(userId, deviceId) {
    const { rows } = await this.db.query(
      `UPDATE users
       SET bound_device_id = COALESCE(bound_device_id, $2),
           device_bound_at = COALESCE(device_bound_at, NOW())
       WHERE id = $1
       RETURNING bound_device_id, device_bound_at`,
      [userId, deviceId]
    );
    const row = rows[0];
    return {
      boundDeviceId: row?.bound_device_id || null,
      deviceBoundAt: row?.device_bound_at || null,
    };
  }

  /**
   * Atomically consumes a student's one-time PIN and binds their device on first login.
   */
  async consumeOneTimePinAndBindDevice(userId, deviceId) {
    const { rows } = await this.db.query(
      `UPDATE users
       SET pin_hash = NULL,
           pin_used_at = NOW(),
           bound_device_id = COALESCE(bound_device_id, $2),
           device_bound_at = COALESCE(device_bound_at, NOW())
       WHERE id = $1
       RETURNING bound_device_id, device_bound_at, pin_used_at`,
      [userId, deviceId]
    );
    const row = rows[0];
    return {
      boundDeviceId: row?.bound_device_id || null,
      deviceBoundAt: row?.device_bound_at || null,
      pinUsedAt: row?.pin_used_at || null,
    };
  }

  /**
   * Faculty-only reset of a student's bound device, with immutable audit log.
   * For PIN-based students, issues a fresh one-time 6-digit PIN for re-binding.
   */
  async resetDeviceBinding({ studentId, facultyId, reason }) {
    return this.db.withTransaction(async client => {
      const existing = await client.query(
        `SELECT id, roll_number, full_name, role, password_hash, bound_device_id
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [studentId]
      );
      const student = existing.rows[0];
      if (!student) return null;

      let newOneTimePin = null;
      if (!student.password_hash) {
        newOneTimePin = String(crypto.randomInt(100000, 1000000));
        const newPinHash = await bcrypt.hash(newOneTimePin, 10);
        await client.query(
          `UPDATE users
           SET bound_device_id = NULL, device_bound_at = NULL, pin_hash = $2, pin_used_at = NULL
           WHERE id = $1`,
          [studentId, newPinHash]
        );
      } else {
        await client.query(
          `UPDATE users
           SET bound_device_id = NULL, device_bound_at = NULL
           WHERE id = $1`,
          [studentId]
        );
      }

      const audit = await client.query(
        `INSERT INTO device_binding_audit_logs (student_id, faculty_id, previous_device_id, reason, reset_at)
         VALUES ($1, $2, $3, $4, NOW())
         RETURNING *`,
        [studentId, facultyId, student.bound_device_id, reason]
      );

      return {
        studentId: student.id,
        rollNumber: student.roll_number,
        previousDeviceId: student.bound_device_id,
        ...(newOneTimePin ? { newOneTimePin } : {}),
        auditLog: audit.rows[0],
      };
    });
  }

  async updateUserPassword(userId, passwordHash) {
    const { rows } = await this.db.query(
      `UPDATE users
       SET password_hash = $2,
           pin_hash = NULL,
           pin_used_at = NULL,
           must_change_password = FALSE,
           password_changed_at = NOW()
       WHERE id = $1
       RETURNING id, must_change_password, password_changed_at`,
      [userId, passwordHash]
    );
    return rows[0] || null;
  }

  async resetUserPasswordWithAudit({ studentId, facultyId, reason, commonPasswordHash }) {
    return this.db.withTransaction(async client => {
      const existing = await client.query(
        `SELECT id, roll_number, full_name, role, roles
         FROM users
         WHERE id = $1
         FOR UPDATE`,
        [studentId]
      );
      const student = existing.rows[0];
      if (!student) return null;

      await client.query(
        `UPDATE users
         SET password_hash = $2,
             pin_hash = NULL,
             pin_used_at = NULL,
             must_change_password = FALSE,
             password_changed_at = NULL
         WHERE id = $1`,
        [studentId, commonPasswordHash]
      );

      const audit = await client.query(
        `INSERT INTO password_reset_audit_logs (student_id, faculty_id, reason, reset_at)
         VALUES ($1, $2, $3, NOW())
         RETURNING *`,
        [studentId, facultyId, reason]
      );

      return {
        studentId: student.id,
        rollNumber: student.roll_number,
        passwordReset: true,
        mustChangePassword: false,
        auditLog: audit.rows[0],
      };
    });
  }

  async listStudentsForFaculty({ section, search, limit = 100, includeDemo = false } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 400);
    const conditions = [
      `(u.role IN ('student', 'coordinator') OR u.roles && ARRAY['student', 'coordinator']::text[])`,
    ];
    const params = [];

    if (!includeDemo) {
      conditions.push(`u.section IS DISTINCT FROM 'DEMO'`);
    }
    if (section) {
      params.push(String(section));
      conditions.push(`u.section = $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      conditions.push(`(u.full_name ILIKE $${params.length} OR u.roll_number ILIKE $${params.length})`);
    }
    params.push(safeLimit);

    const { rows } = await this.db.query(
      `SELECT u.id, u.roll_number, u.full_name, u.section, u.role, u.roles,
              u.bound_device_id IS NOT NULL AS device_bound,
              u.must_change_password,
              (fe.user_id IS NOT NULL OR dfe.user_id IS NOT NULL) AS face_enrolled
       FROM users u
       LEFT JOIN face_embeddings fe ON fe.user_id = u.id
       LEFT JOIN demo_face_embeddings dfe ON dfe.user_id = u.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY u.section ASC NULLS LAST, u.roll_number ASC
       LIMIT $${params.length}`,
      params
    );

    return rows.map(r => ({
      id: r.id,
      rollNumber: r.roll_number,
      fullName: r.full_name,
      section: r.section,
      role: r.role,
      roles: r.roles || [r.role],
      deviceBound: Boolean(r.device_bound),
      faceEnrolled: Boolean(r.face_enrolled),
      mustChangePassword: Boolean(r.must_change_password),
    }));
  }

  async listSubjects() {
    const { rows } = await this.db.query(
      `SELECT id, code, name, is_lab
       FROM subjects
       ORDER BY code ASC`
    );
    return rows;
  }

  async findSubjectById(subjectId) {
    const { rows } = await this.db.query(
      `SELECT id, code, name, is_lab
       FROM subjects
       WHERE id = $1
       LIMIT 1`,
      [subjectId]
    );
    return rows[0] || null;
  }

  async isStudentEnrolled(subjectId, studentId) {
    const { rows } = await this.db.query(
      `SELECT 1
       FROM subject_enrollments
       WHERE subject_id = $1 AND user_id = $2
       LIMIT 1`,
      [subjectId, studentId]
    );
    return rows.length > 0;
  }

  async listEnrolledStudents(subjectId, section = null) {
    if (section) {
      const { rows } = await this.db.query(
        `SELECT u.id, u.roll_number, u.email, u.full_name, u.section, u.role, u.roles
         FROM subject_enrollments se
         JOIN users u ON u.id = se.user_id
         WHERE se.subject_id = $1
           AND u.section = $2
           AND (u.role IN ('student', 'coordinator') OR u.roles && ARRAY['student', 'coordinator']::text[])
         ORDER BY u.roll_number ASC`,
        [subjectId, String(section)]
      );
      return rows;
    }

    const { rows } = await this.db.query(
      `SELECT u.id, u.roll_number, u.email, u.full_name, u.section, u.role, u.roles
       FROM subject_enrollments se
       JOIN users u ON u.id = se.user_id
       WHERE se.subject_id = $1
         AND (u.role IN ('student', 'coordinator') OR u.roles && ARRAY['student', 'coordinator']::text[])
       ORDER BY u.section ASC NULLS LAST, u.roll_number ASC`,
      [subjectId]
    );
    return rows;
  }

  async getFcmTokensForSubject(subjectId, section = null) {
    if (section) {
      const { rows } = await this.db.query(
        `SELECT u.fcm_token
         FROM subject_enrollments se
         JOIN users u ON u.id = se.user_id
         WHERE se.subject_id = $1
           AND u.section = $2
           AND u.fcm_token IS NOT NULL
           AND u.fcm_token <> ''`,
        [subjectId, String(section)]
      );
      return rows.map(r => r.fcm_token);
    }

    const { rows } = await this.db.query(
      `SELECT u.fcm_token
       FROM subject_enrollments se
       JOIN users u ON u.id = se.user_id
       WHERE se.subject_id = $1
         AND u.fcm_token IS NOT NULL
         AND u.fcm_token <> ''`,
      [subjectId]
    );
    return rows.map(r => r.fcm_token);
  }
}

module.exports = { PostgresUserProvider };
