-- +goose Up
-- Per-note shares (P4). A share is valid only while the note's owner and the recipient are both
-- members of team_id (BR16); the permission module checks that on every access and every
-- membership end deletes the affected rows. Revoking deletes the row: the change feed keeps the
-- history ('revoked' rows), and a re-share is a fresh row.
CREATE TABLE shares (
    note_id      uuid NOT NULL REFERENCES notes (id),
    recipient_id uuid NOT NULL REFERENCES users (id),
    team_id      uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    shared_by    uuid NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (note_id, recipient_id)
);
CREATE INDEX shares_recipient_idx ON shares (recipient_id);
CREATE INDEX shares_team_idx ON shares (team_id);

-- A recipient's devices learn that their access ended through a 'revoked' row.
ALTER TABLE change_log DROP CONSTRAINT change_log_kind_check;
ALTER TABLE change_log ADD CONSTRAINT change_log_kind_check
    CHECK (kind IN ('upsert', 'tombstone', 'purged', 'notice', 'revoked'));
