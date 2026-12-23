package httpapi

import (
	"context"
	"sort"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"

	apidoc "note/api/api"
)

// operations is the endpoint table from the design (04-design.md, "HTTP endpoints"). The contract
// must list exactly these, no more and no less.
var operations = []string{
	"GET /health", "GET /version", "GET /openapi.yaml",
	"GET /v1/me/connections", "DELETE /v1/me/connections/{id}",
	"GET /v1/push", "PUT /v1/push/subscription", "POST /v1/push/unsubscribe",
	"PUT /v1/push/phone", "POST /v1/push/phone/remove",
	"GET /v1/auth/options", "POST /v1/auth/sign-up", "POST /v1/auth/sign-up/confirm", "POST /v1/auth/reset", "POST /v1/auth/reset/confirm",
	"POST /v1/diagnostics", "POST /v1/account/erase",
	"GET /v1/notes/{id}/link", "POST /v1/notes/{id}/link", "DELETE /v1/notes/{id}/link", "GET /v1/public/notes/{token}",
	"POST /v1/auth/login", "POST /v1/auth/refresh", "POST /v1/auth/logout", "POST /v1/auth/logout-all", "POST /v1/auth/password", "GET /v1/me",
	"POST /v1/auth/google/start", "GET /v1/auth/google/callback", "POST /v1/auth/exchange",
	"POST /v1/auth/google/link/start", "POST /v1/auth/google/link/complete", "DELETE /v1/auth/google",
	"POST /v1/notes", "GET /v1/notes", "PATCH /v1/notes/{id}", "DELETE /v1/notes/{id}",
	"POST /v1/notes/{id}/restore", "DELETE /v1/notes/{id}/permanent",
	"GET /v1/changes",
	"GET /v1/notes/{id}/doc", "POST /v1/notes/{id}/updates",
	"GET /v1/notices", "POST /v1/notices/{id}/read",
	"POST /v1/folders", "GET /v1/folders", "PATCH /v1/folders/{id}",
	"DELETE /v1/folders/{id}", "POST /v1/folders/{id}/restore", "DELETE /v1/folders/{id}/permanent",
	"GET /v1/teams", "POST /v1/teams", "GET /v1/teams/{id}", "PATCH /v1/teams/{id}", "DELETE /v1/teams/{id}",
	"GET /v1/teams/{id}/invitations", "POST /v1/teams/{id}/invitations", "DELETE /v1/teams/{id}/invitations/{invitation_id}",
	"PATCH /v1/teams/{id}/members/{user_id}", "DELETE /v1/teams/{id}/members/{user_id}",
	"POST /v1/invitations/preview", "POST /v1/invitations/accept", "POST /v1/invitations/join",
	"GET /v1/notes/{id}/shares", "POST /v1/notes/{id}/shares", "DELETE /v1/notes/{id}/shares/{user_id}",
	"GET /v1/teams/{id}/members/{user_id}/shares",
	"GET /v1/notes/{id}/attachments", "PUT /v1/notes/{id}/attachments/{attachment_id}", "GET /v1/notes/{id}/attachments/{attachment_id}",
	"GET /v1/ai", "POST /v1/ai/consent", "POST /v1/ai/summary", "POST /v1/ai/ask", "POST /v1/ai/chat", "POST /v1/recall",
	"GET /v1/notes/{id}/versions", "GET /v1/notes/{id}/versions/{version_id}",
	"GET /v1/notes/{id}/comments", "POST /v1/notes/{id}/comments", "DELETE /v1/notes/{id}/comments/{comment_id}",
	"GET /v1/notes/{id}/people",
	"GET /v1/me/items", "PUT /v1/me/items/{kind}/{item_id}", "DELETE /v1/me/items/{kind}/{item_id}",
}

// public endpoints need no bearer token.
var public = map[string]bool{
	"GET /health": true, "GET /version": true, "GET /openapi.yaml": true,
	"POST /v1/auth/login": true, "POST /v1/auth/refresh": true, "POST /v1/auth/google/start": true,
	"GET /v1/auth/google/callback": true, "POST /v1/auth/exchange": true,
	"POST /v1/invitations/preview": true, "POST /v1/invitations/accept": true,
	"GET /v1/public/notes/{token}": true,
	"GET /v1/auth/options":         true, "POST /v1/auth/sign-up": true, "POST /v1/auth/sign-up/confirm": true,
	"POST /v1/auth/reset": true, "POST /v1/auth/reset/confirm": true,
}

