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
	// ErrUnavailable: the feature is turned off on this server.
	ErrUnavailable = errors.New("mcp: unavailable")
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
	ParentID  *string // the note it is a sub-page of, if any
	Pinned    bool
	Icon      string // an emoji the person chose for it, if any
	Color     string
	Shared    bool
	UpdatedAt time.Time
	Snippet   string // a short piece of the text around a match, for search results
}

// NoteContent is a note with its body as Markdown.
type NoteContent struct {
	NoteInfo
	SubPages []NoteInfo // the notes nested under it
	Markdown string
	Headings []string
	Version  int64
}

// NewNote is a note to create.
type NewNote struct {
	Title    string
	Markdown string
	FolderID *string
	// ParentID makes the note a sub-page of that note (in the parent's folder unless FolderID is set).
	ParentID *string
	Tags     []string
}

// Folder is one of the person's folders.
type Folder struct {
	ID       string
	Name     string
	ParentID *string
	Icon     string
	Color    string
}

// NoteFilter narrows list_notes. Empty fields do not filter.
type NoteFilter struct {
	Tag      string
	FolderID *string // with NoFolder false: notes in this folder
	NoFolder bool    // notes in no folder
	ParentID *string // sub-pages of this note
}

// NotePatch changes a note's title, tags or pin; nil fields stay.
type NotePatch struct {
	Title  *string
	Tags   *[]string
	Pinned *bool
}

// FolderPatch renames or moves a folder; ToTop moves it to the top level.
type FolderPatch struct {
	Name     *string
	ParentID *string
	ToTop    bool
}

// StyleColors are the colors a note or folder can have ("" for none).
var StyleColors = []string{"red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"}

// Step is one step of a task (a small checklist item inside it).
type Step struct {
	ID    string
	Title string
	Done  bool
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
	Steps    []Step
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
	// ParentID makes a new task a step of that task (steps have no day, time or repeat of their own).
	ParentID *string
}

// Backend is what the tools need from the notes service. Every method acts for one person.
type Backend interface {
	SearchNotes(ctx context.Context, user, query string, limit int) ([]NoteInfo, error)
	ListNotes(ctx context.Context, user string, limit int, cursor string, filter NoteFilter) (notes []NoteInfo, next string, err error)
	// SearchByMeaning finds notes by what they are about (words and meaning together). mode is
	// "meaning", or "words" when the meaning index cannot answer; ErrUnavailable when it is off.
	SearchByMeaning(ctx context.Context, user, query string, limit int) (notes []NoteInfo, mode string, err error)
	ReadNote(ctx context.Context, user, id string) (NoteContent, error)
	CreateNote(ctx context.Context, user string, in NewNote) (NoteInfo, error)
	AppendToNote(ctx context.Context, user, id, markdown string) error
	ReplaceSection(ctx context.Context, user, id, heading, markdown string) error
	UpdateNote(ctx context.Context, user, id string, patch NotePatch) error
	// SetStyle gives a note or a folder an emoji icon and/or a color; both empty removes the style.
	SetStyle(ctx context.Context, user, id, icon, color string) error
	TrashNote(ctx context.Context, user, id string) error
	// MoveNote puts a note in a folder; nil takes it out of any folder.
	MoveNote(ctx context.Context, user, id string, folderID *string) error
	// NestNote makes a note a sub-page of another note; nil makes it a top-level page again.
	NestNote(ctx context.Context, user, id string, parentID *string) error

	ListFolders(ctx context.Context, user string) ([]Folder, error)
	CreateFolder(ctx context.Context, user, name string, parentID *string) (Folder, error)
	UpdateFolder(ctx context.Context, user, id string, patch FolderPatch) (Folder, error)

	ListTasks(ctx context.Context, user, filter, today string, limit int) ([]Task, error)
	CreateTask(ctx context.Context, user string, in TaskInput) (Task, error)
	UpdateTask(ctx context.Context, user, id string, in TaskInput) (Task, error)
	CompleteTask(ctx context.Context, user, id string, done bool, today string) (Task, error)
	// DeleteTask removes a task (and its steps) or a step for good.
	DeleteTask(ctx context.Context, user, id string) error
}
