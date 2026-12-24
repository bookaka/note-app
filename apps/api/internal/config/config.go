// Package config reads the server settings from environment variables.
// Secrets come only from the environment. Errors name the variable, never its value.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Config is the validated server configuration.
type Config struct {
	Addr                  string
	DatabaseURL           string // secret
	MigrateOnStart        bool
	LogLevel              slog.Level
	CORSAllowedOrigins    []string
	OAuthAllowedRedirects []string
	GoogleClientID        string
	GoogleClientSecret    string // secret
	MinAppVersion         string
	PurgeInterval         time.Duration
	TrustedProxies        []string
	GoogleIssuer          string // OpenID issuer; Google's own unless a test or proxy provider is used
	PublicBaseURL         string // how clients reach this server; the Google callback URL is built from it
	WebURL                string // where the web version is served (WEB_URL); note links are built from it. Empty = the answer carries no address
	JWTSigningKey         []byte // secret; HMAC key for access tokens, decoded from base64
	AuditLogPath          string // optional file the audit lines are also appended to (kept outside the database)
	AttachmentsDir        string // where attachment bytes are stored (with the object store: only uploads on their way)
	Attachments           AttachmentStore
	AttachmentQuotaBytes  int64         // the most attachment bytes one account may upload
	AIProvider            string        // "" or "disabled": AI answers off; see internal/ai
	AIDailyRequests       int           // AI requests per user per UTC day
	AIDailyTokens         int64         // AI tokens per user per UTC day
	EmbedURL              string        // the embedding service (text-embeddings-inference); empty turns "ask your notes" off
	EmbedModel            string        // its model name, kept with every vector so a changed model is noticed
	EmbedDelay            time.Duration // how long a note must stay unchanged before it is indexed
	// MCPEnabled turns on the agent endpoint (/mcp) and its sign-in (/oauth/*, /.well-known/*). Off by
	// default: it lets AI agents act on a person's notes, so the operator chooses to open it.
	MCPEnabled bool
	// VAPIDPublicKey and VAPIDPrivateKey (URL-safe base64) turn on Web Push reminders for closed web
	// pages; VAPIDSubject (mailto: or https:) says who sends them. Generate keys with `api admin vapid`.
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	VAPIDSubject    string
	// Mail is the SMTP service the server sends sign-up and password links through; an empty Host
	// turns both off. SignUpOpen lets anyone create an account (within the account limit).
	Mail       MailServer
	SignUpOpen bool
	// PhonePush turns on push notifications for the phone app through Expo's push service;
	// ExpoAccessToken is only needed when the Expo project asks for one.
	PhonePush       bool
	ExpoAccessToken string // secret
}

// MailServer is an SMTP service. The password is a secret.
type MailServer struct {
	Host     string
	Port     int
	Username string
	Password string
	From     string // "Name <address>" or an address
}

// LogValue and String keep the password out of logs and of fmt output.
func (m MailServer) LogValue() slog.Value {
	return slog.GroupValue(slog.Bool("configured", m.Host != ""), slog.Int("port", m.Port))
}
func (m MailServer) String() string   { return m.LogValue().String() }
func (m MailServer) GoString() string { return m.LogValue().String() }

// AttachmentStore says where the bytes of attachments are kept: files in AttachmentsDir ("fs", the
// default) or an S3-compatible bucket ("r2", Cloudflare R2). The keys are secrets.
type AttachmentStore struct {
	Kind            string // "fs" or "r2"
	Endpoint        string // r2: https://<account>.r2.cloudflarestorage.com, or R2_ENDPOINT
	Bucket          string // r2
	AccessKeyID     string // r2; secret
	SecretAccessKey string // r2; secret
}

