package db

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrInjected is the failure a test asks for with FailStatement.
var ErrInjected = errors.New("db: injected failure")

type faultKey struct{}

// FailStatement returns a context under which every InTx transaction fails its n-th statement
// (counting from 1, after InTx's own settings) with ErrInjected, as a crash between two statements
// would. Tests use it to show that each multi-row write is all or nothing; production code never
// sets it.
func FailStatement(ctx context.Context, n int) context.Context {
	return context.WithValue(ctx, faultKey{}, n)
}

func faultFrom(ctx context.Context) int {
	n, _ := ctx.Value(faultKey{}).(int)
	return n
}

// faultTx is a transaction whose n-th statement fails.
type faultTx struct {
	pgx.Tx
	failAt int
	count  int
}

func (f *faultTx) hit() bool {
	f.count++
	return f.count == f.failAt
}

func (f *faultTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if f.hit() {
		return pgconn.CommandTag{}, ErrInjected
	}
	return f.Tx.Exec(ctx, sql, args...)
}

func (f *faultTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	if f.hit() {
		return nil, ErrInjected
	}
	return f.Tx.Query(ctx, sql, args...)
}

func (f *faultTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	if f.hit() {
		return errRow{}
	}
	return f.Tx.QueryRow(ctx, sql, args...)
}

type errRow struct{}

func (errRow) Scan(...any) error { return ErrInjected }
