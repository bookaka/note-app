// Command api is the note server: the HTTP API (api/openapi.yaml), the live socket (api/live-protocol.md),
// the compaction worker, the purge job and the cleanup loop, plus the operator subcommands
// `api admin bootstrap|reset-password|account-limit|remove-user|replay-audit|storage-check` and `api healthcheck` (used by the container probe). See README.md.
package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"note/api/internal/account"
	"note/api/internal/admin"
	"note/api/internal/agent"
	"note/api/internal/ai"
	"note/api/internal/attachments"
	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/comments"
	"note/api/internal/config"
	"note/api/internal/db"
	"note/api/internal/diagnostics"
	"note/api/internal/folders"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/links"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/mail"
	"note/api/internal/mcp"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/oauth"
	"note/api/internal/permission"
	"note/api/internal/push"
	"note/api/internal/recall"
	"note/api/internal/serve"
	"note/api/internal/shares"
	"note/api/internal/signup"
	"note/api/internal/teams"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	if len(os.Args) > 2 && os.Args[1] == "admin" && os.Args[2] == "storage-check" {
		os.Exit(runStorageCheck(os.Args[3:], os.Stdout, os.Stderr)) // needs no database
	}
	if len(os.Args) > 1 && os.Args[1] == "admin" {
		os.Exit(runAdmin(os.Args[2:]))
	}
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		// The message names variables only, never their values.
		fmt.Fprintf(os.Stderr, "configuration error:\n%v\n", err)
		os.Exit(2)
	}
	log := logx.New(os.Stdout, cfg.LogLevel)
	log.Info("configuration loaded", "config", cfg)
	if err := run(cfg, log); err != nil {
		log.Error("server stopped", "error_class", fmt.Sprintf("%T", err), "reason", err.Error())
		os.Exit(1)
	}
}

