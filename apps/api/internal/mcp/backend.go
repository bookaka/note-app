// Package mcp is the Model Context Protocol endpoint (Streamable HTTP, JSON-RPC 2.0) that lets an
// AI agent read and write a person's notes and tasks. The agent signs in with OAuth (package oauth);
// each call runs as that person through the same permission checks as the app. Notes travel as
// Markdown and are stored as ordinary note edits, so they sync to the person's devices and keep a
// version in the note's history.
package mcp

import (
	"context"
	"errors"
	"time"
)

// Errors a Backend returns; the endpoint turns them into messages the agent can act on.
var (
	// ErrNotFound: no such note or task, or it is not the person's (the two look the same).
	ErrNotFound = errors.New("mcp: not found")
	// ErrSectionNotFound: the note has no heading with that text.
	ErrSectionNotFound = errors.New("mcp: section not found")
	// ErrTooLarge: the text or the note is over the size limit.
	ErrTooLarge = errors.New("mcp: too large")
)

// InvalidError is a request the person's data cannot take; Message is safe to show the agent.
type InvalidError struct{ Message string }

func (e InvalidError) Error() string { return e.Message }

// NoteInfo is a note without its body.
type NoteInfo struct {
	ID        string
	Title     string
	Tags      []string
	FolderID  *string
	Shared    bool
	UpdatedAt time.Time
	Snippet   string // a short piece of the text around a match, for search results
}

// NoteContent is a note with its body as Markdown.
type NoteContent struct {
	NoteInfo
	Markdown string
	Headings []string
	Version  int64
}

// NewNote is a note to create.
type NewNote struct {
	Title    string
	Markdown string
	FolderID *string
	Tags     []string
}

// Task is a task as the agent sees it. Days are "YYYY-MM-DD" and times are minutes since midnight.
type Task struct {
	ID       string
	Title    string
	Day      *string
	Start    *int
	End      *int
	Remind   *int
	Repeat   string
	List     string
	Priority bool
	DoneDay  *string
	NoteID   *string
}

// TaskInput creates or changes a task. For a change only the set fields change.
type TaskInput struct {
	Title    *string
	Day      *string
	ClearDay bool
	Start    *int
	End      *int
	Remind   *int
	Repeat   *string
	List     *string
	Priority *bool
	NoteID   *string
}

// Backend is what the tools need from the notes service. Every method acts for one person.
type Backend interface {
	SearchNotes(ctx context.Context, user, query string, limit int) ([]NoteInfo, error)
	ListNotes(ctx context.Context, user string, limit int, cursor string) (notes []NoteInfo, next string, err error)
	ReadNote(ctx context.Context, user, id string) (NoteContent, error)
	CreateNote(ctx context.Context, user string, in NewNote) (NoteInfo, error)
	AppendToNote(ctx context.Context, user, id, markdown string) error
	ReplaceSection(ctx context.Context, user, id, heading, markdown string) error
	UpdateNote(ctx context.Context, user, id string, title *string, tags *[]string) error
	TrashNote(ctx context.Context, user, id string) error

	ListTasks(ctx context.Context, user, filter, today string, limit int) ([]Task, error)
	CreateTask(ctx context.Context, user string, in TaskInput) (Task, error)
	UpdateTask(ctx context.Context, user, id string, in TaskInput) (Task, error)
	CompleteTask(ctx context.Context, user, id string, done bool, today string) (Task, error)
}
