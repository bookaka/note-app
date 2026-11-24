-- +goose Up
-- AI answers (P8): consent per user and notice version, and per-day usage for the caps.
CREATE TABLE ai_consents (
    user_id      uuid PRIMARY KEY REFERENCES users (id),
    version      integer NOT NULL CHECK (version >= 1),
    consented_at timestamptz NOT NULL DEFAULT now()
);

-- One row per user and UTC day. A request takes its slot with one INSERT ... ON CONFLICT DO UPDATE
-- ... WHERE requests < cap, so concurrent requests cannot pass the cap.
CREATE TABLE ai_usage (
    user_id       uuid NOT NULL REFERENCES users (id),
    day           date NOT NULL,
    requests      integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
    input_tokens  bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    PRIMARY KEY (user_id, day)
);
