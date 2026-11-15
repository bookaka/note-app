// Package apidoc embeds the API contract: the OpenAPI document and the live socket protocol. They
// are the source of truth; code is tested against them (see internal/httpapi/contract_test.go).
package apidoc

import _ "embed"

// OpenAPI is the OpenAPI 3.0 document served at /openapi.yaml.
//
//go:embed openapi.yaml
var OpenAPI []byte

// LiveProtocol describes the WebSocket frames and close codes.
//
//go:embed live-protocol.md
var LiveProtocol []byte
