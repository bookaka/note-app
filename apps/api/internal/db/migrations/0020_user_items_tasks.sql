-- +goose Up
-- Tasks (P14) are a fourth kind of a person's own items: things to do with a day, a time range, a
-- reminder, a repeat, a list and a priority, optionally pointing at a checklist item of a note.
ALTER TABLE user_items DROP CONSTRAINT user_items_kind_check;
ALTER TABLE user_items ADD CONSTRAINT user_items_kind_check
    CHECK (kind IN ('reminder', 'pin', 'template', 'task'));
