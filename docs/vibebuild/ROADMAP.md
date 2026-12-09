# Roadmap: note
Source: project-plan (plan: project-plan/03-plan.md v5, architecture: project-plan/04-design.md v5)
Last updated: 2026-11-25 (P14 UI redesign built on Android; P3b to P8, P10 to P12 built; P9 prepared, waiting for the user)

Two tracks run side by side after P1: the **app track** (P2, P3a-app) and the **API track** (P3a-api). Each phase is still a separate run. The tracks meet at P3a-app, where the app connects to the real API.

| Phase | Goal | Depends on | Effort | Optional | Track | Status | Run |
|-------|------|------------|--------|----------|-------|--------|-----|
| P1 | Foundation and editor spike: monorepo, CI, Expo app, rich-text editor on Yjs, offline two-device merge proof, go/no-go | none | M | no | standard | done | p1-editor-spike |
| P2 | (app track) Local-first notes: create, edit, organize, search, delete offline; Vietnamese and English UI; sync-ready local schema | P1 | L | no | standard | done | p2-local-notes |
| P3a-api | (API track) Go + Gin + Postgres in Docker: API contract (OpenAPI) first, auth, change log, Yjs update log and live socket, delete/restore, notices, min app version, permission module (owner-only), Yjs compaction spike (RI17); replaces the P1 dev server; client-agnostic so a web app can use it | P1 | L | no | risky | done | p3a-api |
| P3a-app | (meeting point) App sign-in and sync: sync engine, outbox, change-log polling, body sync against the real API, TLS and encryption evidence | P2, P3a-api | M | no | risky | built (phone checks open) | p3a-app |
| P3b | Teams, invitations, account and team limits (API and app), backups with restore drill | P3a-api, P3a-app | M | no | risky | built (docker and phone checks open) | p3b-teams |
| P4 | Per-note sharing and permissions: share, revoke, team removal, leave, cross-team tests | P3b | M | no | risky | built (phone checks open) | p4-sharing |
| P5 | Real-time co-editing: presence, reconnect after suspend, 2 s gate | P4 | M | no | risky | built (phone checks open) | p5-live |
| P6 | Images and attachments: upload, offline queue, limits, permission-checked download | P3a-app, P4 | M | yes | risky | built (phone checks open) | p6-attachments |
| P7 | Voice dictation and commands in Vietnamese and English, microphone flow | P2 | M | yes | standard | built (phone checks open) | p7-voice |
| P8 | AI answers: summaries and questions about readable notes, cap, consent | P3a-app, P4 | M | yes | risky | built, provider open | p8-ai |
| P9 | Release: usability check, production deploy, internal distribution, runbook | P1-P5 plus included P6-P8 | S | no | standard | prepared (needs the user) | p9-release |
| P10 | Version history, reminders, home-screen to-do widgets (Android, iOS) | P3a, P4 | M | no | standard | built (iOS widget needs a macOS/EAS build) | p10-history-reminders-widgets |
| P11 | Everyday features: pin/recent, file-name search, export/share, templates, phone lock, live cursors, Google sign-in in the app, comments and mentions | P4, P5, P10 | M | no | standard | built | p11-everyday-features |
| P12 | Follow-ups: check to-dos on the widget, reminders/pins/templates synced between a person's devices, on-device OCR for search | P10, P11 | M | no | standard | built (iOS parts not built) | p12-follow-ups |
| P13 | Web version | P3a-P5 | L | no | standard | first slice built (offline use checked; sync not run against a server) | p13-web |
| P14 | UI redesign and day checklist: tabs, tasks with time, reminders, languages, themes, glass | P10-P12 | L | no | standard | built (Android; iOS not built) | p14-ui-redesign |
