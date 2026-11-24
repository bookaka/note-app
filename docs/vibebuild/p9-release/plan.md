# P9 release: what is ready and what needs the user

Inputs: ROADMAP P9 (usability check with 3 first-time users, production deploy, internal
distribution, runbook, re-run of the P3a and P5 measurements). Prepared on 2026-11-24 without any
outward action: nothing is deployed, uploaded or published.

## Ready
| Item | Where |
|------|-------|
| Runbook (first deploy, every release, daily backups and drill, restore, incidents) | `docs/runbook.md` |
| Server deploy config (draft, Fly.io, region `sin`) | `apps/api/deploy/fly/fly.toml` |
| App build profiles (development client, internal preview, production) | `apps/mobile/eas.json` |
| Usability check script (R1.AC3) | `usability-check.md` |
| Compose stack, image, volumes, backup and restore drill verified with Docker | `progress.md` |
| Measurements to re-run (regression): sync R2.AC1 (`pnpm sync:e2e`), live 2 s gate (Go live test + `co-edit.e2e.ts`) | `progress.md` |

## Needs the user (blocking the release)
1. Host and database provider (cost); domain.
2. Accounts: Expo EAS, Apple Developer, Google Play (internal tracks).
3. App name and bundle id (replacing "Note Spike" / `dev.note.spike`).
4. A git repository (CI has never run; the working agreement says no commits).
5. Three first-time users for the usability check, and running it with them.
6. Phone checks still open since P1-P8 (Vietnamese Telex/VNI typing, dictation, pickers, presence,
   background/foreground) on a development build.
7. Optional: the AI provider (P8) and the consent wording.
