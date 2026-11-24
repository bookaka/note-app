-- +goose Up
-- Teams, memberships, invitations and the operator's account limit (P3b).

-- One row of server-wide settings the operator changes at run time (api admin account-limit).
-- Accepting an invitation locks this row, so checking the account limit and creating the account
-- happen in one step and concurrent accepts cannot pass the limit.
CREATE TABLE server_settings (
    id            smallint PRIMARY KEY CHECK (id = 1),
    account_limit integer NOT NULL DEFAULT 10 CHECK (account_limit >= 1)
);
INSERT INTO server_settings (id) VALUES (1);

-- A team. created_by counts toward its creator's limit of 3 teams for as long as the team exists,
-- even after ownership moved on; it is never shown to clients.
CREATE TABLE teams (
    id         uuid PRIMARY KEY,
    name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    created_by uuid NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teams_created_by_idx ON teams (created_by);

-- A membership. A team always keeps at least one owner (BR17); the service enforces it under a
-- lock on the team row, because a CHECK cannot see other rows.
CREATE TABLE team_members (
    team_id   uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    user_id   uuid NOT NULL REFERENCES users (id),
    role      text NOT NULL CHECK (role IN ('owner', 'member')),
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

-- An invitation to one team: single use, expiring, stored as the SHA-256 of its code only.
CREATE TABLE invitations (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    created_by uuid NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    used_by    uuid REFERENCES users (id),
    revoked_at timestamptz,
    CHECK (expires_at > created_at),
    CHECK ((used_at IS NULL) = (used_by IS NULL)),
    CHECK (used_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX invitations_team_pending_idx ON invitations (team_id)
    WHERE used_at IS NULL AND revoked_at IS NULL;
