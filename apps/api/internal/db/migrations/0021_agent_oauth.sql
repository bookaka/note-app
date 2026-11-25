-- +goose Up
-- Sign-in for AI agents (OAuth 2.1 / OpenID Connect, used by the MCP endpoint). A person lets an
-- agent (Claude, Cursor, …) work on their notes: the agent registers itself as a client, the person
-- signs in and agrees on a consent page, and the agent gets a short-lived access token and a
-- rotating refresh token. A grant is one such agreement; revoking it ends the agent's access at once.
-- Codes, requests and refresh tokens are stored as SHA-256 hashes only; nothing here is a secret in
-- clear. Rows go with the account (ON DELETE CASCADE).

-- Clients registered by agents themselves (RFC 7591). They are public clients: no secret; every
-- authorization uses PKCE.
CREATE TABLE oauth_clients (
    id            text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{16,64}$'),
    name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
    created_at    timestamptz NOT NULL DEFAULT now()
);

-- An authorization request waiting for the person to sign in and decide (about ten minutes).
CREATE TABLE oauth_requests (
    id_hash        bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
    client_id      text NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
    redirect_uri   text NOT NULL,
    scope          text[] NOT NULL,
    state          text,
    code_challenge text NOT NULL,
    nonce          text,
    resource       text,
    user_id        uuid REFERENCES users (id) ON DELETE CASCADE,
    expires_at     timestamptz NOT NULL
);
CREATE INDEX oauth_requests_expires_idx ON oauth_requests (expires_at);

-- An authorization code: single use, about a minute.
CREATE TABLE oauth_codes (
    code_hash      bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32),
    client_id      text NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
    user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    redirect_uri   text NOT NULL,
    scope          text[] NOT NULL,
    code_challenge text NOT NULL,
    nonce          text,
    resource       text,
    expires_at     timestamptz NOT NULL
);
CREATE INDEX oauth_codes_expires_idx ON oauth_codes (expires_at);

-- What a person agreed to: one agent, one set of scopes.
CREATE TABLE oauth_grants (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_id          text NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
    scope              text[] NOT NULL,
    refresh_hash       bytea NOT NULL UNIQUE CHECK (octet_length(refresh_hash) = 32),
    prev_refresh_hash  bytea CHECK (prev_refresh_hash IS NULL OR octet_length(prev_refresh_hash) = 32),
    rotated_at         timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    last_used_at       timestamptz,
    refresh_expires_at timestamptz NOT NULL,
    revoked_at         timestamptz
);
CREATE INDEX oauth_grants_user_idx ON oauth_grants (user_id) WHERE revoked_at IS NULL;
CREATE INDEX oauth_grants_prev_idx ON oauth_grants (prev_refresh_hash);
