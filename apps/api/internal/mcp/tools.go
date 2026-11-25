package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"note/api/internal/oauth"
)

type tool struct {
	Name        string         `json:"name"`
	Title       string         `json:"title"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
	scope       string
	run         func(ctx context.Context, b Backend, user string, args json.RawMessage) (string, error)
}

func obj(required []string, props map[string]any) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
func num(desc string) map[string]any { return map[string]any{"type": "integer", "description": desc} }
func boolean(desc string) map[string]any {
	return map[string]any{"type": "boolean", "description": desc}
}

const markdownHelp = "Markdown. Supported: headings, paragraphs, **bold**, *italic*, `code`, ~~strike~~, [links](url), bullet and numbered lists, checklists (- [ ] / - [x]), > quotes, fenced code, tables, --- dividers, callouts (> [!NOTE], > [!TIP], > [!WARNING], > [!CAUTION]) and toggles (<details><summary>Title</summary> … </details>)."

var (
	readOnly = map[string]any{"readOnlyHint": true, "destructiveHint": false, "openWorldHint": false}
	additive = map[string]any{"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false}
	changing = map[string]any{"readOnlyHint": false, "destructiveHint": true, "openWorldHint": false}
)

// MaxMarkdown is the longest Markdown text one call takes.
const MaxMarkdown = 200_000

func decode(raw json.RawMessage, into any) error {
	if len(raw) == 0 {
		raw = []byte("{}")
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(into); err != nil {
		return InvalidError{"The arguments do not match the tool's schema."}
	}
	return nil
}

func clamp(n, def, max int) int {
	if n <= 0 {
		return def
	}
	if n > max {
		return max
	}
	return n
}

func cleanMarkdown(s string) (string, error) {
	if !utf8.ValidString(s) {
		return "", InvalidError{"The text is not valid UTF-8."}
	}
	if len(s) > MaxMarkdown {
		return "", ErrTooLarge
	}
	return s, nil
}

func fmtNote(n NoteInfo) string {
	b := &strings.Builder{}
	fmt.Fprintf(b, "- %s  (id: %s, updated %s", orUntitled(n.Title), n.ID, n.UpdatedAt.UTC().Format("2006-01-02 15:04"))
	if len(n.Tags) > 0 {
		fmt.Fprintf(b, ", tags: %s", strings.Join(n.Tags, ", "))
	}
	if n.Shared {
		b.WriteString(", shared with you")
	}
	b.WriteString(")")
	if n.Snippet != "" {
		fmt.Fprintf(b, "\n  …%s…", n.Snippet)
	}
	return b.String()
}

func orUntitled(t string) string {
	if strings.TrimSpace(t) == "" {
		return "(untitled)"
	}
	return t
}

func fmtTask(t Task) string {
	b := &strings.Builder{}
	mark := "[ ]"
	if t.DoneDay != nil {
		mark = "[x]"
	}
	fmt.Fprintf(b, "- %s %s  (id: %s", mark, t.Title, t.ID)
	if t.Day != nil {
		fmt.Fprintf(b, ", day %s", *t.Day)
	}
	if t.Start != nil {
		fmt.Fprintf(b, ", %s", clock(*t.Start))
		if t.End != nil {
			fmt.Fprintf(b, "-%s", clock(*t.End))
		}
	}
	if t.Remind != nil {
		fmt.Fprintf(b, ", remind %d min before", *t.Remind)
	}
	if t.Repeat != "" && t.Repeat != "none" {
		fmt.Fprintf(b, ", repeats %s", t.Repeat)
	}
	if t.List != "" {
		fmt.Fprintf(b, ", list %s", t.List)
	}
	if t.Priority {
		b.WriteString(", flagged")
	}
	b.WriteString(")")
	return b.String()
}

func clock(min int) string { return fmt.Sprintf("%02d:%02d", min/60, min%60) }

func today(arg string) (string, error) {
	if arg == "" {
		return time.Now().UTC().Format("2006-01-02"), nil
	}
	if _, err := time.Parse("2006-01-02", arg); err != nil {
		return "", InvalidError{"today must look like 2026-11-25."}
	}
	return arg, nil
}

func tools() []tool {
	return []tool{
		{
			Name: "search_notes", Title: "Search notes", scope: oauth.ScopeNotesRead, Annotations: readOnly,
			Description: "Find notes whose title, tags or text contain the words. Returns ids to use with read_note.",
			InputSchema: obj([]string{"query"}, map[string]any{"query": str("Words to look for."), "limit": num("At most this many results (1-25, default 10).")}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					Query string `json:"query"`
					Limit int    `json:"limit"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				if strings.TrimSpace(a.Query) == "" || len(a.Query) > 200 {
					return "", InvalidError{"query must be 1 to 200 characters."}
				}
				found, err := b.SearchNotes(ctx, user, a.Query, clamp(a.Limit, 10, 25))
				if err != nil {
					return "", err
				}
				if len(found) == 0 {
					return "No note matches.", nil
				}
				lines := make([]string, len(found))
				for i, n := range found {
					lines[i] = fmtNote(n)
				}
				return strings.Join(lines, "\n"), nil
			},
		},
		{
			Name: "list_notes", Title: "List notes", scope: oauth.ScopeNotesRead, Annotations: readOnly,
			Description: "List the person's notes (title, id, last change). Pass the returned cursor to get the next page.",
			InputSchema: obj(nil, map[string]any{"limit": num("Page size (1-50, default 20)."), "cursor": str("The cursor of the previous page.")}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					Limit  int    `json:"limit"`
					Cursor string `json:"cursor"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				notes, next, err := b.ListNotes(ctx, user, clamp(a.Limit, 20, 50), a.Cursor)
				if err != nil {
					return "", err
				}
				if len(notes) == 0 {
					return "No notes.", nil
				}
				lines := make([]string, len(notes))
				for i, n := range notes {
					lines[i] = fmtNote(n)
				}
				out := strings.Join(lines, "\n")
				if next != "" {
					out += "\n\nMore notes: call list_notes with cursor \"" + next + "\"."
				}
				return out, nil
			},
		},
		{
			Name: "read_note", Title: "Read a note", scope: oauth.ScopeNotesRead, Annotations: readOnly,
			Description: "Read one note: its title, headings and full text as Markdown.",
			InputSchema: obj([]string{"id"}, map[string]any{"id": str("The note's id.")}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID string `json:"id"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				n, err := b.ReadNote(ctx, user, a.ID)
				if err != nil {
					return "", err
				}
				head := fmt.Sprintf("Title: %s\nID: %s\nUpdated: %s\nVersion: %d", orUntitled(n.Title), n.ID, n.UpdatedAt.UTC().Format(time.RFC3339), n.Version)
				if len(n.Tags) > 0 {
					head += "\nTags: " + strings.Join(n.Tags, ", ")
				}
				return head + "\n\n---\n\n" + n.Markdown, nil
			},
		},
		{
			Name: "create_note", Title: "Create a note", scope: oauth.ScopeNotesWrite, Annotations: additive,
			Description: "Create a new note from Markdown, for example the result of research. " + markdownHelp,
			InputSchema: obj([]string{"title", "markdown"}, map[string]any{
				"title": str("The note's title (up to 500 characters)."), "markdown": str("The body."),
				"folder_id": str("Put the note in this folder (optional)."),
				"tags":      map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Tags (optional, up to 50)."},
			}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					Title    string   `json:"title"`
					Markdown string   `json:"markdown"`
					FolderID *string  `json:"folder_id"`
					Tags     []string `json:"tags"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				md, err := cleanMarkdown(a.Markdown)
				if err != nil {
					return "", err
				}
				n, err := b.CreateNote(ctx, user, NewNote{Title: a.Title, Markdown: md, FolderID: a.FolderID, Tags: a.Tags})
				if err != nil {
					return "", err
				}
				return "Created note " + orUntitled(n.Title) + " (id: " + n.ID + ").", nil
			},
		},
		{
			Name: "append_to_note", Title: "Add to the end of a note", scope: oauth.ScopeNotesWrite, Annotations: additive,
			Description: "Add Markdown at the end of an existing note. Nothing already in the note is changed. " + markdownHelp,
			InputSchema: obj([]string{"id", "markdown"}, map[string]any{"id": str("The note's id."), "markdown": str("What to add.")}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID       string `json:"id"`
					Markdown string `json:"markdown"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				md, err := cleanMarkdown(a.Markdown)
				if err != nil {
					return "", err
				}
				if err := b.AppendToNote(ctx, user, a.ID, md); err != nil {
					return "", err
				}
				return "Added to the end of the note.", nil
			},
		},
		{
			Name: "replace_section", Title: "Replace a section of a note", scope: oauth.ScopeNotesWrite, Annotations: changing,
			Description: "Replace everything under a heading (up to the next heading of the same or a higher level) with new Markdown. The heading itself stays. Read the note first to see its headings. " + markdownHelp,
			InputSchema: obj([]string{"id", "heading", "markdown"}, map[string]any{
				"id": str("The note's id."), "heading": str("The heading's text, without the # signs. Case is ignored."), "markdown": str("The new content of the section."),
			}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID       string `json:"id"`
					Heading  string `json:"heading"`
					Markdown string `json:"markdown"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				md, err := cleanMarkdown(a.Markdown)
				if err != nil {
					return "", err
				}
				if strings.TrimSpace(a.Heading) == "" || len(a.Heading) > 500 {
					return "", InvalidError{"heading must be 1 to 500 characters."}
				}
				if err := b.ReplaceSection(ctx, user, a.ID, a.Heading, md); err != nil {
					return "", err
				}
				return "Replaced the section \"" + strings.TrimSpace(a.Heading) + "\".", nil
			},
		},
		{
			Name: "update_note", Title: "Rename or tag a note", scope: oauth.ScopeNotesWrite, Annotations: changing,
			Description: "Change a note's title or tags. The body is not touched.",
			InputSchema: obj([]string{"id"}, map[string]any{
				"id": str("The note's id."), "title": str("New title."),
				"tags": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "The full new list of tags."},
			}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID    string    `json:"id"`
					Title *string   `json:"title"`
					Tags  *[]string `json:"tags"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				if a.Title == nil && a.Tags == nil {
					return "", InvalidError{"Give a title or tags."}
				}
				if err := b.UpdateNote(ctx, user, a.ID, a.Title, a.Tags); err != nil {
					return "", err
				}
				return "Updated the note.", nil
			},
		},
		{
			Name: "trash_note", Title: "Move a note to the trash", scope: oauth.ScopeNotesWrite, Annotations: changing,
			Description: "Move a note to the trash. The person can restore it from the app for a while; this does not delete it for good.",
			InputSchema: obj([]string{"id"}, map[string]any{"id": str("The note's id.")}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID string `json:"id"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				if err := b.TrashNote(ctx, user, a.ID); err != nil {
					return "", err
				}
				return "Moved the note to the trash.", nil
			},
		},
		{
			Name: "list_tasks", Title: "List tasks", scope: oauth.ScopeTasksRead, Annotations: readOnly,
			Description: "List the person's tasks. filter: open (not done, default), today, upcoming, done or all.",
			InputSchema: obj(nil, map[string]any{
				"filter": map[string]any{"type": "string", "enum": []string{"open", "today", "upcoming", "done", "all"}},
				"today":  str("The person's current date as YYYY-MM-DD (default: today in UTC)."), "limit": num("At most this many (1-100, default 50)."),
			}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					Filter string `json:"filter"`
					Today  string `json:"today"`
					Limit  int    `json:"limit"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				if a.Filter == "" {
					a.Filter = "open"
				}
				day, err := today(a.Today)
				if err != nil {
					return "", err
				}
				tasks, err := b.ListTasks(ctx, user, a.Filter, day, clamp(a.Limit, 50, 100))
				if err != nil {
					return "", err
				}
				if len(tasks) == 0 {
					return "No tasks.", nil
				}
				lines := make([]string, len(tasks))
				for i, t := range tasks {
					lines[i] = fmtTask(t)
				}
				return strings.Join(lines, "\n"), nil
			},
		},
		{
			Name: "create_task", Title: "Create a task", scope: oauth.ScopeTasksWrite, Annotations: additive,
			Description: "Create a task. A time needs a day. Times are minutes since midnight (9:30 = 570). repeat: none, daily, weekdays, weekly or monthly.",
			InputSchema: obj([]string{"title"}, taskProps(false)),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				in, err := taskArgs(raw, false)
				if err != nil {
					return "", err
				}
				t, err := b.CreateTask(ctx, user, in)
				if err != nil {
					return "", err
				}
				return "Created task:\n" + fmtTask(t), nil
			},
		},
		{
			Name: "update_task", Title: "Change a task", scope: oauth.ScopeTasksWrite, Annotations: changing,
			Description: "Change fields of a task; fields you leave out stay as they are. clear_day removes its day (and so its time).",
			InputSchema: obj([]string{"id"}, taskProps(true)),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var id struct {
					ID string `json:"id"`
				}
				_ = json.Unmarshal(raw, &id)
				in, err := taskArgs(raw, true)
				if err != nil {
					return "", err
				}
				t, err := b.UpdateTask(ctx, user, id.ID, in)
				if err != nil {
					return "", err
				}
				return "Updated task:\n" + fmtTask(t), nil
			},
		},
		{
			Name: "complete_task", Title: "Mark a task done", scope: oauth.ScopeTasksWrite, Annotations: changing,
			Description: "Mark a task done, or open again with done=false.",
			InputSchema: obj([]string{"id"}, map[string]any{
				"id": str("The task's id."), "done": boolean("true (default) to mark done, false to open it again."),
				"today": str("The person's current date as YYYY-MM-DD (default: today in UTC)."),
			}),
			run: func(ctx context.Context, b Backend, user string, raw json.RawMessage) (string, error) {
				var a struct {
					ID    string `json:"id"`
					Done  *bool  `json:"done"`
					Today string `json:"today"`
				}
				if err := decode(raw, &a); err != nil {
					return "", err
				}
				day, err := today(a.Today)
				if err != nil {
					return "", err
				}
				done := a.Done == nil || *a.Done
				t, err := b.CompleteTask(ctx, user, a.ID, done, day)
				if err != nil {
					return "", err
				}
				return "Task now:\n" + fmtTask(t), nil
			},
		},
	}
}

