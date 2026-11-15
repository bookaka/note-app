-- +goose Up
-- In-app notices (no push). A notice is for one user; its payload holds ids and short codes only,
-- never note text. A purge removes the notices about the purged note.
CREATE TABLE notices (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind ~ '^[a-z_]{1,64}$'),
    note_id    uuid,
    payload    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 2048),
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at    timestamptz
);
CREATE INDEX notices_user_idx ON notices (user_id, created_at, id);
CREATE INDEX notices_note_id_idx ON notices (note_id) WHERE note_id IS NOT NULL;
