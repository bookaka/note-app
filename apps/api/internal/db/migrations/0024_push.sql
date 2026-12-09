-- +goose Up
-- Web Push (P13): the browsers a person allowed to be reminded of their tasks, with the time zone
-- to read the tasks' floating times in, and a record of the reminders already sent so one is never
-- sent twice (also with several servers, or after a restart).
CREATE TABLE push_subscriptions (
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    endpoint   text        NOT NULL CHECK (length(endpoint) <= 2048),
    p256dh     text        NOT NULL,
    auth       text        NOT NULL,
    time_zone  text        NOT NULL DEFAULT 'UTC' CHECK (length(time_zone) <= 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, endpoint)
);
CREATE TABLE push_sent (
    user_id uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key     text        NOT NULL CHECK (length(key) <= 100),
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);
CREATE INDEX push_sent_at ON push_sent (sent_at);
