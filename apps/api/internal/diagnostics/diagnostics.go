// Package diagnostics keeps the error reports people send from the app's Settings. A report is the
// text the app wrote for them to copy (versions, counts, the last errors with emails and tokens
// taken out). The server keeps the last few per person and shows them to the operator.
package diagnostics

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrInvalid means the report is empty, too long or has a bad field.
var ErrInvalid = errors.New("diagnostics: invalid report")

// Limits.
const (
	MaxReportRunes = 20000
	MaxAppRunes    = 64
	KeepPerUser    = 10
)

// Report is what a person sent.
type Report struct {
	App      string
	Platform string // android, ios or web
	Text     string
}

// Stored is a report as the operator sees it.
type Stored struct {
	ID        int64
	Email     string
	App       string
	Platform  string
	Text      string
	CreatedAt time.Time
}

// Validate checks a report's fields.
func Validate(r Report) error {
	switch r.Platform {
	case "android", "ios", "web":
	default:
		return ErrInvalid
	}
	text := strings.TrimSpace(r.Text)
	if text == "" || utf8.RuneCountInString(text) > MaxReportRunes {
		return ErrInvalid
	}
	if utf8.RuneCountInString(r.App) > MaxAppRunes {
		return ErrInvalid
	}
	return nil
}

// Service keeps the reports.
type Service struct{ pool *pgxpool.Pool }

// New returns the service.
func New(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

// Save stores a report and drops the person's oldest ones beyond KeepPerUser.
func (s *Service) Save(ctx context.Context, userID string, r Report) error {
	if err := Validate(r); err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx,
		`INSERT INTO diagnostic_reports (user_id, app, platform, report) VALUES ($1::uuid, $2, $3, $4)`,
		userID, r.App, r.Platform, strings.TrimSpace(r.Text)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`DELETE FROM diagnostic_reports WHERE user_id = $1::uuid AND id NOT IN (
		   SELECT id FROM diagnostic_reports WHERE user_id = $1::uuid ORDER BY id DESC LIMIT $2)`,
		userID, KeepPerUser); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Recent lists the newest reports of everyone, newest first (the operator's view).
func (s *Service) Recent(ctx context.Context, limit int) ([]Stored, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT d.id, u.email, d.app, d.platform, d.report, d.created_at
		   FROM diagnostic_reports d JOIN users u ON u.id = d.user_id
		  ORDER BY d.id DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Stored
	for rows.Next() {
		var r Stored
		if err := rows.Scan(&r.ID, &r.Email, &r.App, &r.Platform, &r.Text, &r.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