func run(cfg config.Config, log *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if cfg.MigrateOnStart {
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		log.Info("migrations applied")
	} else if err := db.CheckEmbedded(); err != nil {
		return err
	}

	accounts := auth.NewPGAccounts(pool)
	sessions, err := auth.NewPGSessions(pool, cfg.JWTSigningKey, time.Now)
	if err != nil {
		return err
	}
	// Every signed-in request (and every live socket's auth frame) verifies its access token with the
	// same key and checks its session through a short cache; the revoke listener below makes the
	// cache forget ended sessions.
	tokens, err := auth.NewTokens(cfg.JWTSigningKey, time.Now)
	if err != nil {
		return err
	}
	alive := auth.NewAliveCache(sessions, auth.AliveCacheTTL)
	boss, err := auth.NewBossHandler(accounts, sessions, auth.BcryptCost)
	if err != nil {
		return err
	}
	flows := auth.NewPGFlows(pool)
	// Set below, before the server takes requests; the Google sign-up records its accounts there.
	var auditLog *audit.Logger
	googleCfg := auth.GoogleConfig{
		Issuer: cfg.GoogleIssuer, ClientID: cfg.GoogleClientID, ClientSecret: cfg.GoogleClientSecret,
		CallbackURL: cfg.GoogleCallbackURL(), AllowedRedirects: cfg.OAuthAllowedRedirects,
	}
	if cfg.SignUpOpen {
		// An open server also takes sign-ups through Google: Google has confirmed the address.
		googleCfg.SignUp = func(ctx context.Context, email, subject string) (*auth.User, error) {
			u, err := accounts.CreateWithIdentity(ctx, "google", email, subject)
			if err == nil {
				auditLog.Event("account_created", map[string]string{"user_id": u.ID, "actor": "google"})
			}
			return u, err
		}
	}
	google := auth.LazyGoogle(googleCfg, accounts, flows)
	authz := permission.New()
	noteSvc := notes.New(pool, authz)
	folderSvc := folders.New(pool, authz)
	bodySvc := bodysync.New(pool, authz, yjs.New())
	compactor := bodysync.NewCompactor(pool, authz, yjs.New(), log)
	bodySvc.OnCompactionDue(compactor.Enqueue)
	go compactor.Run(ctx)
	if n, err := compactor.ScanOnStartup(ctx); err != nil {
		log.Warn("compaction startup scan failed", "error_class", fmt.Sprintf("%T", err))
	} else if n > 0 {
		log.Info("notes queued for compaction", "count", n)
	}
	hub := live.New(live.Config{
		MinAppVersion:  cfg.MinAppVersion,
		OriginPatterns: originHosts(cfg.CORSAllowedOrigins),
	}, tokens, alive, bodySvc, log) // sockets sign in like requests, then follow their session
	hub.AddRevokeObserver(alive) // before Listen: no announcement is missed
	// Presence frames name people by their email (P5).
	hub.SetDirectory(func(ctx context.Context, userID string) (string, error) {
		u, err := accounts.FindByID(ctx, userID)
		if err != nil {
			return "", err
		}
		return u.Email, nil
	})
	if err := hub.Listen(ctx, pool); err != nil {
		return err
	}
	auditOut, err := openAuditFile(cfg.AuditLogPath)
	if err != nil {
		return err
	}
	if auditOut != nil {
		defer auditOut.Close()
	}
	// One audit logger for the whole server: stdout, plus the audit file when one is set.
	auditLog = audit.New(auditWriter(os.Stdout, cfg.AuditLogPath, auditOut))
	lifecycleSvc := lifecycle.New(pool, authz, bodySvc, auditLog, log)
	folderSvc.SetAudit(auditLog)
	hub.SetRecoverer(lifecycleSvc.RecoverUpdate)
	lifecycleSvc.SetNotifier(hub)
	teamSvc := teams.New(pool, authz, auditLog)
	teamSvc.SetShareNotifier(hub)
	accountSvc := account.New(pool, authz, teamSvc, auditLog)
	shareSvc := shares.New(pool, authz, auditLog)
	shareSvc.SetNotifier(hub)
	blobs, err := openBlobStore(ctx, cfg, log)
	if err != nil {
		return err
	}
	attachmentSvc := attachments.New(pool, authz, blobs, cfg.AttachmentQuotaBytes)
	// AI answers (P8): the provider is a strategy chosen by AI_PROVIDER; unset means off.
	aiProvider, err := ai.NewProvider(cfg.AIProvider, os.Getenv)
	if err != nil {
		return err
	}
	aiSvc := ai.New(pool, authz, yjs.New(), aiProvider, ai.Caps{Requests: cfg.AIDailyRequests, Tokens: cfg.AIDailyTokens})
	// Asking your notes: passages and vectors made by the embedding service next to the API (nothing
	// leaves this machine). Without EMBED_URL the route is not mounted and nothing is indexed.
	var recallSearcher *recall.Searcher
	if cfg.EmbedURL != "" {
		embedder := recall.NewHTTPEmbedder(cfg.EmbedURL, cfg.EmbedModel)
		recallSearcher = recall.NewSearcher(pool, embedder)
		aiSvc.WithRetriever(recallSearcher) // the chat answers from the passages that search finds
		every := min(15*time.Second, max(cfg.EmbedDelay/2, time.Second))
		go recall.NewIndexer(pool, bodySvc, embedder, log, cfg.EmbedDelay).Run(ctx, every)
	}
	go purgeLoop(ctx, lifecycleSvc, cfg.PurgeInterval, log)
	go sweepLoop(ctx, attachmentSvc, log)
	go cleanupLoop(ctx, flows, noteSvc, log)
	// Agent access (MCP): the sign-in for agents, the endpoint, and the "connected apps" routes.
	var agentGrants httpapi.AgentGrants
	var agentAuth *oauth.Server
	if cfg.MCPEnabled {
		// Google sign-in on the consent page reuses the app's Google flow. The page it returns to must
		// be among OAUTH_ALLOWED_REDIRECTS, so it is offered only when it is.
		var providers []oauth.Provider
		googleReturn := strings.TrimRight(cfg.PublicBaseURL, "/") + "/oauth/authorize/google/callback"
		switch {
		case cfg.GoogleClientID == "":
		case slices.Contains(cfg.OAuthAllowedRedirects, googleReturn):
			providers = append(providers, oauth.GoogleProvider{Flow: google})
		default:
			log.Warn("Google sign-in for agents is off: add the address below to OAUTH_ALLOWED_REDIRECTS", "address", googleReturn)
		}
		agentAuth, err = oauth.New(oauth.Config{
			BaseURL: cfg.PublicBaseURL, Resource: strings.TrimRight(cfg.PublicBaseURL, "/") + "/mcp", Secret: cfg.JWTSigningKey,
			TrustedProxies: cfg.TrustedProxies, Providers: providers,
		}, oauth.NewPGStore(pool), accounts, auth.NewThrottle(time.Now), auditLog, log, time.Now)
		if err != nil {
			return err
		}
		agentGrants = agentAuth
		go oauthCleanupLoop(ctx, oauth.NewPGStore(pool), log)
	}
	userItems := useritems.New(pool)
	// Web Push reminders for closed web pages: only with VAPID keys.
	var pushSvc httpapi.PushService
	if cfg.VAPIDPublicKey != "" {
		svc := push.New(push.NewPGStore(pool), push.VAPID{
			Subject: cfg.VAPIDSubject, PublicKey: cfg.VAPIDPublicKey, PrivateKey: cfg.VAPIDPrivateKey,
		}, cfg.VAPIDPublicKey, log)
		pushSvc = svc
		go svc.Run(ctx, 30*time.Second)
	}
	// Links by email (sign-up, forgotten password): only with a mail service.
	var signupSvc httpapi.SignupService
	if cfg.Mail.Host != "" {
		svc := signup.New(pool, mail.SMTP{
			Host: cfg.Mail.Host, Port: cfg.Mail.Port, Username: cfg.Mail.Username, Password: cfg.Mail.Password, From: cfg.Mail.From,
		}, cfg.WebURL, cfg.SignUpOpen, auditLog, log)
		signupSvc = svc
		defer svc.Wait() // an email on its way is finished before the pool closes
		go emailLinkCleanupLoop(ctx, svc, log)
	}
	// Push notifications for the phone app, through Expo's push service.
	var phoneSvc httpapi.PhoneService
	if cfg.PhonePush {
		svc := push.NewPhones(push.NewPGStore(pool), push.Expo{AccessToken: cfg.ExpoAccessToken}, log)
		phoneSvc = svc
		go svc.Run(ctx, 10*time.Second)
	}
	linkSvc := links.New(links.NewPGStore(pool), noteSvc, bodySvc)
	linkSvc.SetWebURL(cfg.WebURL)
	apiHandler := httpapi.NewHandler(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: version,
		MinAppVersion: cfg.MinAppVersion, CORSAllowedOrigins: cfg.CORSAllowedOrigins,
		TrustedProxies: cfg.TrustedProxies,
		Auth: &httpapi.AuthDeps{
			Accounts: accounts, Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: boss,
			Flows: flows, Google: google, Limiter: auth.NewLimiter(time.Now, 20, time.Minute),
			RefreshLimiter: auth.NewLimiter(time.Now, 30, time.Minute),
			Pool:           pool, Audit: auditLog,
		},
		Account:     accountSvc,
		Notes:       noteSvc,
		Body:        bodySvc,
		Live:        hub,
		Lifecycle:   lifecycleSvc,
		Notices:     notices.New(pool),
		Folders:     folderSvc,
		Teams:       teamSvc,
		Shares:      shareSvc,
		Attachments: attachmentSvc,
		AI:          aiSvc,
		Recall:      recallSearcher,
		Comments:    comments.New(pool, authz),
		UserItems:   userItems,
		Agents:      agentGrants,
		Push:        pushSvc,
		Phones:      phoneSvc,
		Signup:      signupSvc,
		Links:       linkSvc,
		Diagnostics: diagnostics.New(pool),
	})
	handler := apiHandler
	if cfg.MCPEnabled {
		backend := agent.New(noteSvc, folderSvc, bodySvc, lifecycleSvc, userItems, yjs.New())
		if recallSearcher != nil {
			backend.SetSearcher(recallSearcher)
		}
		mcpHandler := mcp.New(mcp.Config{BaseURL: cfg.PublicBaseURL, Version: version}, agentAuth, backend, auditLog, log, time.Now)
		mux := http.NewServeMux()
		mux.Handle("/mcp", mcpHandler)
		mux.Handle("/oauth/", agentAuth.Handler())
		mux.Handle("/.well-known/", agentAuth.Handler())
		mux.Handle("/", apiHandler)
		handler = mux
		log.Info("agent access is on", "endpoint", strings.TrimRight(cfg.PublicBaseURL, "/")+"/mcp")
	}

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second, // a slow body cannot hold a connection open (the live socket clears it)
		IdleTimeout:       120 * time.Second,
	}
	errs := make(chan error, 1)
	go func() { errs <- server.ListenAndServe() }()
	log.Info("listening", "addr", cfg.Addr)

	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
		log.Info("shutting down")
		return serve.Graceful(server, hub.Shutdown, serve.ShutdownTimeout)
	}
}

