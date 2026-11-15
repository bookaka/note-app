package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func brokenProvider(t *testing.T, delay time.Duration) (*httptest.Server, *int32) {
	t.Helper()
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		time.Sleep(delay)
		http.Error(w, "down", http.StatusServiceUnavailable)
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func TestLazyGoogleIsOffWithoutSettings(t *testing.T) {
	get := LazyGoogle(GoogleConfig{}, newMemDirectory(), newMemFlows())
	if _, err := get(context.Background()); !errors.Is(err, ErrGoogleNotConfigured) {
		t.Errorf("got %v", err)
	}
}

func TestLazyGoogleRunsOneDiscoveryAtATimeAndRemembersAFailure(t *testing.T) {
	srv, hits := brokenProvider(t, 200*time.Millisecond)
	cfg := GoogleConfig{Issuer: srv.URL, ClientID: "id", ClientSecret: "secret", CallbackURL: "http://localhost/cb"}
	get := LazyGoogle(cfg, newMemDirectory(), newMemFlows())

	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := get(context.Background()); err == nil {
				t.Error("an unreachable provider must be an error")
			}
		}()
	}
	wg.Wait()
	if n := atomic.LoadInt32(hits); n != 1 {
		t.Errorf("%d discovery calls for 10 simultaneous requests, want 1", n)
	}
	start := time.Now()
	if _, err := get(context.Background()); err == nil || time.Since(start) > 100*time.Millisecond {
		t.Errorf("a recent failure must be answered at once (%v, %v)", err, time.Since(start))
	}
	if n := atomic.LoadInt32(hits); n != 1 {
		t.Errorf("the failure is remembered for a few seconds, yet %d calls were made", n)
	}
}

func TestLazyGoogleWaitersGiveUpWithTheirOwnContext(t *testing.T) {
	srv, _ := brokenProvider(t, 500*time.Millisecond)
	cfg := GoogleConfig{Issuer: srv.URL, ClientID: "id", ClientSecret: "secret", CallbackURL: "http://localhost/cb"}
	get := LazyGoogle(cfg, newMemDirectory(), newMemFlows())
	go func() { _, _ = get(context.Background()) }() // takes the discovery
	time.Sleep(50 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := get(ctx)
	if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 300*time.Millisecond {
		t.Errorf("a waiter must stop when its own context ends: %v after %v", err, time.Since(start))
	}
}

func TestLazyGoogleCachesASuccess(t *testing.T) {
	g := newGoogleEnv(t)
	cfg := GoogleConfig{Issuer: g.idp.Issuer(), ClientID: g.idp.ClientID, ClientSecret: g.idp.ClientSecret, CallbackURL: "http://localhost/cb"}
	get := LazyGoogle(cfg, g.dir, g.store)
	first, err := get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	second, err := get(context.Background())
	if err != nil || first != second {
		t.Errorf("a built flow is reused: %v", err)
	}
}
