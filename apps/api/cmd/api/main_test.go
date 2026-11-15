package main

import "testing"

func TestHealthURLNormalisesTheListenAddress(t *testing.T) {
	cases := map[string]string{
		"":               "http://127.0.0.1:8080/health",
		"127.0.0.1:8080": "http://127.0.0.1:8080/health",
		"0.0.0.0:8080":   "http://127.0.0.1:8080/health",
		":9090":          "http://127.0.0.1:9090/health",
		"[::]:9090":      "http://127.0.0.1:9090/health",
		"localhost:7000": "http://localhost:7000/health",
	}
	for addr, want := range cases {
		if got := healthURL(addr); got != want {
			t.Errorf("healthURL(%q) = %q, want %q", addr, got, want)
		}
	}
}
