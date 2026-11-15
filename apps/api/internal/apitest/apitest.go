// Package apitest is a test client that checks every response against the OpenAPI contract: the
// status must be documented for the operation, and the JSON body must match the documented schema.
// Every integration test of the HTTP API uses it, which is the contract test of AR1.AC2.
package apitest

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/legacy"

	apidoc "note/api/api"
)

func init() {
	// kin-openapi does not know "uuid" unless told; without it a malformed id would pass.
	openapi3.DefineStringFormat("uuid", `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
}

// Client sends requests to a handler and validates the responses.
type Client struct {
	t       testing.TB
	handler http.Handler
	router  routers.Router
	// Headers are added to every request (for example Authorization or X-Client-Version).
	Headers map[string]string
	// RemoteAddr, when set, is the peer address of every request ("203.0.113.9:4000").
	RemoteAddr string
}

// New builds a client for handler.
func New(t testing.TB, handler http.Handler) *Client {
	t.Helper()
	doc, err := openapi3.NewLoader().LoadFromData(apidoc.OpenAPI)
	if err != nil {
		t.Fatalf("apitest: openapi.yaml does not load: %v", err)
	}
	// The document lists one server URL; accept any host by clearing it.
	doc.Servers = nil
	router, err := legacy.NewRouter(doc)
	if err != nil {
		t.Fatalf("apitest: openapi router: %v", err)
	}
	return &Client{t: t, handler: handler, router: router, Headers: map[string]string{}}
}

// Response is a recorded answer.
type Response struct {
	Status int
	Header http.Header
	Body   []byte
}

// JSON decodes the body into v.
func (r Response) JSON(t testing.TB, v any) {
	t.Helper()
	if err := json.Unmarshal(r.Body, v); err != nil {
		t.Fatalf("response is not the expected JSON (%v): %s", err, r.Body)
	}
}

// Do sends a request. body may be nil, a string, []byte or a value to encode as JSON.
func (c *Client) Do(method, path string, body any, headers ...string) Response {
	c.t.Helper()
	return c.do(true, method, path, body, headers...)
}

// DoUnchecked sends a request without validating the answer against the contract (used to probe
// behaviour the contract does not describe, such as a route that does not exist).
func (c *Client) DoUnchecked(method, path string, body any, headers ...string) Response {
	c.t.Helper()
	return c.do(false, method, path, body, headers...)
}

func (c *Client) do(check bool, method, path string, body any, headers ...string) Response {
	c.t.Helper()
	var reader io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		reader = strings.NewReader(b)
	case []byte:
		reader = bytes.NewReader(b)
	default:
		raw, err := json.Marshal(b)
		if err != nil {
			c.t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if c.RemoteAddr != "" {
		req.RemoteAddr = c.RemoteAddr
	}
	if reader != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range c.Headers {
		req.Header.Set(k, v)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	c.handler.ServeHTTP(rec, req)
	resp := Response{Status: rec.Code, Header: rec.Header(), Body: rec.Body.Bytes()}
	if check {
		c.validate(req, resp)
	}
	return resp
}

func (c *Client) validate(req *http.Request, resp Response) {
	c.t.Helper()
	route, params, err := c.router.FindRoute(req)
	if err != nil {
		c.t.Errorf("apitest: %s %s is not in the contract: %v", req.Method, req.URL.Path, err)
		return
	}
	input := &openapi3filter.RequestValidationInput{
		Request: req, PathParams: params, Route: route,
		Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc, ExcludeRequestBody: true},
	}
	out := &openapi3filter.ResponseValidationInput{
		RequestValidationInput: input, Status: resp.Status, Header: resp.Header,
		Options: &openapi3filter.Options{IncludeResponseStatus: true},
	}
	out.SetBodyBytes(resp.Body)
	if err := openapi3filter.ValidateResponse(context.Background(), out); err != nil {
		c.t.Errorf("apitest: %s %s answered %d, which does not match the contract: %v\nbody: %s",
			req.Method, req.URL.Path, resp.Status, err, resp.Body)
	}
}
