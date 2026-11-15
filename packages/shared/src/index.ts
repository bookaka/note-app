/**
 * Shared package (P1 spike).
 * Everything here is PROVISIONAL (spike schema, rule PB1). It is not the product schema.
 */
export * from "./base64";
export * from "./bridge";
export * from "./doc-schema";
// Types generated from the Go server's OpenAPI contract (apps/api/api/openapi.yaml).
export type { components, operations, paths } from "./api.generated";
