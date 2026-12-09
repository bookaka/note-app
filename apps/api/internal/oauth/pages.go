package oauth

import (
	"html/template"
	"net/http"
	"net/url"
	"strings"
)

// returnsOf is what to show of a redirect URI: its host, or for an app's own scheme the scheme.
func returnsOf(redirect string) string {
	u, err := url.Parse(redirect)
	if err != nil {
		return ""
	}
	if u.Host != "" {
		return u.Host
	}
	return u.Scheme + "://"
}

type scopeRow struct {
	Name    string
	Label   string
	Checked bool
}

type providerRow struct{ ID, Label string }

type pageData struct {
	Request    string
	ClientName string
	Returns    string // where the person is sent back to, so they can check it is the app they expect
	Email      string
	Message    string
	Scopes     []scopeRow
	Providers  []providerRow
	T          map[string]string
}

func pageLang(r *http.Request) string {
	if strings.HasPrefix(strings.ToLower(r.Header.Get("Accept-Language")), "vi") {
		return "vi"
	}
	return "en"
}

var texts = map[string]map[string]string{
	"en": {
		"title": "Connect an app", "signIn": "Sign in to allow access", "wants": "wants to work with your notes.",
		"email": "Email", "password": "Password", "continue": "Continue", "allow": "Allow", "deny": "Cancel",
		"signedInAs": "Signed in as", "choose": "It will be able to:", "unknownClient": "This app is not registered.",
		"badRedirect": "The return address of this app is not allowed.", "expired": "This request expired. Go back to the app and try again.",
		"badLogin": "The email or password is wrong.", "throttled": "Too many tries. Wait a moment and try again.",
		"notesRead": "Read your notes", "notesWrite": "Create and edit your notes", "tasksRead": "Read your tasks",
		"tasksWrite": "Create and change your tasks", "openid": "Know who you are", "emailScope": "See your email address",
		"or": "or", "withProvider": "Continue with", "providerRefused": "That sign-in did not work. Try again or use your password.", "providerDown": "That sign-in is not available right now. Use your password.", "returnsTo": "After you decide you are sent to", "revokeHint": "You can end this access any time in the app, under Connected apps.",
	},
	"vi": {
		"title": "Kết nối ứng dụng", "signIn": "Đăng nhập để cho phép truy cập", "wants": "muốn làm việc với ghi chú của bạn.",
		"email": "Email", "password": "Mật khẩu", "continue": "Tiếp tục", "allow": "Cho phép", "deny": "Huỷ",
		"signedInAs": "Đang đăng nhập là", "choose": "Ứng dụng này sẽ được:", "unknownClient": "Ứng dụng này chưa được đăng ký.",
		"badRedirect": "Địa chỉ quay về của ứng dụng này không được phép.", "expired": "Yêu cầu đã hết hạn. Hãy quay lại ứng dụng và thử lại.",
		"badLogin": "Email hoặc mật khẩu chưa đúng.", "throttled": "Thử quá nhiều lần. Đợi một lát rồi thử lại.",
		"notesRead": "Đọc ghi chú của bạn", "notesWrite": "Tạo và sửa ghi chú của bạn", "tasksRead": "Đọc danh sách việc của bạn",
		"tasksWrite": "Tạo và đổi việc của bạn", "openid": "Biết bạn là ai", "emailScope": "Xem địa chỉ email của bạn",
		"or": "hoặc", "withProvider": "Tiếp tục với", "providerRefused": "Đăng nhập đó chưa được. Hãy thử lại hoặc dùng mật khẩu.", "providerDown": "Hiện chưa đăng nhập được bằng cách đó. Hãy dùng mật khẩu.", "returnsTo": "Sau khi chọn, bạn sẽ được chuyển tới", "revokeHint": "Bạn có thể thu hồi quyền này bất cứ lúc nào trong ứng dụng, mục Ứng dụng đã kết nối.",
	},
}

func msg(lang, key string) string { return texts[lang][key] }

var scopeKey = map[string]string{
	ScopeNotesRead: "notesRead", ScopeNotesWrite: "notesWrite", ScopeTasksRead: "tasksRead",
	ScopeTasksWrite: "tasksWrite", ScopeOpenID: "openid", ScopeEmail: "emailScope",
}

func scopeRows(lang string, scopes []string) []scopeRow {
	var out []scopeRow
	for _, s := range scopes {
		out = append(out, scopeRow{Name: s, Label: msg(lang, scopeKey[s]), Checked: true})
	}
	return out
}