// LoadAttachmentStore reads ATTACHMENTS_STORE and the R2_* variables. Load uses it, and so does
// "api admin storage-check", which needs no database. Messages name variables, never values.
//
//	ATTACHMENTS_STORE      fs (default) or r2
//	R2_ACCOUNT_ID          the Cloudflare account (builds the endpoint)
//	R2_ENDPOINT            optional: the endpoint itself (an EU bucket, or a test service)
//	R2_BUCKET              the bucket's name
//	R2_ACCESS_KEY_ID       an R2 API token's access key id
//	R2_SECRET_ACCESS_KEY   its secret
func LoadAttachmentStore(getenv func(string) string) (AttachmentStore, error) {
	var errs []error
	bad := func(name, why string) { errs = append(errs, fmt.Errorf("%s: %s", name, why)) }
	s := AttachmentStore{Kind: "fs"}
	switch v := strings.ToLower(strings.TrimSpace(getenv("ATTACHMENTS_STORE"))); v {
	case "", "fs":
	case "r2":
		s.Kind = "r2"
	default:
		bad("ATTACHMENTS_STORE", "must be fs or r2")
	}
	if s.Kind == "r2" {
		s.Bucket = strings.TrimSpace(getenv("R2_BUCKET"))
		s.AccessKeyID = strings.TrimSpace(getenv("R2_ACCESS_KEY_ID"))
		s.SecretAccessKey = strings.TrimSpace(getenv("R2_SECRET_ACCESS_KEY"))
		if s.Bucket == "" {
			bad("R2_BUCKET", "is required when ATTACHMENTS_STORE=r2")
		}
		if s.AccessKeyID == "" {
			bad("R2_ACCESS_KEY_ID", "is required when ATTACHMENTS_STORE=r2")
		}
		if s.SecretAccessKey == "" {
			bad("R2_SECRET_ACCESS_KEY", "is required when ATTACHMENTS_STORE=r2")
		}
		if v := strings.TrimSpace(getenv("R2_ENDPOINT")); v != "" {
			if u, err := url.Parse(v); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || (u.Path != "" && u.Path != "/") {
				bad("R2_ENDPOINT", "must be an http or https address without a path")
			} else {
				s.Endpoint = strings.TrimRight(v, "/")
			}
		} else if id := strings.TrimSpace(getenv("R2_ACCOUNT_ID")); id == "" {
			bad("R2_ACCOUNT_ID", "is required when ATTACHMENTS_STORE=r2 (or set R2_ENDPOINT)")
		} else if strings.ContainsAny(id, "/:. ") {
			bad("R2_ACCOUNT_ID", "must be the account id only")
		} else {
			s.Endpoint = "https://" + id + ".r2.cloudflarestorage.com"
		}
	}
	if len(errs) > 0 {
		return AttachmentStore{}, errors.Join(errs...)
	}
	return s, nil
}

// LogValue and String keep the keys out of logs and of fmt output.
func (s AttachmentStore) LogValue() slog.Value {
	return slog.GroupValue(slog.String("kind", s.Kind), slog.String("bucket", s.Bucket))
}
func (s AttachmentStore) String() string   { return s.LogValue().String() }
func (s AttachmentStore) GoString() string { return s.LogValue().String() }

// GoogleCallbackURL is the redirect URL registered with Google.
func (c Config) GoogleCallbackURL() string {
	return strings.TrimRight(c.PublicBaseURL, "/") + "/v1/auth/google/callback"
}

var semver = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

// / DatabaseURL reads only DATABASE_URL. The admin commands use it, so an unrelated typo in another
// setting cannot block the operator's recovery path.
func DatabaseURL(getenv func(string) string) (string, error) {
	url := getenv("DATABASE_URL")
	if url == "" {
		return "", errors.New("DATABASE_URL: is required")
	}
	return url, nil
}