func taskProps(update bool) map[string]any {
	p := map[string]any{
		"title": str("What to do (up to 300 characters)."), "day": str("The day, YYYY-MM-DD."),
		"start": num("Start time, minutes since midnight (0-1439)."), "end": num("End time, after the start."),
		"remind": num("Remind this many minutes before the start (needs a start)."),
		"repeat": map[string]any{"type": "string", "enum": []string{"none", "daily", "weekdays", "weekly", "monthly"}},
		"list":   str("A list name such as Work (up to 60 characters)."), "priority": boolean("Flag the task."),
		"note_id": str("The id of a note this task belongs to."),
	}
	if update {
		p["id"] = str("The task's id.")
		p["clear_day"] = boolean("Remove the task's day.")
	}
	return p
}

func taskArgs(raw json.RawMessage, update bool) (TaskInput, error) {
	var a struct {
		ID       *string `json:"id"`
		Title    *string `json:"title"`
		Day      *string `json:"day"`
		ClearDay bool    `json:"clear_day"`
		Start    *int    `json:"start"`
		End      *int    `json:"end"`
		Remind   *int    `json:"remind"`
		Repeat   *string `json:"repeat"`
		List     *string `json:"list"`
		Priority *bool   `json:"priority"`
		NoteID   *string `json:"note_id"`
	}
	if err := decode(raw, &a); err != nil {
		return TaskInput{}, err
	}
	if !update && (a.Title == nil || strings.TrimSpace(*a.Title) == "") {
		return TaskInput{}, InvalidError{"title is required."}
	}
	if !update && (a.ID != nil || a.ClearDay) {
		return TaskInput{}, InvalidError{"id and clear_day are only for update_task."}
	}
	if update && (a.ID == nil || *a.ID == "") {
		return TaskInput{}, InvalidError{"id is required."}
	}
	return TaskInput{Title: a.Title, Day: a.Day, ClearDay: a.ClearDay, Start: a.Start, End: a.End, Remind: a.Remind,
		Repeat: a.Repeat, List: a.List, Priority: a.Priority, NoteID: a.NoteID}, nil
}

// failure turns a Backend error into text for the agent.
func failure(err error) string {
	var inv InvalidError
	switch {
	case errors.Is(err, ErrNotFound):
		return "Not found: there is no such note or task for this person."
	case errors.Is(err, ErrSectionNotFound):
		return "No heading with that text. Call read_note to see the note's headings."
	case errors.Is(err, ErrTooLarge):
		return "Too large: the text or the note is over the size limit."
	case errors.As(err, &inv):
		return "Invalid: " + inv.Message
	}
	return ""
}
