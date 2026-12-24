package config

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

// testSigningKey is a throwaway 32-byte key, base64 encoded; it is not a real secret.
var testSigningKey = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))

// env serves values to Load. JWT_SIGNING_KEY defaults to a valid test key unless the test sets it
// (an explicit empty string counts as set).
func env(values map[string]string) func(string) string {
	return func(key string) string {
		if v, ok := values[key]; ok {
			return v
		}
		if key == "JWT_SIGNING_KEY" {
			return testSigningKey
		}
		return ""
	}
}

func TestLoadRequiresDatabaseURLAndNamesTheVariable(t *testing.T) {
	_, err := Load(env(map[string]string{}))
	if err == nil {
		t.Fatal("expected an error when DATABASE_URL is missing")
	}
	if !strings.Contains(err.Error(), "DATABASE_URL") {
		t.Fatalf("error should name DATABASE_URL, got %q", err)
	}
}

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load(env(map[string]string{"DATABASE_URL": "postgres://u:p@h/db"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != "127.0.0.1:8080" {
		t.Errorf("Addr default = %q", cfg.Addr)
	}
	if cfg.MigrateOnStart {
		t.Error("MigrateOnStart must default to false")
	}
	if cfg.PurgeInterval != time.Hour {
		t.Errorf("PurgeInterval default = %v", cfg.PurgeInterval)
	}
	if len(cfg.CORSAllowedOrigins) != 0 {
		t.Errorf("CORS allow-list must be empty by default, got %v", cfg.CORSAllowedOrigins)
	}
	if len(cfg.TrustedProxies) != 0 {
		t.Errorf("trusted proxies must be empty by default, got %v", cfg.TrustedProxies)
	}
	if cfg.LogLevel != slog.LevelInfo {
		t.Errorf("LogLevel default = %v", cfg.LogLevel)
	}
}

func TestLoadParsesLists(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"DATABASE_URL":            "postgres://u:p@h/db",
		"CORS_ALLOWED_ORIGINS":    "https://a.example, https://b.example",
		"OAUTH_ALLOWED_REDIRECTS": "notes://auth,https://a.example/cb",
		"TRUSTED_PROXIES":         "10.0.0.1",
		"MIGRATE_ON_START":        "true",
		"PURGE_INTERVAL":          "30m",
		"LOG_LEVEL":               "debug",
		"MIN_APP_VERSION":         "1.2.3",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(cfg.CORSAllowedOrigins, "|"); got != "https://a.example|https://b.example" {
		t.Errorf("origins = %q", got)
	}
	if len(cfg.OAuthAllowedRedirects) != 2 || len(cfg.TrustedProxies) != 1 {
		t.Errorf("lists not parsed: %+v", cfg)
	}
	if !cfg.MigrateOnStart || cfg.PurgeInterval != 30*time.Minute || cfg.LogLevel != slog.LevelDebug {
		t.Errorf("scalars not parsed: %+v", cfg)
	}
	if cfg.MinAppVersion != "1.2.3" {
		t.Errorf("MinAppVersion = %q", cfg.MinAppVersion)
	}
}

func TestLoadRejectsBadValuesWithoutPrintingThem(t *testing.T) {
	cases := map[string]map[string]string{
		"PURGE_INTERVAL":   {"PURGE_INTERVAL": "soon-secret-value"},
		"LOG_LEVEL":        {"LOG_LEVEL": "loud-secret-value"},
		"MIGRATE_ON_START": {"MIGRATE_ON_START": "maybe-secret-value"},
		"MIN_APP_VERSION":  {"MIN_APP_VERSION": "one-secret-value"},
	}
	for name, extra := range cases {
		values := map[string]string{"DATABASE_URL": "postgres://u:p@h/db"}
		for k, v := range extra {
			values[k] = v
		}
		_, err := Load(env(values))
		if err == nil {
			t.Errorf("%s: expected an error", name)
			continue
		}
		if !strings.Contains(err.Error(), name) {
			t.Errorf("%s: error should name the variable: %q", name, err)
		}
		if strings.Contains(err.Error(), "secret-value") {
			t.Errorf("%s: error leaked the value: %q", name, err)
		}
	}
}

func TestLoadReportsEveryProblemAtOnce(t *testing.T) {
	_, err := Load(env(map[string]string{"PURGE_INTERVAL": "x", "LOG_LEVEL": "y"}))
	var multi interface{ Unwrap() []error }
	if !errors.As(err, &multi) {
		t.Fatalf("expected a joined error, got %T", err)
	}
	msg := err.Error()
	for _, name := range []string{"DATABASE_URL", "PURGE_INTERVAL", "LOG_LEVEL"} {
		if !strings.Contains(msg, name) {
			t.Errorf("missing %s in %q", name, msg)
		}
	}
}

func TestConfigLogValueHidesSecrets(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"DATABASE_URL":         "postgres://user:hunter2@host/db",
		"GOOGLE_CLIENT_SECRET": "super-secret-google",
		"GOOGLE_CLIENT_ID":     "client-id-123",
	}))
	if err != nil {
		t.Fatal(err)
	}
	text := cfg.LogValue().String()
	for _, secret := range []string{"hunter2", "super-secret-google", "postgres://"} {
		if strings.Contains(text, secret) {
			t.Errorf("LogValue leaked %q: %s", secret, text)
		}
	}
}