var errorCodes = []string{
	"unauthenticated", "forbidden_or_missing", "note_deleted", "note_purged", "id_unavailable",
	"idempotency_mismatch", "validation_failed", "rate_limited", "upgrade_required",
	"payload_too_large", "internal", "conflict", "current_password_wrong", "folder_cycle", "folder_unavailable", "folder_purged",
	"team_limit_reached", "account_limit_reached", "account_exists", "invitation_invalid",
	"invitation_limit_reached", "already_member", "last_owner", "not_owner", "share_unavailable", "quota_exceeded",
	"ai_disabled", "ai_consent_required", "ai_cap_reached", "ai_unavailable", "email_link_invalid",
}

func loadSpec(t testing.TB) *openapi3.T {
	t.Helper()
	loader := openapi3.NewLoader()
	doc, err := loader.LoadFromData(apidoc.OpenAPI)
	if err != nil {
		t.Fatalf("openapi.yaml does not load: %v", err)
	}
	if err := doc.Validate(context.Background()); err != nil {
		t.Fatalf("openapi.yaml is not valid: %v", err)
	}
	return doc
}

func specOperations(doc *openapi3.T) map[string]*openapi3.Operation {
	out := map[string]*openapi3.Operation{}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			out[method+" "+path] = op
		}
	}
	return out
}

func TestContractListsExactlyTheDesignedEndpoints(t *testing.T) {
	got := specOperations(loadSpec(t))
	var names []string
	for name := range got {
		names = append(names, name)
	}
	sort.Strings(names)
	want := append([]string(nil), operations...)
	sort.Strings(want)
	if strings.Join(names, "\n") != strings.Join(want, "\n") {
		t.Fatalf("operations differ from the design\n got: %v\nwant: %v", names, want)
	}
}

func TestContractEveryOperationIsDocumented(t *testing.T) {
	for name, op := range specOperations(loadSpec(t)) {
		if op.OperationID == "" || op.Summary == "" {
			t.Errorf("%s: needs an operationId and a summary", name)
		}
		if op.Responses == nil || op.Responses.Len() == 0 {
			t.Errorf("%s: no responses", name)
		}
	}
}

func TestContractAuthRules(t *testing.T) {
	doc := loadSpec(t)
	if doc.Components.SecuritySchemes["bearerAuth"] == nil {
		t.Fatal("bearerAuth security scheme is missing")
	}
	for name, op := range specOperations(doc) {
		secured := op.Security == nil || len(*op.Security) > 0 // nil means the global default applies
		if public[name] && secured {
			t.Errorf("%s must declare security: [] (public)", name)
		}
		if !public[name] && !secured {
			t.Errorf("%s must require the bearer token", name)
		}
	}
	if len(doc.Security) == 0 {
		t.Error("the default security requirement must be the bearer token")
	}
}

func TestContractErrorShapeAndCodes(t *testing.T) {
	doc := loadSpec(t)
	body := doc.Components.Schemas["ErrorBody"]
	if body == nil {
		t.Fatal("schema ErrorBody is missing")
	}
	code := doc.Components.Schemas["ErrorCode"]
	if code == nil {
		t.Fatal("schema ErrorCode is missing")
	}
	var got []string
	for _, v := range code.Value.Enum {
		got = append(got, v.(string))
	}
	sort.Strings(got)
	want := append([]string(nil), errorCodes...)
	sort.Strings(want)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("error codes = %v, want %v", got, want)
	}
	for name, op := range specOperations(doc) {
		if name == "GET /v1/auth/google/callback" || name == "GET /openapi.yaml" || name == "GET /health" {
			continue // a redirect, a YAML file and the readiness probe (its 503 is {"status":"unavailable"})
		}
		hasError := false
		for status, ref := range op.Responses.Map() {
			if len(status) == 3 && status[0] >= '4' && ref.Value != nil {
				for _, media := range ref.Value.Content {
					if media.Schema != nil && media.Schema.Ref == "#/components/schemas/ErrorBody" {
						hasError = true
					}
				}
			}
		}
		if !hasError {
			t.Errorf("%s: needs at least one error response using ErrorBody", name)
		}
	}
}

