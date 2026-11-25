-- +goose Up
-- Sub-pages (Notion-style nesting) are a fifth kind of a person's own items. The item id is the
-- child note's id and its data names the parent note, so the nesting follows the person between
-- their devices without touching the notes themselves.
ALTER TABLE user_items DROP CONSTRAINT user_items_kind_check;
ALTER TABLE user_items ADD CONSTRAINT user_items_kind_check
    CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page'));
