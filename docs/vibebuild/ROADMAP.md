# Roadmap: note
Source: project-plan (plan: project-plan/03-plan.md v5, architecture: project-plan/04-design.md v5)
Last updated: 2026-11-15 (P2 built and checked on the emulator; see p2-local-notes/STATUS.md)

Two tracks run side by side after P1: the **app track** (P2, P3a-app) and the **API track** (P3a-api). Each phase is still a separate run. The tracks meet at P3a-app, where the app connects to the real API.

| Phase | Goal | Depends on | Effort | Optional | Track | Status | Run |
|-------|------|------------|--------|----------|-------|--------|-----|
| P1 | Foundation and editor spike: monorepo, CI, Expo app, rich-text editor on Yjs, offline two-device merge proof, go/no-go | none | M | no | standard | done | p1-editor-spike |
| P2 | (app track) Local-first notes: create, edit, organize, search, delete offline; Vietnamese and English UI; sync-ready local schema | P1 | L | no | standard | done | p2-local-notes |
| P3a-api | (API track) Go + Gin + Postgres in Docker: API contract (OpenAPI) first, auth, change log, Yjs update log and live socket, delete/restore, notices, min app version, permission module (owner-only), Yjs compaction spike (RI17); replaces the P1 dev server; client-agnostic so a web app can use it | P1 | L | no | risky | done | p3a-api |
| P3a-app | (meeting point) App sign-in and sync: sync engine, outbox, change-log polling, body sync against the real API, TLS and encryption evidence | P2, P3a-api | M | no | risky | built (phone checks open) | p3a-app |
| P3b | Teams, invitations, account and team limits (API and app), backups with restore drill | P3a-api, P3a-app | M | no | risky | todo | |
| P4 | Per-note sharing and permissions: share, revoke, team removal, leave, cross-team tests | P3b | M | no | risky | todo | |
| P5 | Real-time co-editing: presence, reconnect after suspend, 2 s gate | P4 | M | no | risky | todo | |
| P6 | Images and attachments: upload, offline queue, limits, permission-checked download | P3a-app, P4 | M | yes | risky | todo | |
| P7 | Voice dictation and commands in Vietnamese and English, microphone flow | P2 | M | yes | standard | todo | |
| P8 | AI answers: summaries and questions about readable notes, cap, consent | P3a-app, P4 | M | yes | risky | todo | |
| P9 | Release: usability check, production deploy, internal distribution, runbook | P1-P5 plus included P6-P8 | S | no | standard | todo | |
