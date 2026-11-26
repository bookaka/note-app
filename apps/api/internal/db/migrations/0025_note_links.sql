-- +goose Up
-- A link anyone can read a note through (read only). One link per note; making a new one after
-- turning it off gives a new address, and deleting the note takes its link with it.
CREATE TABLE note_links (
    note_id    uuid        PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
    token      text        NOT NULL UNIQUE CHECK (length(token) BETWEEN 20 AND 64),
    created_by uuid        NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now()
);
