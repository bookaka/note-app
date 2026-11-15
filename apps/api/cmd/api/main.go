// Command api is the note server: the HTTP API (api/openapi.yaml), the live socket (api/live-protocol.md),
// the compaction worker, the purge job and the cleanup loop, plus the operator subcommands
// `api admin bootstrap|reset-password` and `api healthcheck` (used by the container probe). See README.md.
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"note/api/internal/admin"
	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/bodysync"
	"note/api/internal/config"
	"note/api/internal/db"
	"note/api/internal/folders"
	"note/api/internal/httpapi"
	"note/api/internal/lifecycle"
	"note/api/internal/live"
	"note/api/internal/logx"
	"note/api/internal/notes"
	"note/api/internal/notices"
	"note/api/internal/permission"
	"note/api/internal/serve"
	"note/api/internal/yjs"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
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
	google := auth.LazyGoogle(auth.GoogleConfig{
		Issuer: cfg.GoogleIssuer, ClientID: cfg.GoogleClientID, ClientSecret: cfg.GoogleClientSecret,
		CallbackURL: cfg.GoogleCallbackURL(), AllowedRedirects: cfg.OAuthAllowedRedirects,
	}, accounts, flows)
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
	if err := hub.Listen(ctx, pool); err != nil {
		return err
	}
	lifecycleAudit := audit.New(os.Stdout)
	lifecycleSvc := lifecycle.New(pool, authz, bodySvc, lifecycleAudit, log)
	folderSvc.SetAudit(lifecycleAudit)
	hub.SetRecoverer(lifecycleSvc.RecoverUpdate)
	lifecycleSvc.SetNotifier(hub)
	go purgeLoop(ctx, lifecycleSvc, cfg.PurgeInterval, log)
	go cleanupLoop(ctx, flows, noteSvc, log)
	handler := httpapi.NewHandler(httpapi.Deps{
		DB: pool, Tokens: tokens, Sessions: alive, Logger: log, ServerVersion: version,
		MinAppVersion: cfg.MinAppVersion, CORSAllowedOrigins: cfg.CORSAllowedOrigins,
		TrustedProxies: cfg.TrustedProxies,
		Auth: &httpapi.AuthDeps{
			Accounts: accounts, Store: sessions, Throttle: auth.NewThrottle(time.Now), Boss: boss,
			Flows: flows, Google: google, Limiter: auth.NewLimiter(time.Now, 20, time.Minute),
			RefreshLimiter: auth.NewLimiter(time.Now, 30, time.Minute),
			Pool:           pool, Audit: audit.New(os.Stdout),
		},
		Notes:     noteSvc,
		Body:      bodySvc,
		Live:      hub,
		Lifecycle: lifecycleSvc,
		Notices:   notices.New(pool),
		Folders:   folderSvc,
	})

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
			if n, err := svc.PurgeDue(ctx, now); err != nil {
				log.Warn("purge job failed", "error_type", fmt.Sprintf("%T", err))
			} else if n > 0 {
				log.Info("deleted notes purged", "count", n)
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
	env := &admin.Env{Pool: pool, Audit: audit.New(os.Stderr)}
	return admin.Run(ctx, env, args, os.Stdin, os.Stdout, os.Stderr)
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
