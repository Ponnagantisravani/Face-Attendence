-- 004_face_reset_audit.sql
-- Immutable audit log when faculty resets a student's face enrollment

CREATE TABLE IF NOT EXISTS face_enrollment_audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    faculty_id      UUID NOT NULL REFERENCES users(id),
    action          VARCHAR(24) NOT NULL DEFAULT 'RESET',
    had_embedding   BOOLEAN NOT NULL DEFAULT FALSE,
    reason          TEXT NOT NULL,
    reset_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_face_audit_student
    ON face_enrollment_audit_logs (student_id, reset_at DESC);
