-- 005_session_section_and_lock.sql
-- Scopes each attendance session to a section (1-4) and prevents two concurrent active sessions for the same section.

ALTER TABLE attendance_sessions
    ADD COLUMN IF NOT EXISTS section VARCHAR(32) NOT NULL DEFAULT '1';

-- Close any already-expired active sessions before creating the partial unique index
UPDATE attendance_sessions
SET status = 'CLOSED'
WHERE status = 'ACTIVE' AND code_expires_at <= NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_session_per_section
    ON attendance_sessions (section)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_sessions_section_started
    ON attendance_sessions (section, started_at DESC);
