package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"note/api/internal/apitest"
)

type fakePinger struct{ err error }

func (f fakePinger) Ping(context.Context) error { return f.err }

func TestHealthIsReadyOnlyWhenTheDatabaseAnswers(t *testing.T) {
	cases := []struct {
		name   string
		pinger Pinger
		status int
		body   string
	}{
		{"ready", fakePinger{}, http.StatusOK, `"status":"ready"`},
		{"database down", fakePinger{err: errors.New("dial tcp postgres://user:hunter2@db: refused")}, http.StatusServiceUnavailable, `"status":"unavailable"`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newEnv(t, func(d *Deps) { d.DB = tc.pinger })
			resp := apitest.New(t, env.engine).Do(http.MethodGet, "/health", nil)
			if resp.Status != tc.status {
				t.Fatalf("status = %d, want %d", resp.Status, tc.status)
			}
			if !strings.Contains(string(resp.Body), tc.body) {
				t.Fatalf("body = %s, want it to contain %s", resp.Body, tc.body)
			}
			if strings.Contains(string(resp.Body), "hunter2") || strings.Contains(env.logs.String(), "hunter2") {
				t.Fatalf("a driver error leaked")
			}
		})
	}
}

func TestVersionAndContractEndpoints(t *testing.T) {
	env := newEnv(t, func(d *Deps) { d.ServerVersion = "9.9.9"; d.MinAppVersion = "1.0.0" })
	c := apitest.New(t, env.engine)
	var v struct {
		ServerVersion    string `json:"server_version"`
		MinClientVersion string `json:"min_client_version"`
	}
	resp := c.Do(http.MethodGet, "/version", nil)
	resp.JSON(t, &v)
	if resp.Status != 200 || v.ServerVersion != "9.9.9" || v.MinClientVersion != "1.0.0" {
		t.Errorf("version: %d %s", resp.Status, resp.Body)
	}
	spec := c.Do(http.MethodGet, "/openapi.yaml", nil)
	if spec.Status != 200 || !strings.Contains(string(spec.Body), "openapi: 3.0.3") {
		t.Errorf("openapi.yaml: %d", spec.Status)
	}
}
