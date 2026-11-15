-- +goose Up
-- Notes: metadata only. The note body is the Yjs update log (a later migration).
CREATE TABLE notes (
    id                    uuid PRIMARY KEY,
    owner_id              uuid NOT NULL REFERENCES users (id),
    title                 text NOT NULL DEFAULT '' CHECK (length(title) <= 500),
    folder                text NOT NULL DEFAULT '' CHECK (length(folder) <= 200),
    tags                  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 50),
    version               bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    deleted_at            timestamptz,
    purge_after           timestamptz,
    purged_at             timestamptz,
    recovered_from        uuid,
    recovered_key         text,
    compaction_blocked_at timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    CHECK ((deleted_at IS NULL) = (purge_after IS NULL)),
    CHECK (purged_at IS NULL OR deleted_at IS NOT NULL),
    CHECK ((recovered_from IS NULL) = (recovered_key IS NULL))
);
CREATE INDEX notes_owner_idx ON notes (owner_id);
CREATE INDEX notes_purge_after_idx ON notes (purge_after) WHERE purged_at IS NULL AND deleted_at IS NOT NULL;
-- One recovered copy per (deleted note, editor, dedupe key): a retry or a second device does not
-- make a second copy.
CREATE UNIQUE INDEX notes_recovered_unique ON notes (recovered_from, owner_id, recovered_key)
    WHERE recovered_from IS NOT NULL;

-- The change log. seq comes from change_counter, whose row lock is held until commit, so writers
-- are serialized and a sequence number becomes visible in the order it was handed out: a reader
-- that has seen N has seen every smaller number. Rows carry ids and versions, never content.
CREATE TABLE change_counter (
    id    smallint PRIMARY KEY CHECK (id = 1),
    value bigint NOT NULL
);
INSERT INTO change_counter (id, value) VALUES (1, 0);

CREATE TABLE change_log (
    seq              bigint PRIMARY KEY,
    audience_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    note_id          uuid NOT NULL,
    kind             text NOT NULL CHECK (kind IN ('upsert', 'tombstone', 'purged', 'notice')),
    note_version     bigint NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_log_audience_seq_idx ON change_log (audience_user_id, seq);

-- +goose StatementBegin
CREATE FUNCTION change_log_check_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.seq <> (SELECT value FROM change_counter WHERE id = 1) THEN
        RAISE EXCEPTION 'change_log.seq must be the current value of change_counter (use AppendChange)';
    END IF;
    RETURN NEW;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER change_log_seq BEFORE INSERT ON change_log
    FOR EACH ROW EXECUTE FUNCTION change_log_check_seq();
