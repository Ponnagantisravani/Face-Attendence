-- attendance-test initial schema (PostgreSQL / Neon)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users (accessed behind UserProvider interface; no public sign-up)
CREATE TABLE IF NOT EXISTS users (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    roll_number       VARCHAR(32) UNIQUE NOT NULL,
    email             VARCHAR(255) UNIQUE NOT NULL,
    full_name         VARCHAR(120) NOT NULL,
    password_hash     TEXT NOT NULL,
    role              VARCHAR(20) NOT NULL CHECK (role IN ('student', 'coordinator', 'faculty')),
    consent_given_at  TIMESTAMPTZ,
    fcm_token         TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Subjects & Enrollments
CREATE TABLE IF NOT EXISTS subjects (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code              VARCHAR(20) UNIQUE NOT NULL,
    name              VARCHAR(120) NOT NULL,
    is_lab            BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS subject_enrollments (
    subject_id        UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (subject_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_enrollments_user ON subject_enrollments (user_id);

-- 3. Encrypted Face Embeddings (AES-256-GCM; NO photos ever stored)
CREATE TABLE IF NOT EXISTS face_embeddings (
    user_id               UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    embedding_ciphertext  BYTEA NOT NULL,
    iv                    BYTEA NOT NULL,
    auth_tag              BYTEA NOT NULL,
    key_version           SMALLINT NOT NULL DEFAULT 1,
    model_version         VARCHAR(32) NOT NULL DEFAULT 'mobilefacenet-v1',
    enrolled_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Attendance Sessions
CREATE TABLE IF NOT EXISTS attendance_sessions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    subject_id        UUID NOT NULL REFERENCES subjects(id),
    coordinator_id    UUID NOT NULL REFERENCES users(id),
    session_type      VARCHAR(10) NOT NULL CHECK (session_type IN ('LECTURE', 'LAB')),
    duration_minutes  SMALLINT NOT NULL CHECK (duration_minutes IN (60, 180)),
    room_code_uuid    UUID UNIQUE NOT NULL,
    code_expires_at   TIMESTAMPTZ NOT NULL,
    started_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ends_at           TIMESTAMPTZ NOT NULL,
    status            VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_active_code
    ON attendance_sessions (room_code_uuid)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_sessions_started_at
    ON attendance_sessions (started_at DESC);

-- 5. Official Attendance Marks (strictly ONE mark per student per session)
CREATE TABLE IF NOT EXISTS attendance_records (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id        UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status            VARCHAR(16) NOT NULL CHECK (status IN ('PRESENT', 'ABSENT')),
    similarity_score  REAL,
    marked_by         VARCHAR(16) NOT NULL CHECK (marked_by IN ('SYSTEM', 'FACULTY')),
    marked_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_one_mark_per_student_session UNIQUE (session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_records_session_status
    ON attendance_records (session_id, status);

-- 6. Attendance Attempts Log (audit trail for failed & successful verification attempts)
CREATE TABLE IF NOT EXISTS attendance_attempts (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id        UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    outcome           VARCHAR(16) NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILED')),
    failure_reason    VARCHAR(40),
    similarity_score  REAL,
    attempted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attempts_session_outcome
    ON attendance_attempts (session_id, outcome, attempted_at DESC);

-- 7. Faculty Override Audit Log (immutable)
CREATE TABLE IF NOT EXISTS attendance_audit_logs (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id        UUID NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    student_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    faculty_id        UUID NOT NULL REFERENCES users(id),
    previous_status   VARCHAR(16) NOT NULL,
    new_status        VARCHAR(16) NOT NULL,
    reason            TEXT NOT NULL,
    changed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_session
    ON attendance_audit_logs (session_id, changed_at DESC);
