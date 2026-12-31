package recall

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

// Search limits.
const (
	MaxQueryChars   = 500
	DefaultNotes    = 8
	MaxNotes        = 20
	PassagesPerNote = 3
	candidatePool   = 60 // passages taken from each of the two searches before they are merged
	snippetChars    = 400
	rrfK            = 60 // reciprocal rank fusion: a passage's score is the sum of 1/(rrfK + rank) over the searches
	maxQueryTerms   = 12
)

// ErrInvalid means the question is empty or too long.
var ErrInvalid = errors.New("recall: invalid question")

// Query is a question and what to look in.
type Query struct {
	Text string
	From *time.Time // only notes changed at or after this
	To   *time.Time // only notes changed before this
	Tag  string     // only notes with this tag
	// Limit is the most notes returned (DefaultNotes when 0).
	Limit int
	// Full returns each passage whole instead of a short snippet: for an answer written from the
	// passages, which must not be cut in the middle of a sentence.
	Full bool
	// Recent returns the most recently changed notes (in the date range, if any) instead of the ones
	// that match Text best: for "my latest note" or "what did I write yesterday", which name no subject.
	Recent bool
}

// Passage is a part of a note that matched.
type Passage struct {
	Seq     int    `json:"seq"`
	Heading string `json:"heading"`
	Text    string `json:"text"`
}

// Hit is a note with the passages of it that matched best.
type Hit struct {
	NoteID    string    `json:"note_id"`
	Title     string    `json:"title"`
	Tags      []string  `json:"tags"`
	UpdatedAt time.Time `json:"updated_at"`
	Score     float64   `json:"score"`
	// Similarity is the cosine similarity of the closest passage to the question, 0 to 1. The e5
	// models give most text a value above 0.7, so use it to compare hits with each other, not as a
	// pass mark. It is 0 when the search used words only.
	Similarity float64   `json:"similarity"`
	Passages   []Passage `json:"passages"`
}

// Result is the answer to a Query.
type Result struct {
	Hits []Hit `json:"hits"`
	// Mode is "meaning" (words and meaning together) or "words" (the embedding service did not
	// answer, so only words were used).
	Mode string `json:"mode"`
}

// Searcher answers questions from the passages.
type Searcher struct {
	pool *pgxpool.Pool
	emb  Embedder
}

// NewSearcher returns the searcher.
func NewSearcher(pool *pgxpool.Pool, emb Embedder) *Searcher { return &Searcher{pool: pool, emb: emb} }

