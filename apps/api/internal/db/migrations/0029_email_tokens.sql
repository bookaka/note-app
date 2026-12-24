-- +goose Up
-- One-time links sent by email: to create an account (the address is proven first) and to choose a
-- new password. Only the SHA-256 of a link's secret is stored, so a copy of the database opens
-- nothing. A sign-up link belongs to an address, a reset link to an account.
CREATE TABLE email_tokens (
    token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
    purpose    text        NOT NULL CHECK (purpose IN ('sign_up', 'reset')),
    email      citext      NOT NULL CHECK (length(email) <= 320),
    user_id    uuid        REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK ((purpose = 'reset') = (user_id IS NOT NULL))
);
CREATE INDEX email_tokens_expires_at ON email_tokens (expires_at);
CREATE INDEX email_tokens_email ON email_tokens (email, purpose);
