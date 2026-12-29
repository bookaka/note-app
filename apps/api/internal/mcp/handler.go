package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/oauth"
)

// Authenticator checks an access token (the OAuth server).
type Authenticator interface {
	Verify(ctx context.Context, token string) (oauth.Principal, error)
}

// Config sets the endpoint up.
type Config struct {
	// BaseURL is the public address of the server; the metadata document is announced under it.
	BaseURL string
	Version string
}

// Handler serves POST /mcp (Streamable HTTP, JSON responses, no server-initiated stream).
type Handler struct {
	cfg     Config
	auth    Authenticator
	backend Backend
	limit   *auth.Limiter
	audit   *audit.Logger
	log     *slog.Logger
	tools   []tool
	byName  map[string]tool
}

// New returns the handler.
func New(cfg Config, a Authenticator, b Backend, au *audit.Logger, log *slog.Logger, now func() time.Time) *Handler {
	h := &Handler{cfg: cfg, auth: a, backend: b, audit: au, log: log, limit: auth.NewLimiter(now, 240, time.Minute), tools: tools()}
	h.byName = map[string]tool{}
	for _, t := range h.tools {
		h.byName[t.Name] = t
	}
	return h
}

var supportedVersions = []string{"2025-06-18", "2025-03-26", "2024-11-05"}