// Search finds the notes that best answer q among those the caller can read: their own and the
// ones validly shared with them, never the ones in the trash. It uses the meaning of the question
// and its words together (reciprocal rank fusion), and words alone when the embedding service is down.
func (s *Searcher) Search(ctx context.Context, scope permission.Scope, q Query) (Result, error) {
	if !scope.Valid() {
		return Result{}, permission.ErrForbiddenOrMissing
	}
	text := strings.TrimSpace(q.Text)
	if text == "" || utf8.RuneCountInString(text) > MaxQueryChars {
		return Result{}, ErrInvalid
	}
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultNotes
	}
	limit = min(limit, MaxNotes)

	if q.Recent {
		return s.recent(ctx, scope, q, limit)
	}
	res := Result{Mode: "meaning", Hits: []Hit{}}
	var vec *string
	if vs, err := s.emb.Embed(ctx, ForQuestion, []string{text}); err == nil && len(vs) == 1 {
		lit := vectorLiteral(vs[0])
		vec = &lit
	} else if err != nil && !errors.Is(err, ErrUnavailable) {
		return Result{}, err
	} else {
		res.Mode = "words"
	}
	terms := queryTerms(text)
	var tag *string
	if t := strings.TrimSpace(q.Tag); t != "" {
		tag = &t
	}

	var rows []row
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		// With a filter on the owner and on dates the index may return fewer than asked for; the
		// iterative scan keeps looking until the pool is full (pgvector 0.8). strict_order keeps the
		// order exact.
		if _, err := tx.Exec(ctx, `SET LOCAL hnsw.iterative_scan = strict_order`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SET LOCAL hnsw.ef_search = 100`); err != nil {
			return err
		}
		r, err := tx.Query(ctx, searchSQL, scope.Actor(), vec, nullIfEmpty(strings.Join(terms, " | ")), q.From, q.To, tag, candidatePool)
		if err != nil {
			return err
		}
		defer r.Close()
		for r.Next() {
			var x row
			if err := r.Scan(&x.noteID, &x.title, &x.tags, &x.updatedAt, &x.seq, &x.heading, &x.content, &x.score, &x.sim); err != nil {
				return err
			}
			rows = append(rows, x)
		}
		return r.Err()
	})
	if err != nil {
		return Result{}, err
	}
	res.Hits = group(rows, limit, q.Full)
	return res, nil
}

// recent returns the notes changed last, newest first, each with its first passages.
func (s *Searcher) recent(ctx context.Context, scope permission.Scope, q Query, limit int) (Result, error) {
	var rows []row
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		r, err := tx.Query(ctx, recentSQL, scope.Actor(), q.From, q.To, limit)
		if err != nil {
			return err
		}
		defer r.Close()
		for r.Next() {
			var x row
			if err := r.Scan(&x.noteID, &x.title, &x.tags, &x.updatedAt, &x.seq, &x.heading, &x.content, &x.score, &x.sim); err != nil {
				return err
			}
			rows = append(rows, x)
		}
		return r.Err()
	})
	if err != nil {
		return Result{}, err
	}
	return Result{Mode: "recent", Hits: group(rows, limit, q.Full)}, nil
}

// recentSQL: $1 caller, $2 and $3 the dates, $4 how many notes. The score falls with the rank, so
// group keeps the newest first.
var recentSQL = `
WITH r AS (
    SELECT n.id, row_number() OVER (ORDER BY n.updated_at DESC, n.id) AS rk
    FROM notes n
    WHERE n.deleted_at IS NULL AND ` + notes.AccessibleSQL + `
      AND ($2::timestamptz IS NULL OR n.updated_at >= $2) AND ($3::timestamptz IS NULL OR n.updated_at < $3)
      AND EXISTS (SELECT 1 FROM note_chunks c WHERE c.note_id = n.id)
    ORDER BY n.updated_at DESC, n.id LIMIT $4
)
SELECT c.note_id::text, n.title, n.tags, n.updated_at, c.seq, c.heading, c.content,
       (1.0 / (r.rk * 100 + c.seq + 1))::float8, NULL::float8
FROM r JOIN notes n ON n.id = r.id JOIN note_chunks c ON c.note_id = r.id
ORDER BY r.rk, c.seq`

type row struct {
	noteID, title, heading, content string
	tags                            []string
	updatedAt                       time.Time
	seq                             int
	score                           float64
	sim                             *float64
}

// searchSQL: $1 caller, $2 the question's vector (null = words only), $3 the question's words as a
// tsquery joined by | (null = none), $4 and $5 the dates, $6 the tag, $7 the pool size.
var searchSQL = `
WITH vec AS (
    SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> $2::vector) AS rk, 1 - (c.embedding <=> $2::vector) AS sim
    FROM note_chunks c JOIN notes n ON n.id = c.note_id
    WHERE $2::vector IS NOT NULL AND n.deleted_at IS NULL AND ` + notes.AccessibleSQL + `
      AND ($4::timestamptz IS NULL OR n.updated_at >= $4) AND ($5::timestamptz IS NULL OR n.updated_at < $5)
      AND ($6::text IS NULL OR $6 = ANY(n.tags))
    ORDER BY c.embedding <=> $2::vector LIMIT $7
), kw AS (
    SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.query) DESC, c.id) AS rk
    FROM note_chunks c JOIN notes n ON n.id = c.note_id,
         (SELECT to_tsquery('simple', recall_unaccent($3::text)) AS query) q
    WHERE c.tsv @@ q.query AND n.deleted_at IS NULL AND ` + notes.AccessibleSQL + `
      AND ($4::timestamptz IS NULL OR n.updated_at >= $4) AND ($5::timestamptz IS NULL OR n.updated_at < $5)
      AND ($6::text IS NULL OR $6 = ANY(n.tags))
    ORDER BY ts_rank_cd(c.tsv, q.query) DESC, c.id LIMIT $7
), fused AS (
    SELECT id, sum(1.0 / (` + strconv.Itoa(rrfK) + ` + rk))::float8 AS score, max(sim)::float8 AS sim
    FROM (SELECT id, rk, sim FROM vec UNION ALL SELECT id, rk, NULL::float8 FROM kw) u
    GROUP BY id
)
SELECT c.note_id::text, n.title, n.tags, n.updated_at, c.seq, c.heading, c.content, f.score, f.sim
FROM fused f JOIN note_chunks c ON c.id = f.id JOIN notes n ON n.id = c.note_id
ORDER BY f.score DESC, c.id
LIMIT $7 * 2`

// group puts the passages under their notes, scores a note by its best passages and keeps the top.
func group(rows []row, limit int, full bool) []Hit {
	byNote := map[string]*Hit{}
	var order []string
	for _, x := range rows {
		h, ok := byNote[x.noteID]
		if !ok {
			h = &Hit{NoteID: x.noteID, Title: x.title, Tags: x.tags, UpdatedAt: x.updatedAt, Passages: []Passage{}}
			if h.Tags == nil {
				h.Tags = []string{}
			}
			byNote[x.noteID] = h
			order = append(order, x.noteID)
		}
		if len(h.Passages) < PassagesPerNote {
			h.Score += x.score // rows come best first, so these are the best passages of the note
			text := x.content
			if !full {
				text = snippet(text)
			}
			h.Passages = append(h.Passages, Passage{Seq: x.seq, Heading: x.heading, Text: text})
		}
		if x.sim != nil && *x.sim > h.Similarity {
			h.Similarity = *x.sim
		}
	}
	hits := make([]Hit, 0, len(order))
	for _, id := range order {
		hits = append(hits, *byNote[id])
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].Score > hits[j].Score })
	if len(hits) > limit {
		hits = hits[:limit]
	}
	return hits
}

func snippet(s string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= snippetChars {
		return s
	}
	return strings.TrimSpace(string([]rune(s)[:snippetChars])) + "…"
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// stop words: words of a question that say nothing about the subject. A question such as "hôm nọ
// tôi ghi gì về thuê nhà" is searched as "thuê | nhà".
var stop = func() map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(`
		là và của có không tôi mình em anh chị bạn gì nào đâu sao thế ở về cho với các những một này đó kia
		bữa trước hôm nay nọ hồi lúc khi đã đang sẽ cần muốn được ghi chú note notes lại hỏi xem tìm cái
		thì mà nhưng hay hoặc rồi nữa lắm quá nhé nhỉ ạ ơi vậy sao tuần tháng ngày
		the a an of to in on for and or is are was were be been what which when where who how did do does
		i my me we our you your about it its this that those these with from at by as have has had`) {
		m[w] = true
	}
	return m
}()

// queryTerms returns the words of a question worth searching for: letters and digits only (so
// nothing in it can be read as tsquery syntax), without stop words and one-letter words, each once.
func queryTerms(q string) []string {
	var out []string
	seen := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(q), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if utf8.RuneCountInString(w) < 2 && !isDigits(w) || stop[w] || seen[w] {
			continue
		}
		seen[w] = true
		out = append(out, w)
		if len(out) == maxQueryTerms {
			break
		}
	}
	return out
}

func isDigits(s string) bool {
	for _, r := range s {
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return s != ""
}
