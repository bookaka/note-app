// Package apperr holds small error values shared by packages that must not import each other.
package apperr

import "errors"

// ErrNoSession means a bearer token is unknown, expired or revoked. Any other error from a
// session lookup is an infrastructure failure and must not be reported to the client as
// "sign in again".
var ErrNoSession = errors.New("no such session")
