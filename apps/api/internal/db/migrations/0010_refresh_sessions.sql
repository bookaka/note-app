-- +goose Up
-- P3a sessions: 15-minute JWT access tokens plus rotating refresh tokens. A session is found by
-- SHA-256 of its current refresh token (refresh_hash), of the one it replaced (prev_refresh_hash:
-- the 30 s grace) or of any older one (refresh_retired: reuse ends the session). No refresh token
-- is stored in clear: the token of rotation n is derived from a server key, refresh_salt and n.
ALTER TABLE sessions
    ADD COLUMN refresh_hash       bytea UNIQUE,
    ADD COLUMN prev_refresh_hash  bytea,
    ADD COLUMN rotation           int NOT NULL DEFAULT 0,
    ADD COLUMN refresh_salt       bytea,
    ADD COLUMN rotated_at         timestamptz,
    ADD COLUMN refresh_expires_at timestamptz,
    ADD COLUMN hard_expires_at    timestamptz;
ALTER TABLE sessions ADD CONSTRAINT sessions_refresh_salt_len
    CHECK (refresh_salt IS NULL OR length(refresh_salt) = 16);
ALTER TABLE sessions ADD CONSTRAINT sessions_rotation_not_negative CHECK (rotation >= 0);
CREATE INDEX sessions_prev_refresh_hash_idx ON sessions (prev_refresh_hash);
-- Every retired refresh token, by hash: one used again (other than the immediately previous one
-- within its 30 s grace) ends its session, however many rotations ago it was retired.
CREATE TABLE refresh_retired (
    hash       bytea PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    retired_at timestamptz NOT NULL
);
CREATE INDEX refresh_retired_session_id_idx ON refresh_retired (session_id);
-- New sessions have no opaque token.
ALTER TABLE sessions ALTER COLUMN token_hash DROP NOT NULL;
-- Opaque ns_ tokens stop working: every existing session ends (users sign in again once).
UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;