func TestContractListsArePaginatedTheSameWay(t *testing.T) {
	doc := loadSpec(t)
	ops := specOperations(doc)
	for _, name := range []string{"GET /v1/notes", "GET /v1/notices", "GET /v1/folders"} {
		names := paramNames(ops[name])
		if !names["limit"] || !names["after"] {
			t.Errorf("%s: needs limit and after (has %v)", name, names)
		}
	}
	names := paramNames(ops["GET /v1/changes"])
	if !names["cursor"] || !names["limit"] {
		t.Errorf("GET /v1/changes: needs cursor and limit (has %v)", names)
	}
	limit := doc.Components.Parameters["Limit"]
	if limit == nil || limit.Value.Schema.Value.Max == nil || *limit.Value.Schema.Value.Max != 200 ||
		limit.Value.Schema.Value.Default != float64(50) {
		t.Errorf("the Limit parameter must default to 50 and be at most 200: %+v", limit)
	}
}

func TestContractMutationsTakeAnIdempotencyKey(t *testing.T) {
	ops := specOperations(loadSpec(t))
	for _, name := range []string{
		"POST /v1/notes", "PATCH /v1/notes/{id}", "DELETE /v1/notes/{id}",
		"POST /v1/notes/{id}/restore", "DELETE /v1/notes/{id}/permanent", "POST /v1/folders", "PATCH /v1/folders/{id}",
		"DELETE /v1/folders/{id}", "POST /v1/folders/{id}/restore", "DELETE /v1/folders/{id}/permanent",
	} {
		if !paramNames(ops[name])["Idempotency-Key"] {
			t.Errorf("%s: needs the Idempotency-Key header", name)
		}
	}
}

func TestContractV1RoutesDocumentTheClientVersionHeaders(t *testing.T) {
	doc := loadSpec(t)
	for path, item := range doc.Paths.Map() {
		if !strings.HasPrefix(path, "/v1/") || path == "/v1/auth/google/callback" {
			continue // the callback is opened by the user's browser, which cannot send client headers
		}
		names := map[string]bool{}
		for _, p := range item.Parameters {
			names[p.Value.Name] = true
		}
		if !names["X-Client-Version"] || !names["X-Client-Platform"] {
			t.Errorf("%s: path-level parameters must include X-Client-Version and X-Client-Platform", path)
		}
	}
}

func paramNames(op *openapi3.Operation) map[string]bool {
	out := map[string]bool{}
	if op == nil {
		return out
	}
	for _, p := range op.Parameters {
		out[p.Value.Name] = true
	}
	return out
}

func TestSocketProtocolDocumentListsEveryFrameAndCloseCode(t *testing.T) {
	text := string(apidoc.LiveProtocol)
	for _, want := range []string{
		`"t":"auth"`, `"t":"open"`, `"t":"sync"`, `"t":"update"`, `"t":"ack"`, `"t":"denied"`,
		`"t":"rejected"`, `"t":"close_note"`, `"t":"ping"`, `"t":"pong"`,
		"4001", "4002", "4005", "4006", "4426", "1001",
		"6 MiB", "50 frames per second", "100 sockets", "5 seconds",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("live-protocol.md does not mention %s", want)
		}
	}
}