func TestConfigDoesNotLeakThroughFmt(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"DATABASE_URL":         "postgres://user:hunter2@host/db",
		"GOOGLE_CLIENT_SECRET": "super-secret-google",
	}))
	if err != nil {
		t.Fatal(err)
	}
	text := fmt.Sprintf("%v | %+v | %s | %#v", cfg, cfg, cfg, cfg)
	for _, secret := range []string{"hunter2", "super-secret-google", "postgres://"} {
		if strings.Contains(text, secret) {
			t.Errorf("fmt leaked %q: %s", secret, text)
		}
	}
}

func TestLoadValidatesTrustedProxies(t *testing.T) {
	for _, ok := range []string{"10.0.0.1", "10.0.0.0/8", "10.0.0.1, 2001:db8::1", "::1"} {
		if _, err := Load(env(map[string]string{"DATABASE_URL": "x", "TRUSTED_PROXIES": ok})); err != nil {
			t.Errorf("%q should be accepted: %v", ok, err)
		}
	}
	_, err := Load(env(map[string]string{"DATABASE_URL": "x", "TRUSTED_PROXIES": "10.0.0.1,not-an-address-secret"}))
	if err == nil || !strings.Contains(err.Error(), "TRUSTED_PROXIES") || strings.Contains(err.Error(), "not-an-address-secret") {
		t.Errorf("a bad entry must be rejected by variable name without echoing it: %v", err)
	}
}

