-- +goose Up
-- A purged folder keeps its row (so its id can never be used again, like notes) but loses its name.
-- The name check of 0011 required 1 to 200 characters; a purged folder may now have an empty name.
ALTER TABLE folders
    DROP CONSTRAINT folders_name_check,
    ADD CONSTRAINT folders_name_check CHECK (
        char_length(name) BETWEEN 1 AND 200 OR (purged_at IS NOT NULL AND name = ''));