func TestContractDocumentsEveryStatusTheMiddlewareCanReturn(t *testing.T) {
	doc := loadSpec(t)
	for name, op := range specOperations(doc) {
		if !strings.Contains(name, " /v1/") && name != "GET /v1/me" {
			continue
		}
		statuses := map[string]*openapi3.ResponseRef{}
		for s, r := range op.Responses.Map() {
			statuses[s] = r
		}
		need := []string{"500"}
		if name != "GET /v1/auth/google/callback" {
			need = append(need, "400", "426") // 400: unreadable X-Client-Version; 426: too old
		}
		if op.Security == nil || len(*op.Security) > 0 {
			need = append(need, "401")
		}
		if op.RequestBody != nil {
			need = append(need, "413")
		}
		for _, limited := range []string{"POST /v1/auth/login", "POST /v1/auth/refresh", "POST /v1/auth/google/start", "POST /v1/auth/exchange"} {
			if name == limited {
				need = append(need, "429")
			}
		}
		if name == "GET /v1/auth/google/callback" {
			need = []string{"500"}
		}
		for _, s := range need {
			if statuses[s] == nil {
				t.Errorf("%s: the contract must document status %s", name, s)
			}
		}
		for s, ref := range statuses {
			if s[0] < '4' {
				continue
			}
			ok := false
			for _, media := range ref.Value.Content {
				if media.Schema != nil && media.Schema.Ref == "#/components/schemas/ErrorBody" {
					ok = true
				}
			}
			if !ok && name != "GET /v1/auth/google/callback" {
				t.Errorf("%s: status %s must use ErrorBody", name, s)
			}
		}
	}
}

func TestContractResponseObjectsRejectUnknownFields(t *testing.T) {
	doc := loadSpec(t)
	for _, name := range []string{
		"Health", "VersionInfo", "User", "LoginResponse", "TokenPair", "Me", "GoogleStartResponse", "Note",
		"NoteResult", "NoteList", "Change", "ChangeList", "DocState", "UpdateStored", "Notice",
		"NoticeList", "ErrorBody", "Folder", "FolderResult", "FolderList",
	} {
		s := doc.Components.Schemas[name]
		if s == nil {
			t.Errorf("schema %s is missing", name)
			continue
		}
		if s.Value.AdditionalProperties.Has == nil || *s.Value.AdditionalProperties.Has {
			t.Errorf("schema %s must set additionalProperties: false, so a leaked field fails the contract test", name)
		}
	}
}

func TestContractRateLimitAndLoginHeaders(t *testing.T) {
	doc := loadSpec(t)
	retry := doc.Components.Responses["RateLimited"].Value.Headers["Retry-After"]
	if retry == nil || !retry.Value.Required {
		t.Error("the 429 response must require the Retry-After header")
	}
	for _, name := range []string{"POST /v1/auth/login", "POST /v1/auth/refresh", "POST /v1/auth/exchange"} {
		resp := specOperations(doc)[name].Responses.Value("200")
		if resp == nil || resp.Value.Headers["Cache-Control"] == nil {
			t.Errorf("%s: the token response must declare Cache-Control: no-store", name)
		}
	}
}

func schemaProps(t *testing.T, doc *openapi3.T, name string) (props []string, required []string) {
	t.Helper()
	s := doc.Components.Schemas[name]
	if s == nil {
		t.Fatalf("schema %s is missing", name)
	}
	for p := range s.Value.Properties {
		props = append(props, p)
	}
	sort.Strings(props)
	required = append(required, s.Value.Required...)
	sort.Strings(required)
	return props, required
}

// Sign-in takes an email only, and the sign-in (password or Google) and refresh answers carry the
// whole token pair.
func TestContractSignInAndRefreshShapes(t *testing.T) {
	doc := loadSpec(t)
	for name, want := range map[string]string{
		"LoginRequest":   "email,password",
		"RefreshRequest": "refresh_token",
		"TokenPair":      "access_expires_at,access_token,refresh_expires_at,refresh_token",
		"LoginResponse":  "access_expires_at,access_token,refresh_expires_at,refresh_token,user",
	} {
		props, required := schemaProps(t, doc, name)
		if strings.Join(props, ",") != want || strings.Join(required, ",") != want {
			t.Errorf("%s: properties %v, required %v, want %s", name, props, required, want)
		}
	}
	email := doc.Components.Schemas["LoginRequest"].Value.Properties["email"].Value
	if email.Format != "email" || email.MaxLength == nil || *email.MaxLength != 320 {
		t.Errorf("LoginRequest.email must be format email with maxLength 320: %+v", email)
	}
	for _, schema := range []string{"TokenPair", "LoginResponse"} {
		for _, field := range []string{"access_expires_at", "refresh_expires_at"} {
			if f := doc.Components.Schemas[schema].Value.Properties[field].Value; f.Format != "date-time" {
				t.Errorf("%s.%s must be a date-time", schema, field)
			}
		}
	}
	ops := specOperations(doc)
	refs := map[string][2]string{
		"POST /v1/auth/login":    {"LoginRequest", "LoginResponse"},
		"POST /v1/auth/refresh":  {"RefreshRequest", "TokenPair"},
		"POST /v1/auth/exchange": {"ExchangeRequest", "LoginResponse"}, // a Google sign-in answers like a password one
	}
	for name, want := range refs {
		op := ops[name]
		if op == nil {
			t.Errorf("%s is missing", name)
			continue
		}
		if got := op.RequestBody.Value.Content["application/json"].Schema.Ref; got != "#/components/schemas/"+want[0] {
			t.Errorf("%s request = %s, want %s", name, got, want[0])
		}
		if got := op.Responses.Value("200").Value.Content["application/json"].Schema.Ref; got != "#/components/schemas/"+want[1] {
			t.Errorf("%s answer = %s, want %s", name, got, want[1])
		}
	}
}