func TestLoadGoogleSettings(t *testing.T) {
	cfg, err := Load(env(map[string]string{"DATABASE_URL": "x"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.GoogleIssuer != "https://accounts.google.com" {
		t.Errorf("GoogleIssuer default = %q", cfg.GoogleIssuer)
	}
	if cfg.PublicBaseURL != "http://127.0.0.1:8080" {
		t.Errorf("PublicBaseURL default = %q", cfg.PublicBaseURL)
	}
	if got := cfg.GoogleCallbackURL(); got != "http://127.0.0.1:8080/v1/auth/google/callback" {
		t.Errorf("callback = %q", got)
	}
	cfg, err = Load(env(map[string]string{
		"DATABASE_URL": "x", "PUBLIC_BASE_URL": "https://notes.example.test/", "GOOGLE_ISSUER": "https://idp.example.test",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := cfg.GoogleCallbackURL(); got != "https://notes.example.test/v1/auth/google/callback" {
		t.Errorf("a trailing slash must not double: %q", got)
	}
	if cfg.WebURL != "" {
		t.Errorf("WebURL default = %q", cfg.WebURL)
	}
	cfg, err = Load(env(map[string]string{"DATABASE_URL": "x", "WEB_URL": "https://notes.example.test/"}))
	if err != nil || cfg.WebURL != "https://notes.example.test" {
		t.Errorf("WebURL = %q, %v (a trailing slash is dropped)", cfg.WebURL, err)
	}
	for name, vars := range map[string]map[string]string{
		"WEB_URL":         {"WEB_URL": "ftp://nope.example"},
		"PUBLIC_BASE_URL": {"PUBLIC_BASE_URL": "ftp://nope.example"},
		"GOOGLE_ISSUER":   {"GOOGLE_ISSUER": "not a url secret-value"},
	} {
		vars["DATABASE_URL"] = "x"
		_, err := Load(env(vars))
		if err == nil || !strings.Contains(err.Error(), name) || strings.Contains(err.Error(), "secret-value") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestLoadValidatesOAuthRedirects(t *testing.T) {
	for _, ok := range []string{"notes://auth/callback", "https://app.example/cb", "http://localhost:8081/cb", "http://127.0.0.1/cb", "notes://auth/callback, https://app.example/cb"} {
		if _, err := Load(env(map[string]string{"DATABASE_URL": "x", "OAUTH_ALLOWED_REDIRECTS": ok})); err != nil {
			t.Errorf("%q should be accepted: %v", ok, err)
		}
	}
	for name, bad := range map[string]string{
		"wildcard":        "https://*.example.test/cb",
		"fragment":        "https://app.example/cb#x",
		"plain http":      "http://app.example/cb",
		"no scheme":       "app.example/cb",
		"javascript":      "javascript:alert(1)",
		"empty authority": "https:///cb",
		"user info":       "https://user:pw@app.example/cb",
	} {
		_, err := Load(env(map[string]string{"DATABASE_URL": "x", "OAUTH_ALLOWED_REDIRECTS": bad}))
		if err == nil || !strings.Contains(err.Error(), "OAUTH_ALLOWED_REDIRECTS") || strings.Contains(err.Error(), "alert(1)") {
			t.Errorf("%s (%q): %v", name, bad, err)
		}
	}
}

func TestLoadJWTSigningKey(t *testing.T) {
	cfg, err := Load(env(map[string]string{"DATABASE_URL": "x"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.JWTSigningKey) != 32 {
		t.Errorf("decoded key length = %d, want 32", len(cfg.JWTSigningKey))
	}
	// Standard, URL-safe, padded and unpadded encodings are all accepted.
	raw := bytes.Repeat([]byte{0xfb, 0xff, 0xbe}, 12) // encodes with + / - _ so the alphabets differ
	for name, enc := range map[string]string{
		"std":         base64.StdEncoding.EncodeToString(raw),
		"std unpad":   base64.RawStdEncoding.EncodeToString(raw),
		"url":         base64.URLEncoding.EncodeToString(raw),
		"url unpad":   base64.RawURLEncoding.EncodeToString(raw),
		"with spaces": " " + base64.StdEncoding.EncodeToString(raw) + "\n",
	} {
		cfg, err := Load(env(map[string]string{"DATABASE_URL": "x", "JWT_SIGNING_KEY": enc}))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if !bytes.Equal(cfg.JWTSigningKey, raw) {
			t.Errorf("%s: decoded key differs", name)
		}
	}
}

func TestLoadRejectsMissingOrWeakJWTSigningKey(t *testing.T) {
	cases := map[string]string{
		"missing":      "",
		"not base64":   "this-is-not-base64-secret-value!!",
		"31 bytes":     base64.StdEncoding.EncodeToString(make([]byte, 31)),
		"short secret": base64.StdEncoding.EncodeToString([]byte("secret-value")),
	}
	for name, value := range cases {
		_, err := Load(env(map[string]string{"DATABASE_URL": "x", "JWT_SIGNING_KEY": value}))
		if err == nil || !strings.Contains(err.Error(), "JWT_SIGNING_KEY") {
			t.Errorf("%s: error should name JWT_SIGNING_KEY: %v", name, err)
			continue
		}
		if strings.Contains(err.Error(), "secret-value") || (value != "" && strings.Contains(err.Error(), value)) {
			t.Errorf("%s: error leaked the value: %q", name, err)
		}
	}
}

func TestConfigHidesJWTSigningKey(t *testing.T) {
	cfg, err := Load(env(map[string]string{"DATABASE_URL": "x"}))
	if err != nil {
		t.Fatal(err)
	}
	text := fmt.Sprintf("%v | %+v | %s | %#v | %s", cfg, cfg, cfg, cfg, cfg.LogValue().String())
	if strings.Contains(text, testSigningKey) || strings.Contains(text, "JWTSigningKey") {
		t.Errorf("config text leaked the signing key: %s", text)
	}
}

func TestAttachmentStoreDefaultsToFiles(t *testing.T) {
	cfg, err := Load(env(map[string]string{"DATABASE_URL": "postgres://u:p@h/db"}))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Attachments.Kind != "fs" {
		t.Errorf("the default store is %q, want fs", cfg.Attachments.Kind)
	}
}

func TestAttachmentStoreR2NeedsItsSettingsAndNamesTheMissingOnes(t *testing.T) {
	_, err := LoadAttachmentStore(env(map[string]string{"ATTACHMENTS_STORE": "r2"}))
	if err == nil {
		t.Fatal("r2 without settings should be refused")
	}
	for _, name := range []string{"R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ACCOUNT_ID"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("the error should name %s: %v", name, err)
		}
	}
	if _, err := LoadAttachmentStore(env(map[string]string{"ATTACHMENTS_STORE": "s3"})); err == nil || !strings.Contains(err.Error(), "ATTACHMENTS_STORE") {
		t.Errorf("an unknown store: %v", err)
	}
}

func TestAttachmentStoreR2BuildsItsEndpointFromTheAccount(t *testing.T) {
	s, err := LoadAttachmentStore(env(map[string]string{
		"ATTACHMENTS_STORE": "R2", "R2_ACCOUNT_ID": "abc123", "R2_BUCKET": "media",
		"R2_ACCESS_KEY_ID": "key", "R2_SECRET_ACCESS_KEY": "shh-secret",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if s.Kind != "r2" || s.Endpoint != "https://abc123.r2.cloudflarestorage.com" || s.Bucket != "media" {
		t.Errorf("got %+v", s)
	}
	// an explicit endpoint wins (an EU bucket, or a test service)
	s, err = LoadAttachmentStore(env(map[string]string{
		"ATTACHMENTS_STORE": "r2", "R2_ENDPOINT": "https://abc123.eu.r2.cloudflarestorage.com/", "R2_BUCKET": "media",
		"R2_ACCESS_KEY_ID": "key", "R2_SECRET_ACCESS_KEY": "shh-secret",
	}))
	if err != nil || s.Endpoint != "https://abc123.eu.r2.cloudflarestorage.com" {
		t.Errorf("explicit endpoint: %+v %v", s, err)
	}
	if _, err := LoadAttachmentStore(env(map[string]string{
		"ATTACHMENTS_STORE": "r2", "R2_ENDPOINT": "https://x.example/bucket", "R2_BUCKET": "m",
		"R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s",
	})); err == nil {
		t.Error("an endpoint with a path should be refused")
	}
}

func TestAttachmentStoreKeysNeverShowInLogsOrFormatting(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		"DATABASE_URL": "postgres://u:p@h/db", "ATTACHMENTS_STORE": "r2", "R2_ACCOUNT_ID": "abc123",
		"R2_BUCKET": "media", "R2_ACCESS_KEY_ID": "AKIDVISIBLE", "R2_SECRET_ACCESS_KEY": "SECRETVISIBLE",
	}))
	if err != nil {
		t.Fatal(err)
	}
	for _, out := range []string{fmt.Sprintf("%v", cfg), fmt.Sprintf("%+v", cfg), fmt.Sprintf("%#v", cfg),
		fmt.Sprintf("%v", cfg.Attachments), fmt.Sprintf("%+v", cfg.Attachments), fmt.Sprintf("%#v", cfg.Attachments), cfg.LogValue().String()} {
		if strings.Contains(out, "AKIDVISIBLE") || strings.Contains(out, "SECRETVISIBLE") {
			t.Errorf("a key leaked into %q", out)
		}
	}
}

func TestMailAndSignUpSettings(t *testing.T) {
	base := map[string]string{"DATABASE_URL": "postgres://u:p@h/db", "WEB_URL": "https://notes.example.com/"}
	with := func(extra map[string]string) map[string]string {
		m := map[string]string{}
		for _, src := range []map[string]string{base, extra} {
			for k, v := range src {
				m[k] = v
			}
		}
		return m
	}
	full := with(map[string]string{"SMTP_HOST": "smtp.example.com", "SMTP_USERNAME": "u", "SMTP_PASSWORD": "MAILSECRET",
		"MAIL_FROM": "calmnote <no-reply@example.com>", "SIGN_UP_OPEN": "true", "PHONE_PUSH": "true", "EXPO_ACCESS_TOKEN": "EXPOSECRET"})
	cfg, err := Load(env(full))
	if err != nil || cfg.Mail.Port != 587 || !cfg.SignUpOpen || !cfg.PhonePush {
		t.Fatalf("%+v %v", cfg, err)
	}
	for _, out := range []string{fmt.Sprintf("%v", cfg), fmt.Sprintf("%+v", cfg), fmt.Sprintf("%#v", cfg), fmt.Sprintf("%#v", cfg.Mail), cfg.LogValue().String()} {
		if strings.Contains(out, "SECRET") {
			t.Errorf("a secret leaked into %q", out)
		}
	}
	if cfg, err := Load(env(base)); err != nil || cfg.Mail.Host != "" || cfg.SignUpOpen {
		t.Errorf("everything is off by default: %v", err)
	}
	for name, c := range map[string][2]string{
		"MAIL_FROM": {"MAIL_FROM", ""}, "WEB_URL": {"WEB_URL", ""}, "SMTP_PASSWORD": {"SMTP_PASSWORD", ""},
		"SMTP_PORT": {"SMTP_PORT", "mail"}, "SIGN_UP_OPEN": {"SMTP_HOST", ""},
	} {
		m := with(full)
		m[c[0]] = c[1]
		if _, err := Load(env(m)); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%q: %v", c[0], c[1], err)
		}
	}
}
