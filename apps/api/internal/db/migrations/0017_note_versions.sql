-- +goose Up
-- Version history of note bodies (P10). An editing session is the run of updates to a note with no
-- gap of 10 minutes or more; when the next update comes after such a gap, the body as it was at the
-- end of the session is saved as a version, with who edited during it. Purge removes both tables'
-- rows of a note; at most 50 versions are kept per note and none older than 90 days.
CREATE TABLE note_edit_sessions (
    note_id    uuid PRIMARY KEY REFERENCES notes (id),
    started_at timestamptz NOT NULL,
    last_at    timestamptz NOT NULL,
    authors    uuid[] NOT NULL DEFAULT '{}'
);

CREATE TABLE note_versions (
    id         bigserial PRIMARY KEY,
    note_id    uuid NOT NULL REFERENCES notes (id),
    data       bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 16777216),
    bytes      integer NOT NULL CHECK (bytes = octet_length(data)),
    preview    text NOT NULL DEFAULT '' CHECK (char_length(preview) <= 300),
    authors    uuid[] NOT NULL DEFAULT '{}',
    started_at timestamptz NOT NULL,
    ended_at   timestamptz NOT NULL,
    CHECK (ended_at >= started_at)
);
CREATE INDEX note_versions_note_idx ON note_versions (note_id, id DESC);
CREATE INDEX note_versions_age_idx ON note_versions (ended_at);
