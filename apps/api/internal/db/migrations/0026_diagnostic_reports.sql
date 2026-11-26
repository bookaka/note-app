-- +goose Up
-- Error reports a person chose to send from Settings > Diagnostics (nothing is sent by itself). Only
-- the last few of each person are kept; the operator reads them with `api admin diagnostics`.
CREATE TABLE diagnostic_reports (
    id         bigserial   PRIMARY KEY,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    app        text        NOT NULL CHECK (length(app) <= 64),
    platform   text        NOT NULL CHECK (length(platform) <= 16),
    report     text        NOT NULL CHECK (length(report) BETWEEN 1 AND 20000),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX diagnostic_reports_user ON diagnostic_reports (user_id, id DESC);