const css = `body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:#f4f4f7;color:#15161a;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border-radius:20px;padding:28px;width:min(420px,92vw);box-shadow:0 10px 40px rgba(20,20,40,.12)}
h1{font-size:20px;margin:0 0 6px}p{margin:6px 0;color:#555}.app{font-weight:700;color:#15161a}
label{display:block;margin:14px 0 4px;font-size:14px;color:#555}
input[type=email],input[type=password]{width:100%;box-sizing:border-box;padding:12px;border:1px solid #ccd;border-radius:12px;font:inherit}
.row{display:flex;align-items:center;gap:10px;margin:10px 0}.row input{width:20px;height:20px}
button{font:inherit;font-weight:600;border:0;border-radius:12px;padding:12px 18px;cursor:pointer}
.primary{background:#4a55b8;color:#fff;width:100%;margin-top:18px}.secondary{background:#eee;color:#333;width:100%;margin-top:8px}
.err{color:#c0392b;margin:10px 0}.hint{font-size:13px;color:#777;margin-top:16px}
@media (prefers-color-scheme:dark){body{background:#0e0f14;color:#eee}main{background:#1b1c24}p,label{color:#aaa}.app{color:#fff}input[type=email],input[type=password]{background:#12131a;color:#eee;border-color:#333}.secondary{background:#2a2b35;color:#ddd}}`

var tmpl = template.Must(template.New("p").Funcs(template.FuncMap{}).Parse(`
{{define "head"}}<!doctype html><html lang="{{.L}}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{index .T "title"}}</title><style>` + css + `</style></head><body><main>{{end}}
{{define "loginPage"}}{{template "head" .}}<h1>{{index .T "signIn"}}</h1><p><span class="app">{{.ClientName}}</span> {{index .T "wants"}}</p><p class="hint">{{index .T "returnsTo"}} <b>{{.Returns}}</b></p>
{{if .Message}}<p class="err" role="alert">{{.Message}}</p>{{end}}
<form method="post" action="/oauth/authorize/login"><input type="hidden" name="request" value="{{.Request}}">
<label for="e">{{index .T "email"}}</label><input id="e" type="email" name="email" value="{{.Email}}" autocomplete="username" required autofocus>
<label for="p">{{index .T "password"}}</label><input id="p" type="password" name="password" autocomplete="current-password" required>
<button class="primary" type="submit">{{index .T "continue"}}</button></form>
{{range .Providers}}<form method="post" action="/oauth/authorize/{{.ID}}"><input type="hidden" name="request" value="{{$.Request}}"><p class="hint" style="text-align:center">{{index $.T "or"}}</p><button class="secondary" type="submit">{{index $.T "withProvider"}} {{.Label}}</button></form>{{end}}</main></body></html>{{end}}
{{define "consentPage"}}{{template "head" .}}<h1><span class="app">{{.ClientName}}</span></h1><p>{{index .T "signedInAs"}} {{.Email}}</p><p class="hint">{{index .T "returnsTo"}} <b>{{.Returns}}</b></p><p>{{index .T "choose"}}</p>
<form method="post" action="/oauth/authorize/consent"><input type="hidden" name="request" value="{{.Request}}">
{{range .Scopes}}<div class="row"><input id="s-{{.Name}}" type="checkbox" name="scope" value="{{.Name}}"{{if .Checked}} checked{{end}}><label for="s-{{.Name}}" style="margin:0;color:inherit">{{.Label}}</label></div>{{end}}
<button class="primary" type="submit" name="decision" value="allow">{{index .T "allow"}}</button>
<button class="secondary" type="submit" name="decision" value="deny">{{index .T "deny"}}</button></form>
<p class="hint">{{index .T "revokeHint"}}</p></main></body></html>{{end}}
{{define "errorPage"}}{{template "head" .}}<h1>{{index .T "title"}}</h1><p class="err" role="alert">{{.Message}}</p></main></body></html>{{end}}
`))

type pageView struct {
	pageData
	L string
}

// page writes an HTML page. The page may not be framed or load anything from elsewhere.
func (s *Server) page(w http.ResponseWriter, status int, lang, name string, d pageData) {
	d.T = texts[lang]
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	if err := tmpl.ExecuteTemplate(w, name, pageView{pageData: d, L: lang}); err != nil {
		s.log.Error("oauth page failed")
	}
}
