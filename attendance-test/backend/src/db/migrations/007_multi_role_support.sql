-- 007_multi_role_support.sql
-- Adds multi-role array support while preserving primary `role` column compatibility.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS roles TEXT[] NOT NULL DEFAULT '{}'::text[];

UPDATE users
SET roles = CASE
    WHEN role = 'coordinator' THEN ARRAY['student', 'coordinator']
    ELSE ARRAY[role]
END
WHERE cardinality(roles) = 0;
