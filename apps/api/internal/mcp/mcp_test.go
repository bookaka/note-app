package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"note/api/internal/audit"
	"note/api/internal/oauth"
)

type fakeAuth struct{ scope []string }

func (f fakeAuth) Verify(_ context.Context, token string) (oauth.Principal, error) {
	if token != "good" {
		return oauth.Principal{}, oauth.ErrInvalidToken
	}
	return oauth.Principal{UserID: "u1", GrantID: "g1", ClientID: "c1", Scope: f.scope}, nil
}

type fakeBackend struct {
	calls   []string
	err     error
	appends []string
}

func (f *fakeBackend) note(name string) NoteInfo {
	f.calls = append(f.calls, name)
	return NoteInfo{ID: "n1", Title: "Plan", UpdatedAt: time.Date(2026, 11, 25, 9, 0, 0, 0, time.UTC), Snippet: "mua sữa"}
}
func (f *fakeBackend) SearchNotes(_ context.Context, _, q string, limit int) ([]NoteInfo, error) {
	return []NoteInfo{f.note("search:" + q)}, f.err
}
func (f *fakeBackend) ListNotes(_ context.Context, _ string, _ int, _ string, filter NoteFilter) ([]NoteInfo, string, error) {
	name := "list"
	if filter.Tag != "" {
		name += ":tag=" + filter.Tag
	}
	if filter.NoFolder {
		name += ":nofolder"
	}
	if filter.FolderID != nil {
		name += ":folder=" + *filter.FolderID
	}
	if filter.ParentID != nil {
		name += ":parent=" + *filter.ParentID
	}
	return []NoteInfo{f.note(name)}, "next1", f.err
}
func (f *fakeBackend) SearchByMeaning(_ context.Context, _, q string, _ int) ([]NoteInfo, string, error) {
	return []NoteInfo{f.note("meaning:" + q)}, "meaning", f.err
}
func (f *fakeBackend) SetStyle(_ context.Context, _, id, icon, color string) error {
	f.calls = append(f.calls, "style:"+id+":"+icon+":"+color)
	return f.err
}
func (f *fakeBackend) UpdateFolder(_ context.Context, _, id string, p FolderPatch) (Folder, error) {
	name := "folder:" + id
	if p.Name != nil {
		name += ":name=" + *p.Name
	}
	if p.ToTop {
		name += ":top"
	}
	f.calls = append(f.calls, name)
	return Folder{ID: id, Name: "AWS"}, f.err
}
func (f *fakeBackend) DeleteTask(_ context.Context, _, id string) error {
	f.calls = append(f.calls, "deletetask:"+id)
	return f.err
}
func (f *fakeBackend) ReadNote(_ context.Context, _, id string) (NoteContent, error) {
	return NoteContent{NoteInfo: f.note("read:" + id), Markdown: "# Plan\n\n- [ ] a\n", Version: 3}, f.err
}
func (f *fakeBackend) CreateNote(_ context.Context, _ string, in NewNote) (NoteInfo, error) {
	return f.note("create:" + in.Title), f.err
}
func (f *fakeBackend) AppendToNote(_ context.Context, _, id, md string) error {
	f.calls = append(f.calls, "append:"+id)
	f.appends = append(f.appends, md)
	return f.err
}
func (f *fakeBackend) ReplaceSection(_ context.Context, _, id, h, md string) error {
	f.calls = append(f.calls, "replace:"+id+":"+h)
	return f.err
}
func (f *fakeBackend) UpdateNote(_ context.Context, _, id string, p NotePatch) error {
	name := "update:" + id
	if p.Pinned != nil && *p.Pinned {
		name += ":pin"
	}
	f.calls = append(f.calls, name)
	return f.err
}
func (f *fakeBackend) TrashNote(_ context.Context, _, id string) error {
	f.calls = append(f.calls, "trash:"+id)
	return f.err
}
func orNone(s *string) string {
	if s == nil {
		return "none"
	}
	return *s
}
func (f *fakeBackend) MoveNote(_ context.Context, _, id string, folder *string) error {
	f.calls = append(f.calls, "move:"+id+":"+orNone(folder))
	return f.err
}
func (f *fakeBackend) NestNote(_ context.Context, _, id string, parent *string) error {
	f.calls = append(f.calls, "nest:"+id+":"+orNone(parent))
	return f.err
}
func (f *fakeBackend) ListFolders(context.Context, string) ([]Folder, error) {
	f.calls = append(f.calls, "folders")
	parent := "f1"
	return []Folder{{ID: "f1", Name: "AWS"}, {ID: "f2", Name: "Compute", ParentID: &parent}}, f.err
}
func (f *fakeBackend) CreateFolder(_ context.Context, _, name string, parent *string) (Folder, error) {
	f.calls = append(f.calls, "mkfolder:"+name+":"+orNone(parent))
	return Folder{ID: "f9", Name: name, ParentID: parent}, f.err
}
func (f *fakeBackend) ListTasks(_ context.Context, _, filter, today string, limit int) ([]Task, error) {
	f.calls = append(f.calls, "tasks:"+filter+":"+today)
	day := "2026-11-25"
	return []Task{{ID: "t1", Title: "Gọi khách", Day: &day, Repeat: "none"}}, f.err
}
func (f *fakeBackend) CreateTask(_ context.Context, _ string, in TaskInput) (Task, error) {
	f.calls = append(f.calls, "createtask:"+*in.Title)
	return Task{ID: "t2", Title: *in.Title, Repeat: "none"}, f.err
}
func (f *fakeBackend) UpdateTask(_ context.Context, _, id string, in TaskInput) (Task, error) {
	f.calls = append(f.calls, "updatetask:"+id)
	return Task{ID: id, Title: "x", Repeat: "none"}, f.err
}
func (f *fakeBackend) CompleteTask(_ context.Context, _, id string, done bool, today string) (Task, error) {
	f.calls = append(f.calls, "complete:"+id)
	return Task{ID: id, Title: "x", Repeat: "none"}, f.err
}

