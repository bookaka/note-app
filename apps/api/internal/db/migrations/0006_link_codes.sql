-- +goose Up
-- A Google link flow no longer links at the callback. The callback stores what Google proved
-- (subject and email) in a one-time code of kind 'link'; only the signed-in session that started the
-- flow, holding the PKCE verifier, can complete the link.
ALTER TABLE login_codes
    ADD COLUMN kind    text NOT NULL DEFAULT 'login' CHECK (kind IN ('login', 'link')),
    ADD COLUMN subject text CHECK (subject IS NULL OR length(subject) BETWEEN 1 AND 255),
    ADD COLUMN email   citext,
    ADD CONSTRAINT login_codes_link_needs_subject CHECK (kind = 'login' OR subject IS NOT NULL);