// Load builds a Config from getenv (os.Getenv in production). It reports every problem at once.
func Load(getenv func(string) string) (Config, error) {
	var errs []error
	bad := func(name, why string) { errs = append(errs, fmt.Errorf("%s: %s", name, why)) }

	cfg := Config{
		Addr:                 "127.0.0.1:8080",
		LogLevel:             slog.LevelInfo,
		PurgeInterval:        time.Hour,
		GoogleIssuer:         "https://accounts.google.com",
		PublicBaseURL:        "http://127.0.0.1:8080",
		AttachmentsDir:       "data/attachments",
		AttachmentQuotaBytes: 1 << 30,
	}

	cfg.DatabaseURL = getenv("DATABASE_URL")
	if cfg.DatabaseURL == "" {
		bad("DATABASE_URL", "is required")
	}
	if v := getenv("API_ADDR"); v != "" {
		cfg.Addr = v
	}
	if v := getenv("MIGRATE_ON_START"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			bad("MIGRATE_ON_START", "must be true or false")
		}
		cfg.MigrateOnStart = b
	}
	if v := getenv("MCP_ENABLED"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			bad("MCP_ENABLED", "must be true or false")
		}
		cfg.MCPEnabled = b
	}
	if v := getenv("LOG_LEVEL"); v != "" {
		var level slog.Level
		if err := level.UnmarshalText([]byte(strings.ToUpper(v))); err != nil {
			bad("LOG_LEVEL", "must be debug, info, warn or error")
		} else {
			cfg.LogLevel = level
		}
	}
	if v := getenv("PURGE_INTERVAL"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			bad("PURGE_INTERVAL", "must be a positive duration such as 1h")
		} else {
			cfg.PurgeInterval = d
		}
	}
	if v := getenv("MIN_APP_VERSION"); v != "" {
		if !semver.MatchString(v) {
			bad("MIN_APP_VERSION", "must look like 1.2.3")
		} else {
			cfg.MinAppVersion = v
		}
	}
	cfg.VAPIDPublicKey = getenv("VAPID_PUBLIC_KEY")
	cfg.VAPIDPrivateKey = getenv("VAPID_PRIVATE_KEY")
	cfg.VAPIDSubject = getenv("VAPID_SUBJECT")
	if (cfg.VAPIDPublicKey == "") != (cfg.VAPIDPrivateKey == "") {
		bad("VAPID_PRIVATE_KEY", "set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither")
	} else if cfg.VAPIDPublicKey != "" && !strings.HasPrefix(cfg.VAPIDSubject, "mailto:") && !strings.HasPrefix(cfg.VAPIDSubject, "https://") {
		bad("VAPID_SUBJECT", "must be a mailto: or https: address that says who sends the pushes")
	}
	cfg.CORSAllowedOrigins = splitList(getenv("CORS_ALLOWED_ORIGINS"))
	cfg.OAuthAllowedRedirects = splitList(getenv("OAUTH_ALLOWED_REDIRECTS"))
	for _, entry := range cfg.OAuthAllowedRedirects {
		if !validRedirect(entry) {
			bad("OAUTH_ALLOWED_REDIRECTS", "every entry must be an absolute URL without wildcards, user info or fragment (http only for localhost)")
			break
		}
	}
	cfg.TrustedProxies = splitList(getenv("TRUSTED_PROXIES"))
	for _, entry := range cfg.TrustedProxies {
		if net.ParseIP(entry) == nil {
			if _, _, err := net.ParseCIDR(entry); err != nil {
				bad("TRUSTED_PROXIES", "every entry must be an IP address or a CIDR range")
				break
			}
		}
	}
	if v := getenv("PUBLIC_BASE_URL"); v != "" {
		if u, err := url.Parse(v); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("PUBLIC_BASE_URL", "must be an http or https URL")
		} else {
			cfg.PublicBaseURL = v
		}
	}
	if v := getenv("WEB_URL"); v != "" {
		if u, err := url.Parse(v); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("WEB_URL", "must be an http or https URL")
		} else {
			cfg.WebURL = strings.TrimRight(v, "/")
		}
	}
	if v := getenv("SIGN_UP_OPEN"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			bad("SIGN_UP_OPEN", "must be true or false")
		}
		cfg.SignUpOpen = b
	}
	cfg.Mail = MailServer{
		Host: strings.TrimSpace(getenv("SMTP_HOST")), Port: 587, Username: strings.TrimSpace(getenv("SMTP_USERNAME")),
		Password: getenv("SMTP_PASSWORD"), From: strings.TrimSpace(getenv("MAIL_FROM")),
	}
	if v := strings.TrimSpace(getenv("SMTP_PORT")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 65535 {
			bad("SMTP_PORT", "must be a port number, such as 587 or 465")
		} else {
			cfg.Mail.Port = n
		}
	}
	if cfg.Mail.Host != "" {
		if _, err := mail.ParseAddress(cfg.Mail.From); err != nil {
			bad("MAIL_FROM", "is required with SMTP_HOST: an address such as calmnote <no-reply@example.com>")
		}
		if cfg.WebURL == "" {
			bad("WEB_URL", "is required with SMTP_HOST: the links in the emails open the web version")
		}
		if (cfg.Mail.Username == "") != (cfg.Mail.Password == "") {
			bad("SMTP_PASSWORD", "set both SMTP_USERNAME and SMTP_PASSWORD, or neither")
		}
	} else if cfg.SignUpOpen {
		bad("SIGN_UP_OPEN", "needs SMTP_HOST: a new address is confirmed by email")
	}
	if v := getenv("PHONE_PUSH"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			bad("PHONE_PUSH", "must be true or false")
		}
		cfg.PhonePush = b
	}
	cfg.ExpoAccessToken = strings.TrimSpace(getenv("EXPO_ACCESS_TOKEN"))
	if v := getenv("GOOGLE_ISSUER"); v != "" {
		if u, err := url.Parse(v); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("GOOGLE_ISSUER", "must be an http or https URL")
		} else {
			cfg.GoogleIssuer = v
		}
	}
	cfg.AuditLogPath = strings.TrimSpace(getenv("AUDIT_LOG_PATH"))
	if v := strings.TrimSpace(getenv("ATTACHMENTS_DIR")); v != "" {
		cfg.AttachmentsDir = v
	}
	if store, err := LoadAttachmentStore(getenv); err != nil {
		errs = append(errs, err)
	} else {
		cfg.Attachments = store
	}
	cfg.AIProvider = strings.TrimSpace(getenv("AI_PROVIDER"))
	cfg.EmbedURL = strings.TrimSpace(getenv("EMBED_URL"))
	cfg.EmbedModel = strings.TrimSpace(getenv("EMBED_MODEL"))
	cfg.EmbedDelay = 20 * time.Second
	if v := strings.TrimSpace(getenv("EMBED_INDEX_DELAY")); v != "" {
		if d, err := time.ParseDuration(v); err != nil || d < 0 || d > time.Hour {
			bad("EMBED_INDEX_DELAY", "must be a duration between 0s and 1h, such as 20s")
		} else {
			cfg.EmbedDelay = d
		}
	}
	if cfg.EmbedURL != "" {
		if u, err := url.Parse(cfg.EmbedURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			bad("EMBED_URL", "must be an http or https address, such as http://embed:80")
		}
		if cfg.EmbedModel == "" {
			cfg.EmbedModel = "intfloat/multilingual-e5-small"
		}
	}
	if v := getenv("AI_DAILY_REQUESTS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			bad("AI_DAILY_REQUESTS", "must be a whole number of at least 1")
		} else {
			cfg.AIDailyRequests = n
		}
	}
	if v := getenv("AI_DAILY_TOKENS"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 1000 {
			bad("AI_DAILY_TOKENS", "must be a whole number of at least 1000")
		} else {
			cfg.AIDailyTokens = n
		}
	}
	if v := getenv("ATTACHMENT_QUOTA_BYTES"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 1<<20 {
			bad("ATTACHMENT_QUOTA_BYTES", "must be a number of bytes, at least 1048576")
		} else {
			cfg.AttachmentQuotaBytes = n
		}
	}
	cfg.GoogleClientID = getenv("GOOGLE_CLIENT_ID")
	cfg.GoogleClientSecret = getenv("GOOGLE_CLIENT_SECRET")
	if v := strings.TrimSpace(getenv("JWT_SIGNING_KEY")); v == "" {
		bad("JWT_SIGNING_KEY", "is required")
	} else if key, ok := decodeBase64Key(v); !ok {
		bad("JWT_SIGNING_KEY", "must be base64 (standard or URL alphabet)")
	} else if len(key) < minSigningKeyLen {
		bad("JWT_SIGNING_KEY", "must decode to at least 32 bytes")
	} else {
		cfg.JWTSigningKey = key
	}

	if len(errs) > 0 {
		return Config{}, errors.Join(errs...)
	}
	return cfg, nil
}

