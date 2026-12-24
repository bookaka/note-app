-- +goose Up
-- The phones to wake or notify through a push service. A phone belongs to the session that
-- registered it: when the session ends (signed out here or everywhere, password reset) nothing is
-- sent to it any more. item_seq and notice_at say what the phone was last told about, so a change is
-- announced once, also after a restart or with several servers.
CREATE TABLE push_devices (
    token      text        PRIMARY KEY CHECK (length(token) BETWEEN 10 AND 200),
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    session_id uuid        NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    platform   text        NOT NULL CHECK (platform IN ('android', 'ios')),
    language   text        NOT NULL CHECK (language IN ('en', 'vi')),
    item_seq   bigint      NOT NULL DEFAULT 0,
    woken_at   timestamptz NOT NULL DEFAULT now(),
    notice_at  timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_user ON push_devices (user_id);
CREATE INDEX push_devices_session ON push_devices (session_id);
