-- +goose Up
-- Stored answers to mutating requests that carried an Idempotency-Key, so a replay (a retry after a
-- lost response) returns the same answer and changes nothing. The row is created and completed in
-- the same transaction as the change itself. Rows are dropped after 7 days, and on purge for the
-- note they mention (they hold a copy of the note's metadata).
CREATE TABLE idempotency_keys (
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key          text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{1,64}$'),
    note_id      uuid,
    request_hash bytea NOT NULL,
    status       integer NOT NULL DEFAULT 0,
    response     jsonb,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);
CREATE INDEX idempotency_keys_note_id_idx ON idempotency_keys (note_id) WHERE note_id IS NOT NULL;