// validRedirect accepts an app redirect (a custom scheme such as notes://auth/callback) or an https
// URL; plain http only for a loopback host. Wildcards, fragments and user info are refused.
func validRedirect(entry string) bool {
	if strings.Contains(entry, "*") {
		return false
	}
	u, err := url.Parse(entry)
	if err != nil || u.Scheme == "" || u.Fragment != "" || u.User != nil || u.Opaque != "" {
		return false
	}
	switch u.Scheme {
	case "javascript", "data", "file", "vbscript":
		return false
	case "https":
		return u.Host != ""
	case "http":
		host := u.Hostname()
		return host == "localhost" || host == "127.0.0.1" || host == "::1"
	}
	return u.Host != "" || u.Path != "" // a custom scheme such as notes://auth/callback
}

func splitList(value string) []string {
	var out []string
	for _, part := range strings.Split(value, ",") {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

// LogValue lets a Config be logged without leaking secrets.
func (c Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("addr", c.Addr),
		slog.Bool("migrate_on_start", c.MigrateOnStart),
		slog.String("log_level", c.LogLevel.String()),
		slog.Int("cors_origins", len(c.CORSAllowedOrigins)),
		slog.Int("oauth_redirects", len(c.OAuthAllowedRedirects)),
		slog.Bool("google_configured", c.GoogleClientID != "" && c.GoogleClientSecret != ""),
		slog.String("min_app_version", c.MinAppVersion),
		slog.Duration("purge_interval", c.PurgeInterval),
		slog.Int("trusted_proxies", len(c.TrustedProxies)),
		slog.Bool("audit_file", c.AuditLogPath != ""),
		slog.Int64("attachment_quota_bytes", c.AttachmentQuotaBytes),
		slog.Any("attachment_store", c.Attachments),
		slog.String("ai_provider", c.AIProvider),
		slog.Bool("recall", c.EmbedURL != ""),
		slog.Any("mail", c.Mail),
		slog.Bool("sign_up_open", c.SignUpOpen),
		slog.Bool("phone_push", c.PhonePush),
	)
}

// String keeps fmt (%v, %+v, %s) from printing secrets.
func (c Config) String() string { return c.LogValue().String() }

// GoString keeps %#v from printing secrets.
func (c Config) GoString() string { return c.LogValue().String() }

// minSigningKeyLen is the shortest accepted JWT signing key, in bytes after decoding.
const minSigningKeyLen = 32

// decodeBase64Key accepts the standard or URL-safe alphabet, with or without padding.
func decodeBase64Key(value string) ([]byte, bool) {
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if key, err := enc.DecodeString(value); err == nil {
			return key, true
		}
	}
	return nil, false
}