// emailLinkCleanupLoop removes email links past their time, every ten minutes.
func emailLinkCleanupLoop(ctx context.Context, svc *signup.Service, log *slog.Logger) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := svc.DeleteExpired(ctx); err != nil {
				log.Warn("cleanup of email links failed", "error_type", fmt.Sprintf("%T", err))
			}
		}
	}
}

// oauthCleanupLoop removes agent sign-in requests, codes and grants past their time, every ten minutes.
func oauthCleanupLoop(ctx context.Context, store oauth.Store, log *slog.Logger) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := store.DeleteExpired(ctx, time.Now()); err != nil {
				log.Warn("agent sign-in cleanup failed", "error_type", fmt.Sprintf("%T", err))
			}
		}
	}
}

// originHosts turns allowed browser origins (https://app.example.com) into the host patterns the
// socket library matches against the Origin header.
func originHosts(origins []string) []string {
	var out []string
	for _, o := range origins {
		if u, err := url.Parse(o); err == nil && u.Host != "" {
			out = append(out, u.Host)
		}
	}
	return out
}

// purgeLoop purges deleted notes whose restore window ended, every interval, using database time.
func purgeLoop(ctx context.Context, svc *lifecycle.Service, every time.Duration, log *slog.Logger) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now, err := svc.DatabaseNow(ctx)
			if err != nil {
				log.Warn("purge job cannot read the database clock", "error_type", fmt.Sprintf("%T", err))
				continue
			}
			if n, err := bodysync.PruneVersions(ctx, svc.Pool()); err != nil {
				log.Warn("pruning old versions failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("old note versions removed", "count", n)
			}
			if n, err := svc.PurgeDue(ctx, now); err != nil {
				log.Warn("purge job failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("deleted notes purged", "count", n)
			}
		}
	}
}

