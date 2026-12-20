# J-Test full-platform implementation plan

This document is the acceptance checklist for the full J-Test release. A feature is not complete until its server-side behavior, UI, migration, automated tests, and Android/web delivery are verified.

## Current implementation status (2026-12-20)

Implemented on `jtest-full-platform-hardening` and covered by the backend CI type-check/build/Worker dry-run:
- Server-issued HttpOnly/Secure/SameSite sessions, logout/revocation, bcrypt password hashing with legacy-hash upgrade, and login/registration throttling.
- Server-side question selection and grading, answer-to-question validation, time-limit enforcement, and one-time session finalization.
- Ownership checks for manager test editing, private-test reads, profile fields, and retake workflows.
- Administrator TOTP enrollment/login challenge with encrypted secret storage, plus a one-time first-admin bootstrap endpoint.
- J AI guest endpoint and Cloudflare deployment workflow.

Not yet production-accepted:
- No deployed Cloudflare Worker/D1 environment has been verified; production migrations and Gemini requests remain untested.
- TOTP recovery codes, password/account recovery, complete audit logging, and a full endpoint authorization matrix remain outstanding.
- No real-device Android installation/flow test or production signing has been completed.
- The current APK is a debug build; it is not a production-signed release.

Do not interpret the checklist below as complete merely because a feature exists in source. Mark an item complete only after production integration and the required tests/manual verification.

## Release principles
- Preserve the five-subject question bank and A–F/FX grading, including full retake after FX.
- Preserve autosave, per-result history deletion, readable answer explanations (including matching questions), correct answer shuffling, Russian/Tajik/English UI, duplicate detection, online bank updates, and offline student practice.
- Never expose answer keys to student clients before a session is completed.
- Never ship demo credentials, hardcoded passwords, or client-side role checks as security controls.
- Administrative actions require server-verified permissions.
- Anti-cheat signals are risk indicators, not proof; no system can prevent screenshots or external devices.

## P0 — Security and account foundation
- [ ] Remove hardcoded administrator login and rotate/revoke the exposed credential.
- [ ] Replace custom password hashing with bcrypt/Argon2-compatible hashing; migrate safely and force resets where required.
- [ ] Add server-issued HttpOnly, Secure, SameSite sessions; expiry, revocation, logout, and CSRF protection.
- [ ] Add rate limits, login throttling, generic authentication errors, input validation, and security headers.
- [ ] Enforce authorization middleware on every private endpoint. Never trust client-supplied userId, role, resetBy, or reviewedBy.
- [ ] Enforce student, manager, administrator roles with least privilege.
- [ ] Restrict profile updates to the authenticated user's allowed fields.
- [ ] Restrict user lists, bans, role changes, test management, sessions, and retake actions to authorized roles.
- [ ] Grade on the server; do not return correct answers during an active test.
- [ ] Add audit logs for authentication, role changes, bans, test publication, retake decisions, and sensitive operations.
- [ ] Add administrator two-step verification (TOTP, recovery codes, secure enrollment and recovery).
- [ ] Add secure account recovery and password-change flows.

## P1 — Accounts and user experience
- [ ] Registration, login, logout, guest practice, profile, avatar, password change, account recovery.
- [ ] Session/device list and revoke-other-sessions controls.
- [ ] Account status, ban reason, support and appeal request flow.
- [ ] Preferences: language, theme, notifications, accessibility.

## P2 — Management and content administration
- [ ] Admin dashboard with user, test, session, grade, and activity summaries.
- [ ] Manager/admin-only test editor: create, edit, clone, archive, delete, preview, schedule, publish/unpublish.
- [ ] Question editor for single-choice, multiple-choice, matching, and supported question types.
- [ ] Bulk import/export with validation, preview, error report, and rollback.
- [ ] Test version history, immutable published versions, and rollback.
- [ ] Exact and near-duplicate detection with review queue.
- [ ] Online bank updates with versioned manifests, integrity checks, staged rollout, and rollback.
- [ ] Moderation queue for user-submitted tests and content.

## P3 — Assessment integrity and academic workflows
- [ ] Server-authoritative exam sessions, timing, answer submission, scoring, and finalization.
- [ ] Randomized question/option order with stable per-session mapping for matching questions.
- [ ] Autosave and safe resume after app restart or network interruption.
- [ ] FX triggers the existing mandatory full-retake rule.
- [ ] Result history with individual deletion where policy permits; retain required audit records.
- [ ] Clear answer review after completion, including matching pairs and explanations.
- [ ] Retake requests, appeals, manager review, and audited administrator override.
- [ ] Anti-cheat event logging: backgrounding, repeated focus loss, suspicious timing, session/device anomalies.
- [ ] Server-side score integrity and tamper-resistant event history.

## P4 — Analytics and operations
- [ ] Student progress, subject trends, attempts, completion, and grade distribution.
- [ ] Privacy-aware admin analytics and filters.
- [ ] Audit log viewer/export for authorized administrators.
- [ ] Health checks, structured logs, error monitoring, database backups, migration/rollback runbooks.
- [ ] Unit, API authorization-matrix, integration, migration, duplicate-detection, grading, and end-to-end tests.
- [ ] CI fails on type, lint, test, dependency/security, and Android build failures.

## P5 — Delivery
- [ ] Android APK remains a first-class deliverable, not an HTML-only replacement.
- [ ] Build APK and backend from the same verified source revision.
- [ ] Versioned changelog, checksums, release checklist, install/update instructions.
- [ ] Verify installation and critical flows on a real Android device before claiming device testing.
- [ ] Configure production secrets and Cloudflare D1/R2 deployment; never commit secrets.

## Deployment prerequisites
Production authentication, administrator 2FA, and server-authoritative exams require a deployed backend, configured database migrations, HTTPS domain, and secret/backup configuration. Provision the first administrator through a one-time audited deployment procedure, never a public default credential.

## Completion rule
No item is complete based only on UI presence or a successful compile. Require implementation, automated verification, and documented manual testing where appropriate.
