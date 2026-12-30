-- 008: Enrollment windows (one section at a time, auto-close 15m),
-- mandatory personal password change after enrollment, and password reset audit log.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;

-- Faculty accounts must never be forced through the common student enrollment flow
UPDATE users
SET must_change_password = FALSE,
    password_changed_at = COALESCE(password_changed_at, NOW())
WHERE role = 'faculty' OR 'faculty' = ANY(roles);

CREATE TABLE IF NOT EXISTS enrollment_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section TEXT NOT NULL,
  opened_by UUID NOT NULL REFERENCES users(id),
  closed_by UUID REFERENCES users(id),
  duration_minutes INTEGER NOT NULL DEFAULT 15,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ
);

-- Strictly ONE enrollment window open across all sections at any time
CREATE UNIQUE INDEX IF NOT EXISTS uq_single_open_enrollment_window
  ON enrollment_windows ((1))
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_enrollment_windows_section_status
  ON enrollment_windows (section, status, expires_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES users(id),
  faculty_id UUID NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_audit_student
  ON password_reset_audit_logs (student_id, reset_at DESC);
