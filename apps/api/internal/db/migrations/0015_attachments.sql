-- +goose Up
-- Attachments (P6). A row ties an attachment id (chosen by the client, referred to in the note's text
-- as att:<id>) to a note and to a content-addressed blob (sha256 of the bytes, stored outside the
-- database). A recovered copy gets rows of its own for the same ids and blobs. Purge deletes the
-- rows; blobs no row points at are swept from storage.
CREATE TABLE attachments (
    note_id     uuid NOT NULL REFERENCES notes (id),
    id          uuid NOT NULL,
    uploaded_by uuid NOT NULL REFERENCES users (id),
    kind        text NOT NULL CHECK (kind IN ('image', 'file')),
    mime        text NOT NULL CHECK (length(mime) BETWEEN 1 AND 100),
    name        text NOT NULL DEFAULT '' CHECK (char_length(name) <= 200),
    size        bigint NOT NULL CHECK (size > 0 AND size <= 26214400),
    sha256      bytea NOT NULL CHECK (length(sha256) = 32),
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (note_id, id)
);
CREATE INDEX attachments_uploader_idx ON attachments (uploaded_by);
CREATE INDEX attachments_sha_idx ON attachments (sha256);
