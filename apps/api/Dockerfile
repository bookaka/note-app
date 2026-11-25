# Images are pinned by tag and digest (recorded in docs/vibebuild/p3a-api/build-log.md).
# Build stage: static binary, no cgo.
FROM golang:1.26-alpine@sha256:a2012b4a1d1f9f7e9f44e0d39b805a901e856b1dd80b4e6ee4338db547050308 AS build
WORKDIR /src
COPY go.mod go.sum ./
# go.mod replaces github.com/Deln0r/ygo with this copy (see third_party/ygo/NOTE-LOCAL-CHANGES.md).
COPY third_party ./third_party
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api
# An empty directory for the audit file (AUDIT_LOG_PATH). A named volume mounted there takes the
# directory's owner on first use, so the non-root server can append to it.
RUN mkdir -p /out/audit /out/attachments

# Run stage: no shell, no package manager, non-root user (65532).
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --from=build /out/api /api
COPY --from=build --chown=65532:65532 /out/audit /var/log/note
COPY --from=build --chown=65532:65532 /out/attachments /var/lib/note/attachments
USER nonroot:nonroot
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=4s --retries=10 CMD ["/api", "healthcheck"]
ENTRYPOINT ["/api"]
