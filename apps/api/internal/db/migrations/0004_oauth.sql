-- +goose Up
-- Linked sign-in identities (Google). An account has at most one identity per provider, and one
-- provider identity belongs to at most one account. Provider tokens are never stored.
CREATE TABLE oauth_identities (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider      text NOT NULL CHECK (provider IN ('google')),
    subject       text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
    email_at_link citext NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, subject),
    UNIQUE (user_id, provider)
);

-- One row per pending Google flow, found by the SHA-256 of its state. Rows are deleted when used.
CREATE TABLE oauth_flows (
    state_hash      bytea PRIMARY KEY,
    nonce_hash      bytea NOT NULL,
    server_verifier text NOT NULL,
    app_challenge   text NOT NULL,
    redirect_uri    text NOT NULL,
    link_user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
    expires_at      timestamptz NOT NULL
);
CREATE INDEX oauth_flows_expires_at_idx ON oauth_flows (expires_at);

-- One-time login codes handed to the app after a successful Google sign-in.
CREATE TABLE login_codes (
    code_hash     bytea PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    app_challenge text NOT NULL,
    expires_at    timestamptz NOT NULL
);
CREATE INDEX login_codes_expires_at_idx ON login_codes (expires_at);
