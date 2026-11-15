-- +goose Up
-- The note body: an append-only log of Yjs (version 1) updates, stored byte for byte as the client
-- sent them, plus at most one compacted snapshot per note. The snapshot replaces every update with
-- id <= upto_update_id; compaction writes it and deletes exactly those rows in one transaction.
-- Every change to these tables happens under the note's advisory lock and row lock (see the
-- permission module), so a reader that holds the row FOR SHARE sees one consistent state.
CREATE TABLE yjs_updates (
    id         bigserial PRIMARY KEY,
    note_id    uuid NOT NULL REFERENCES notes (id),
    data       bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 4194304),
    client_ref text CHECK (client_ref IS NULL OR length(client_ref) BETWEEN 1 AND 64),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX yjs_updates_note_id_idx ON yjs_updates (note_id, id);

CREATE TABLE yjs_snapshots (
    note_id        uuid PRIMARY KEY REFERENCES notes (id),
    data           bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 16777216),
    upto_update_id bigint NOT NULL CHECK (upto_update_id >= 0),
    bytes          integer NOT NULL CHECK (bytes = octet_length(data)),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
