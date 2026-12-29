-- 006_demo_face_embeddings.sql
-- Separate table for development-only browser webcam demo embeddings (128-d).
-- Kept completely isolated from production mobile face_embeddings (192-d) and wiped by delete-demo-data.

CREATE TABLE IF NOT EXISTS demo_face_embeddings (
    user_id               UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    embedding_ciphertext  BYTEA NOT NULL,
    iv                    BYTEA NOT NULL,
    auth_tag              BYTEA NOT NULL,
    embedding_dim         SMALLINT NOT NULL DEFAULT 128,
    key_version           SMALLINT NOT NULL DEFAULT 1,
    model_version         VARCHAR(48) NOT NULL DEFAULT 'browser-faceapi-128d',
    enrolled_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
