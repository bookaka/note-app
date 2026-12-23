-- +goose Up
-- The days a repeating task was completed are a seventh kind of a person's own items. A task keeps
-- only the last day it was done, so its history needs a row per day: one item for each task and day
-- (not one list per task) means two devices that were offline on different days never overwrite
-- each other's ticks.
ALTER TABLE user_items DROP CONSTRAINT user_items_kind_check;
ALTER TABLE user_items ADD CONSTRAINT user_items_kind_check
    CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page', 'style', 'done'));
