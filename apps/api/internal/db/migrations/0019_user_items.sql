-- +goose Up
-- A person's own items, synced between their devices (P12): reminders, pinned notes and note
-- templates. Each write takes the next number of user_items_seq, so a device asks "what changed
-- after N"; a removal stays as a row without data (deleted) so other devices learn of it. Writes
-- of one person are serialized (advisory lock), so numbers become visible in order. The rows hold
-- no note text except the person's own templates; they go with the account.
CREATE SEQUENCE user_items_seq;
CREATE TABLE user_items (
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind IN ('reminder', 'pin', 'template')),
    id         uuid NOT NULL,
    data       jsonb CHECK (data IS NULL OR (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 98304)),
    deleted    boolean NOT NULL DEFAULT false,
    seq        bigint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, kind, id),
    CHECK (deleted = (data IS NULL))
);
CREATE INDEX user_items_seq_idx ON user_items (user_id, seq);
