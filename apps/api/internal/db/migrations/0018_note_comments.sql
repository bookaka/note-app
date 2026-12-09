-- +goose Up
-- Comments on notes (P11). Anyone who can read a note may comment; the author or the note's owner
-- may remove a comment (its text is cleared, the row stays so replies keep their place). Purging a
-- note removes its comments (they hold text). Mentions become 'mentioned' notices.
CREATE TABLE note_comments (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    note_id    uuid NOT NULL REFERENCES notes (id),
    author_id  uuid REFERENCES users (id) ON DELETE SET NULL,
    body       text CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CHECK ((deleted_at IS NULL) = (body IS NOT NULL))
);
CREATE INDEX note_comments_note_idx ON note_comments (note_id, created_at, id);

