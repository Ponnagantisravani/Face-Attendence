-- 003_student_sections_and_onetime_pin.sql
-- Adds student section and one-time first-login PIN support (roll number login)

ALTER TABLE users
    ALTER COLUMN password_hash DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS section VARCHAR(32),
    ADD COLUMN IF NOT EXISTS pin_hash TEXT,
    ADD COLUMN IF NOT EXISTS pin_used_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_section ON users (section)
    WHERE section IS NOT NULL;