// sweepLoop deletes stored attachment bytes no note refers to any more (after a purge), hourly.
func sweepLoop(ctx context.Context, svc *attachments.Service, log *slog.Logger) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := svc.Sweep(ctx, time.Now()); err != nil {
				log.Warn("attachment sweep failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("unreferenced attachment files removed", "count", n)
			}
		}
	}
}

// idempotencyKeyTTL is how long a stored answer to an Idempotency-Key is kept.
const idempotencyKeyTTL = 7 * 24 * time.Hour

// cleanupLoop removes expired Google flows, login codes and old idempotency answers every ten minutes.
func cleanupLoop(ctx context.Context, flows *auth.PGFlows, noteSvc *notes.Service, log *slog.Logger) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := flows.DeleteExpired(ctx, time.Now()); err != nil {
				log.Warn("cleanup of expired sign-in records failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("expired sign-in records removed", "count", n)
			}
			if n, err := noteSvc.DeleteOldIdempotencyKeys(ctx, time.Now().Add(-idempotencyKeyTTL)); err != nil {
				log.Warn("cleanup of old idempotency keys failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("old idempotency keys removed", "count", n)
			}
		}
	}
}

// runAdmin runs an operator command (bootstrap, reset-password). It needs only DATABASE_URL (no
// JWT_SIGNING_KEY: reset-password ends sessions in the database and announces it, and the server
// closes their sockets). Audit lines go to stderr so stdout carries only the human message.
func runAdmin(args []string) int {
	databaseURL, err := config.DatabaseURL(os.Getenv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "configuration error:\n%v\n", err)
		return 2
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, databaseURL)
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	defer pool.Close()
	path := os.Getenv("AUDIT_LOG_PATH")
	auditOut, err := openAuditFile(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	if auditOut != nil {
		defer auditOut.Close()
	}
	env := admin.NewEnv(pool, audit.New(auditWriter(os.Stderr, path, auditOut)))
	return admin.Run(ctx, env, args, os.Stdin, os.Stdout, os.Stderr)
}

// openAuditFile opens the audit file for appending (nil when no path is set). The file lives
// outside the database, so the audit lines survive a restore and can be replayed (design D16).
func openAuditFile(path string) (*os.File, error) {
	if path == "" {
		return nil, nil
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, fmt.Errorf("AUDIT_LOG_PATH: the audit file cannot be opened for appending")
	}
	return f, nil
}

// auditWriter is where audit lines go: the stream, and also the audit file when one is open.
func auditWriter(stream io.Writer, path string, file *os.File) io.Writer {
	if path == "" || file == nil {
		return stream
	}
	return io.MultiWriter(stream, file)
}

// healthURL turns the listen address into a local URL for the container health probe.
func healthURL(addr string) string {
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "http://127.0.0.1:8080/health"
	}
	switch host {
	case "", "0.0.0.0", "::":
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/health"
}

// healthcheck is used by the container health probe (the image has no curl).
func healthcheck() int {
	client := &http.Client{
		Timeout:   3 * time.Second,
		Transport: &http.Transport{Proxy: nil},
	}
	resp, err := client.Get(healthURL(os.Getenv("API_ADDR")))
	if err != nil {
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