func serve(t *testing.T, scope []string, b Backend) *Handler {
	t.Helper()
	return New(Config{BaseURL: "https://notes.example.test", Version: "test"}, fakeAuth{scope: scope}, b,
		audit.New(io.Discard), slog.New(slog.NewTextHandler(io.Discard, nil)), time.Now)
}

func post(h http.Handler, token, body string, hdr ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/mcp", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

type resp struct {
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
}

func rpc(t *testing.T, h http.Handler, method, params string) resp {
	t.Helper()
	w := post(h, "good", `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`)
	if w.Code != 200 {
		t.Fatalf("%s: %d %s", method, w.Code, w.Body)
	}
	var out resp
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func call(t *testing.T, h http.Handler, tool, args string) (text string, isErr bool) {
	t.Helper()
	r := rpc(t, h, "tools/call", `{"name":"`+tool+`","arguments":`+args+`}`)
	if r.Error != nil {
		t.Fatalf("%s: %v", tool, r.Error)
	}
	var res callResult
	_ = json.Unmarshal(r.Result, &res)
	return res.Content[0].Text, res.IsError
}

var all = []string{"notes:read", "notes:write", "tasks:read", "tasks:write"}

func TestRequiresASignIn(t *testing.T) {
	h := serve(t, all, &fakeBackend{})
	for _, token := range []string{"", "bad"} {
		w := post(h, token, `{"jsonrpc":"2.0","id":1,"method":"ping"}`)
		if w.Code != 401 || !strings.Contains(w.Header().Get("WWW-Authenticate"), `resource_metadata="https://notes.example.test/.well-known/oauth-protected-resource"`) {
			t.Errorf("token %q: %d %q", token, w.Code, w.Header().Get("WWW-Authenticate"))
		}
	}
	if w := post(h, "good", `{}`, "Origin", "https://evil.example.test"); w.Code != 403 {
		t.Errorf("foreign origin: %d", w.Code)
	}
	r := httptest.NewRequest("GET", "/mcp", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 405 {
		t.Errorf("GET: %d", w.Code)
	}
}

func TestHandshakeAndToolList(t *testing.T) {
	h := serve(t, all, &fakeBackend{})
	init := rpc(t, h, "initialize", `{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"x","version":"1"}}`)
	if !strings.Contains(string(init.Result), `"protocolVersion":"2025-03-26"`) || !strings.Contains(string(init.Result), `"tools"`) {
		t.Fatalf("initialize: %s", init.Result)
	}
	if w := post(h, "good", `{"jsonrpc":"2.0","method":"notifications/initialized"}`); w.Code != 202 {
		t.Fatalf("notification: %d", w.Code)
	}
	list := rpc(t, h, "tools/list", `{}`)
	var l struct {
		Tools []struct {
			Name        string         `json:"name"`
			InputSchema map[string]any `json:"inputSchema"`
		} `json:"tools"`
	}
	_ = json.Unmarshal(list.Result, &l)
	if len(l.Tools) != 18 {
		t.Fatalf("%d tools", len(l.Tools))
	}
	for _, tl := range l.Tools {
		if tl.InputSchema["type"] != "object" {
			t.Errorf("%s: no object schema", tl.Name)
		}
	}
	// a read-only grant lists only the reading tools
	ro := serve(t, []string{"notes:read"}, &fakeBackend{})
	list = rpc(t, ro, "tools/list", `{}`)
	_ = json.Unmarshal(list.Result, &l)
	for _, tl := range l.Tools {
		if strings.Contains(tl.Name, "task") {
			t.Errorf("a notes-only grant was offered %s", tl.Name)
		}
	}
	for _, tl := range tools() {
		offered := false
		for _, got := range l.Tools {
			offered = offered || got.Name == tl.Name
		}
		// every tool that is not read-only needs a write scope, and a read-only grant never sees it
		readOnlyTool := tl.Annotations["readOnlyHint"] == true
		if !readOnlyTool && !strings.HasSuffix(tl.scope, ":write") {
			t.Errorf("%s changes data but needs only %s", tl.Name, tl.scope)
		}
		if offered && !readOnlyTool {
			t.Errorf("a read-only grant was offered %s", tl.Name)
		}
	}
	if r := rpc(t, h, "no/such", `{}`); r.Error == nil || r.Error.Code != -32601 {
		t.Errorf("unknown method: %+v", r.Error)
	}
}

func TestToolsReachTheBackend(t *testing.T) {
	b := &fakeBackend{}
	h := serve(t, all, b)
	cases := []struct{ tool, args, contains string }{
		{"search_notes", `{"query":"sữa"}`, "mua sữa"},
		{"list_notes", `{}`, `cursor "next1"`},
		{"list_notes", `{"tag":"#aws-saa","folder_id":""}`, "Plan"},
		{"search_notes", `{"query":"lưu trữ","mode":"meaning"}`, "Plan"},
		{"read_note", `{"id":"n1"}`, "- [ ] a"},
		{"create_note", `{"title":"Nghiên cứu","markdown":"# A\n\ntext"}`, "id: n1"},
		{"append_to_note", `{"id":"n1","markdown":"thêm"}`, "Added"},
		{"replace_section", `{"id":"n1","heading":"Việc","markdown":"mới"}`, "Replaced"},
		{"update_note", `{"id":"n1","title":"Mới"}`, "Updated"},
		{"update_note", `{"id":"n1","pinned":true}`, "Updated"},
		{"trash_note", `{"id":"n1"}`, "trash"},
		{"list_folders", `{}`, "Compute  (id: f2, inside: f1)"},
		{"update_folder", `{"id":"f2","name":" Máy chủ ","parent_id":""}`, "Updated folder"},
		{"set_style", `{"id":"n1","icon":"📘","color":"blue"}`, "📘 blue"},
		{"create_folder", `{"name":" Từ điển AWS ","parent_id":"f1"}`, "id: f9"},
		{"move_note", `{"id":"n1","folder_id":"f9","parent_id":"n2"}`, "moved it to the folder and nested it"},
		{"move_note", `{"id":"n1","folder_id":"","parent_id":""}`, "took it out of its folder and made it a top-level page"},
		{"list_tasks", `{"today":"2026-11-25"}`, "Gọi khách"},
		{"create_task", `{"title":"Họp","day":"2026-11-26","start":540}`, "Họp"},
		{"update_task", `{"id":"t1","priority":true}`, "Updated task"},
		{"complete_task", `{"id":"t1"}`, "Task now"},
		{"delete_task", `{"id":"t1"}`, "Deleted"},
	}
	for _, c := range cases {
		text, isErr := call(t, h, c.tool, c.args)
		if isErr || !strings.Contains(text, c.contains) {
			t.Errorf("%s: %q (error %v)", c.tool, text, isErr)
		}
	}
	want := []string{"search:sữa", "list", "list:tag=aws-saa:nofolder", "meaning:lưu trữ", "read:n1", "create:Nghiên cứu", "append:n1", "replace:n1:Việc", "update:n1", "update:n1:pin", "trash:n1",
		"folders", "folder:f2:name=Máy chủ:top", "style:n1:📘:blue", "mkfolder:Từ điển AWS:f1", "move:n1:f9", "nest:n1:n2", "move:n1:none", "nest:n1:none",
		"tasks:open:2026-11-25", "createtask:Họp", "updatetask:t1", "complete:t1", "deletetask:t1"}
	if strings.Join(b.calls, "|") != strings.Join(want, "|") {
		t.Errorf("calls:\n%v\nwant\n%v", b.calls, want)
	}
}

func TestToolsRefuseWhatTheGrantDoesNotCover(t *testing.T) {
	b := &fakeBackend{}
	h := serve(t, []string{"notes:read"}, b)
	for tool, args := range map[string]string{
		"create_note": `{"title":"x","markdown":"y"}`, "append_to_note": `{"id":"n1","markdown":"y"}`,
		"trash_note": `{"id":"n1"}`, "list_tasks": `{}`, "create_task": `{"title":"x"}`,
		"create_folder": `{"name":"x"}`, "move_note": `{"id":"n1","folder_id":"f1"}`,
	} {
		text, isErr := call(t, h, tool, args)
		if !isErr || !strings.Contains(text, "did not allow") {
			t.Errorf("%s: %q", tool, text)
		}
	}
	if len(b.calls) != 0 {
		t.Errorf("the backend was reached: %v", b.calls)
	}
}

func TestBadArgumentsAndBackendErrors(t *testing.T) {
	b := &fakeBackend{}
	h := serve(t, all, b)
	for _, c := range []struct{ tool, args, contains string }{
		{"read_note", `{"id":"n1","extra":1}`, "do not match"},
		{"search_notes", `{"query":""}`, "query must be"},
		{"create_note", `{"title":"x","markdown":"` + strings.Repeat("a", MaxMarkdown+1) + `"}`, "Too large"},
		{"update_note", `{"id":"n1"}`, "Give a title, tags or pinned"},
		{"set_style", `{"id":"n1","color":"neon"}`, "color must be one of"},
		{"update_folder", `{"id":"f1"}`, "Give a name or parent_id"},
		{"search_notes", `{"query":"x","mode":"vibes"}`, "mode must be"},
		{"update_task", `{"id":"t1","parent_id":"t2"}`, "only for create_task"},
		{"create_task", `{}`, "title is required"},
		{"create_task", `{"title":"x","id":"1"}`, "only for update_task"},
		{"update_task", `{"title":"x"}`, "id is required"},
		{"list_tasks", `{"today":"yesterday"}`, "today must look like"},
		{"replace_section", `{"id":"n1","heading":" ","markdown":"x"}`, "heading must be"},
	} {
		text, isErr := call(t, h, c.tool, c.args)
		if !isErr || !strings.Contains(text, c.contains) {
			t.Errorf("%s %s: %q", c.tool, c.args, text)
		}
	}
	for err, want := range map[error]string{ErrNotFound: "Not found", ErrSectionNotFound: "No heading", InvalidError{"bad day"}: "bad day"} {
		b.err = err
		text, isErr := call(t, h, "read_note", `{"id":"n1"}`)
		if !isErr || !strings.Contains(text, want) {
			t.Errorf("%v: %q", err, text)
		}
	}
	b.err = context.DeadlineExceeded
	if text, isErr := call(t, h, "read_note", `{"id":"n1"}`); !isErr || !strings.Contains(text, "too long") {
		t.Errorf("timeout: %q", text)
	}
	// an unexpected error says nothing about its cause
	b.err = io.ErrUnexpectedEOF
	if text, _ := call(t, h, "read_note", `{"id":"n1"}`); strings.Contains(text, "EOF") {
		t.Errorf("leaked the cause: %q", text)
	}
	if r := rpc(t, h, "tools/call", `{"name":"nope"}`); r.Error == nil {
		t.Error("an unknown tool was accepted")
	}
}

func TestBatchesAndLimits(t *testing.T) {
	h := serve(t, all, &fakeBackend{})
	w := post(h, "good", `[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":2,"method":"ping"}]`)
	var out []json.RawMessage
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if w.Code != 200 || len(out) != 2 {
		t.Fatalf("batch: %d %s", w.Code, w.Body)
	}
	if w := post(h, "good", `[`+strings.Repeat(`{"jsonrpc":"2.0","id":1,"method":"ping"},`, 30)+`{"jsonrpc":"2.0","id":1,"method":"ping"}]`); !strings.Contains(w.Body.String(), "Invalid batch") {
		t.Errorf("a big batch was taken: %s", w.Body)
	}
	if w := post(h, "good", strings.Repeat("x", maxBody+10)); w.Code != 413 {
		t.Errorf("big body: %d", w.Code)
	}
	if w := post(h, "good", `not json`); !bytes.Contains(w.Body.Bytes(), []byte("-32600")) {
		t.Errorf("bad json: %s", w.Body)
	}
	// calls are rate limited per grant
	limited := false
	for i := 0; i < 400; i++ {
		if post(h, "good", `{"jsonrpc":"2.0","id":1,"method":"ping"}`).Code == 429 {
			limited = true
			break
		}
	}
	if !limited {
		t.Error("calls were never limited")
	}
}
