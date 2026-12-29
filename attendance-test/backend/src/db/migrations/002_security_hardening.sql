-- 002_security_hardening.sql
-- Adds 30s rotating room codes, per-student device binding, and device reset audit log

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS bound_device_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS device_bound_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_bound_device ON users (bound_device_id)
    WHERE bound_device_id IS NOT NULL;

ALTER TABLE attendance_sessions
    ADD COLUMN IF NOT EXISTS room_code_rotation_seconds SMALLINT NOT NULL DEFAULT 30,
    ADD COLUMN IF NOT EXISTS room_code_uuids JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS device_binding_audit_logs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    faculty_id          UUID NOT NULL REFERENCES users(id),
    previous_device_id  VARCHAR(128),
    reason              TEXT NOT NULL,
    reset_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_device_audit_student
    ON device_binding_audit_logs (student_id, reset_at DESC);
