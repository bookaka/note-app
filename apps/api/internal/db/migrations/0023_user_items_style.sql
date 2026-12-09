-- +goose Up
-- A colour and an icon for a note or a folder are a sixth kind of a person's own items: the item id
-- is the note's or the folder's id, and the data holds a colour name and an icon (one emoji), so
-- the look follows the person between their devices without touching the notes or the folders.
ALTER TABLE user_items DROP CONSTRAINT user_items_kind_check;
ALTER TABLE user_items ADD CONSTRAINT user_items_kind_check
    CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page', 'style'));