const maxBody = 1 << 20 // MaxMarkdown plus framing

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// A web page must not be able to drive this endpoint with the person's agent (DNS rebinding):
	// agents are not browsers and send no Origin.
	if o := r.Header.Get("Origin"); o != "" && o != strings.TrimRight(h.cfg.BaseURL, "/") {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "this endpoint takes POST", http.StatusMethodNotAllowed)
		return
	}
	token := oauth.Bearer(r)
	p, err := h.auth.Verify(r.Context(), token)
	if token == "" || err != nil {
		w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer resource_metadata="%s/.well-known/oauth-protected-resource"`, strings.TrimRight(h.cfg.BaseURL, "/")))
		http.Error(w, "sign in required", http.StatusUnauthorized)
		return
	}
	if wait := h.limit.Allow(p.GrantID); wait > 0 {
		w.Header().Set("Retry-After", fmt.Sprint(int(wait.Seconds())+1))
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	if err != nil {
		http.Error(w, "the request is too large", http.StatusRequestEntityTooLarge)
		return
	}
	trimmed := strings.TrimSpace(string(body))
	if strings.HasPrefix(trimmed, "[") {
		var batch []json.RawMessage
		if json.Unmarshal(body, &batch) != nil || len(batch) == 0 || len(batch) > 20 {
			writeRPC(w, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32600, "Invalid batch."}})
			return
		}
		var out []rpcResponse
		for _, m := range batch {
			if resp, ok := h.handle(r.Context(), p, m); ok {
				out = append(out, resp)
			}
		}
		if len(out) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
		return
	}
	resp, ok := h.handle(r.Context(), p, body)
	if !ok {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	writeRPC(w, resp)
}

func writeRPC(w http.ResponseWriter, resp rpcResponse) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// handle answers one message; ok is false for a notification or a response (nothing to send back).
func (h *Handler) handle(ctx context.Context, p oauth.Principal, raw json.RawMessage) (rpcResponse, bool) {
	var req rpcRequest
	if err := json.Unmarshal(raw, &req); err != nil || req.JSONRPC != "2.0" {
		return rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32600, "Invalid request."}}, true
	}
	if len(req.ID) == 0 || string(req.ID) == "null" {
		return rpcResponse{}, false // a notification such as notifications/initialized
	}
	reply := func(result any) (rpcResponse, bool) {
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: result}, true
	}
	fail := func(code int, msg string) (rpcResponse, bool) {
		return rpcResponse{JSONRPC: "2.0", ID: req.ID, Error: &rpcError{code, msg}}, true
	}
	switch req.Method {
	case "initialize":
		var in struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &in)
		version := supportedVersions[0]
		for _, v := range supportedVersions {
			if v == in.ProtocolVersion {
				version = v
			}
		}
		return reply(map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo": map[string]any{
				"name": "calmnote", "title": "CalmNote", "version": h.cfg.Version,
				// the app's icon, served on this server's own address (MCP 2025-11-25 "icons")
				"icons": []map[string]any{
					{"src": h.cfg.BaseURL + "/icon.svg", "mimeType": "image/svg+xml", "sizes": []string{"any"}},
					{"src": h.cfg.BaseURL + "/icon-192.png", "mimeType": "image/png", "sizes": []string{"192x192"}},
				},
			},
			"instructions": instructions,
		})
	case "ping":
		return reply(map[string]any{})
	case "tools/list":
		list := make([]tool, 0, len(h.tools))
		for _, t := range h.tools {
			if p.Has(t.scope) {
				list = append(list, t)
			}
		}
		return reply(map[string]any{"tools": list})
	case "tools/call":
		var in struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if json.Unmarshal(req.Params, &in) != nil {
			return fail(-32602, "Invalid params.")
		}
		t, ok := h.byName[in.Name]
		if !ok {
			return fail(-32602, "Unknown tool.")
		}
		return reply(h.call(ctx, p, t, in.Arguments))
	}
	return fail(-32601, "Method not found.")
}

type content struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type callResult struct {
	Content []content `json:"content"`
	IsError bool      `json:"isError,omitempty"`
}

func textResult(text string, isErr bool) callResult {
	return callResult{Content: []content{{Type: "text", Text: text}}, IsError: isErr}
}

func (h *Handler) call(ctx context.Context, p oauth.Principal, t tool, args json.RawMessage) callResult {
	if !p.Has(t.scope) {
		return textResult("The person did not allow this app to use \""+t.Name+"\" (needs "+t.scope+").", true)
	}
	h.audit.Event("agent_tool", map[string]string{"user_id": p.UserID, "actor": p.ClientID, "reason": t.Name})
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := t.run(ctx, h.backend, p.UserID, args)
	if err != nil {
		if msg := failure(err); msg != "" {
			return textResult(msg, true)
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return textResult("That took too long. Try again.", true)
		}
		h.log.Error("mcp tool failed", "tool", t.Name, "error_type", fmt.Sprintf("%T", err))
		return textResult("Something went wrong on the server.", true)
	}
	return textResult(out, false)
}

// instructions tell an agent how the notes are organized and how to work with them well.
const instructions = `CalmNote: the person's notes and tasks. Everything you write syncs to their phone, web and other devices, and every edit of a note is kept in its history.

How notes are organized (use these instead of title prefixes):
- Folders: list_folders, create_folder (folders can be inside folders), update_folder to rename or move one. Call list_folders before create_folder so you do not make a second folder with the same name.
- Sub-pages: a note can be nested under another note (parent_id in create_note, or move_note). A sub-page goes in its parent's folder unless you name one. Use them for an index note with its parts under it.
- Tags: a list of words on each note (update_note tags, without #). list_notes can filter by tag, folder or parent.
- Links: write [[Exact note title]] in the text to link to another note; the app shows the link both ways. Titles should be distinct for links to be clear. Renaming a note does not update links to it.
- Pin (update_note pinned) puts a note first; set_style gives a note or folder an emoji icon and a color.
- To reorganize existing notes, use move_note. Never re-create notes just to move them.

Editing notes:
- Read a note before changing it. Prefer append_to_note or replace_section (everything under one heading) to rewriting; update_note never touches the body.
- Notes are Markdown with headings, lists, checklists, tables, quotes, code, callouts (> [!NOTE]) and toggles (<details>). Images and files cannot be added through these tools.
- trash_note moves a note to the trash; the person can restore it in the app.

Finding notes: search_notes mode words matches all the words; mode meaning finds notes about a question even in other words. list_notes pages through everything.

Tasks: list_tasks, create_task, update_task, complete_task, delete_task. Days are YYYY-MM-DD and times are minutes since midnight. Always pass today as the person's local date (the default is the date in UTC, which can be a day off). A task can have steps (create_task with parent_id) and can be tied to a note (note_id). Deleting a task is final; prefer complete_task, and ask before deleting.

Not available here: attachments, sharing and teams, place reminders, comments and the in-app AI chat. Tell the person to use the app for those.`
