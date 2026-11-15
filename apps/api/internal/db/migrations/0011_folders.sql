-- +goose Up
-- Folders become records of their own. The old notes.folder text column stays (applied migrations are
-- not edited) and is always empty from now on; notes point at a folder by id instead.
CREATE TABLE folders (
    id           uuid PRIMARY KEY,
    owner_id     uuid NOT NULL REFERENCES users (id),
    parent_id    uuid REFERENCES folders (id),
    name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
    version      bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    deleted_at   timestamptz,
    purge_after  timestamptz,
    purged_at    timestamptz,
    -- The top folder of the trashed branch this row was deleted with (no foreign key: the log and
    -- the trash outlive purged rows).
    deleted_with uuid,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK (parent_id IS NULL OR parent_id <> id),
    CHECK ((deleted_at IS NULL) = (purge_after IS NULL)),
    CHECK (purged_at IS NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX folders_owner_idx ON folders (owner_id);
CREATE INDEX folders_parent_idx ON folders (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX folders_purge_after_idx ON folders (purge_after) WHERE purged_at IS NULL AND deleted_at IS NOT NULL;

ALTER TABLE notes
    ADD COLUMN folder_id uuid REFERENCES folders (id),
    ADD COLUMN deleted_with uuid;
CREATE INDEX notes_folder_idx ON notes (folder_id) WHERE folder_id IS NOT NULL;

-- Folder rows share the one change log (and its counter and ordering trigger). A folder row names
-- its folder in folder_id and has no note_id; exactly one of the two ids is set, matching entity.
-- Existing rows become entity = 'note'. note_version holds the folder's version for a folder row.
ALTER TABLE change_log
    ADD COLUMN entity text NOT NULL DEFAULT 'note' CHECK (entity IN ('note', 'folder')),
    ADD COLUMN folder_id uuid,
    ALTER COLUMN note_id DROP NOT NULL,
    ADD CONSTRAINT change_log_entity_ids CHECK (
        (entity = 'note') = (note_id IS NOT NULL) AND (entity = 'folder') = (folder_id IS NOT NULL));