// The provisional Google answer ({token, expires_at, user}) is gone from the contract.
func TestContractHasNoProvisionalExchangeResponse(t *testing.T) {
	doc := loadSpec(t)
	if doc.Components.Schemas["ExchangeResponse"] != nil {
		t.Error("ExchangeResponse must be removed: the exchange answers LoginResponse")
	}
}

// Folders are records of their own; notes point at them by id and no longer carry the folder text;
// feed rows carry the note or the folder they are about.
func TestContractFolderAndNoteShapes(t *testing.T) {
	doc := loadSpec(t)
	for name, want := range map[string][2]string{
		"Folder":       {"created_at,deleted_at,deleted_with,id,name,parent_id,purge_after,updated_at,version", "created_at,deleted_at,deleted_with,id,name,parent_id,purge_after,updated_at,version"},
		"FolderCreate": {"id,name,parent_id", "id,name"},
		"FolderPatch":  {"base_version,name,parent_id", "base_version"},
		"FolderResult": {"folder,superseded", "folder,superseded"},
		"FolderList":   {"items,next_after", "items"},
		"NoteCreate":   {"folder_id,id,tags,title", "id"},
		"NotePatch":    {"base_version,folder_id,tags,title", "base_version"},
		"Change":       {"entity,folder,folder_id,kind,note,note_id,seq,version", "entity,kind,seq,version"},
	} {
		props, required := schemaProps(t, doc, name)
		if strings.Join(props, ",") != want[0] || strings.Join(required, ",") != want[1] {
			t.Errorf("%s: properties %v, required %v, want %v", name, props, required, want)
		}
	}
	props, _ := schemaProps(t, doc, "Note")
	joined := "," + strings.Join(props, ",") + ","
	if strings.Contains(joined, ",folder,") || !strings.Contains(joined, ",folder_id,") || !strings.Contains(joined, ",deleted_with,") {
		t.Errorf("Note must carry folder_id and deleted_with and no folder text: %v", props)
	}
	name := doc.Components.Schemas["Folder"].Value.Properties["name"].Value
	if name.MinLength != 1 || name.MaxLength == nil || *name.MaxLength != 200 {
		t.Errorf("Folder.name must be 1 to 200 characters: %+v", name)
	}
	ops := specOperations(doc)
	for name, statuses := range map[string][]string{
		"POST /v1/folders":                  {"201", "409", "422"},
		"PATCH /v1/folders/{id}":            {"200", "404", "409", "422"},
		"GET /v1/folders":                   {"200"},
		"DELETE /v1/folders/{id}":           {"200", "400", "404", "410"},
		"POST /v1/folders/{id}/restore":     {"200", "404", "410"},
		"DELETE /v1/folders/{id}/permanent": {"204", "404", "410"},
		"DELETE /v1/notes/{id}":             {"200", "400"},
		"POST /v1/notes":                    {"201", "409"},
		"PATCH /v1/notes/{id}":              {"200", "409"},
	} {
		for _, s := range statuses {
			if ops[name] == nil || ops[name].Responses.Value(s) == nil {
				t.Errorf("%s must document %s", name, s)
			}
		}
	}
}
