-- +goose Up
-- Asking your notes (recall): every live note is cut into passages, and each passage gets a vector
-- (made by the embedding service on this machine, never by a third party) and a search vector for
-- words. A question is answered from the passages found, so the cost of a question does not grow
-- with the number of notes.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() is not immutable, so it cannot be used in a generated column or an index directly. This
-- wrapper pins the dictionary, which is the usual way to do it. It lets "tien thue nha" find
-- "tiền thuê nhà".
-- +goose StatementBegin
CREATE FUNCTION recall_unaccent(text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
-- +goose StatementEnd

-- What was indexed for each note. A note is indexed again when its version moved, or when the model
-- changed (a vector from another model is not comparable).
CREATE TABLE note_index (
    note_id         uuid PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
    indexed_version bigint NOT NULL CHECK (indexed_version >= 1),
    model           text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    chunks          integer NOT NULL CHECK (chunks >= 0),
    indexed_at      timestamptz NOT NULL DEFAULT now()
);

-- The passages. 384 is the size of multilingual-e5-small; another size needs a new migration (and
-- everything indexed again).
CREATE TABLE note_chunks (
    id        bigserial PRIMARY KEY,
    note_id   uuid NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
    seq       integer NOT NULL CHECK (seq >= 0),
    title     text NOT NULL DEFAULT '' CHECK (length(title) <= 500),
    heading   text NOT NULL DEFAULT '' CHECK (length(heading) <= 500),
    content   text NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
    embedding vector(384) NOT NULL,
    tsv       tsvector GENERATED ALWAYS AS (
                  to_tsvector('simple', recall_unaccent(title || ' ' || heading || ' ' || content))) STORED,
    UNIQUE (note_id, seq)
);
CREATE INDEX note_chunks_embedding_idx ON note_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX note_chunks_tsv_idx ON note_chunks USING gin (tsv);

-- A note in the trash or purged holds no passages (the same promise as for its body: purged notes
-- hold no text). Restoring it makes the indexer read it again, because its index row is gone too.
-- +goose StatementBegin
CREATE FUNCTION note_recall_forget() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM note_chunks WHERE note_id = NEW.id;
    DELETE FROM note_index WHERE note_id = NEW.id;
    RETURN NEW;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER notes_recall_forget AFTER UPDATE OF deleted_at, purged_at ON notes
    FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL)
    EXECUTE FUNCTION note_recall_forget();
