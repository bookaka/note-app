-- +goose Up
-- Stricter shapes found in review of 0002 (which is never edited once recorded).
ALTER TABLE users ADD CONSTRAINT users_email_shape
    CHECK (email ~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+$');
ALTER TABLE sessions ADD CONSTRAINT sessions_expiry_after_creation CHECK (expires_at > created_at);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
