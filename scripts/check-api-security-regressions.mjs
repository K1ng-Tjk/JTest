import fs from 'node:fs';
import assert from 'node:assert/strict';

const api = fs.readFileSync('src/api/index.ts', 'utf8');
const checks = [
  ['session cookie is HttpOnly and Secure', /jtest_session=\$\{token\}; HttpOnly; Secure; SameSite=Lax/],
  ['session token is hashed before database lookup', /SHA-256[\s\S]{0,180}authSessions/],
  ['expired sessions are rejected', /session\.expiresAt <= now\(\)/],
  ['banned accounts are rejected', /!user \|\| user\.isBanned/],
  ['admins must enroll TOTP before admin APIs', /user\.role === "admin" && !user\.adminTotpEnabled/],
  ['session creation binds user to authenticated principal', /const userId = c\.get\("authUser"\)\.id/],
  ['session completion checks ownership', /session\.userId !== c\.get\("authUser"\)\.id/],
  ['session completion is one-time', /eq\(schema\.testSessions\.status, "in_progress"\)/],
  ['history endpoint restricts requested user', /requestedUser !== user\.id/],
  ['manager/admin permissions protect test editing', /managerOrAdmin && !\["admin", "manager"\]\.includes\(user\.role\)/],
  ['manager edits only own tests', /targetTest\.authorId !== user\.id/],
  ['admin-only endpoints have role gate', /adminOnly && user\.role !== "admin"/],
  ['message reads bind user identity', /c\.req\.query\("userId"\) !== user\.id/],
  ['message deletion checks participant ownership', /message\.senderId !== user\.id && message\.receiverId !== user\.id/],
  ['exam resets are admin-only', /path === "\/api\/exam-resets" && method === "POST" && user\.role !== "admin"/],
  ['retake review is admin-only', /path === "\/api\/retake-requests" && method === "GET" && !c\.req\.query\("userId"\)/],
  ['retake review is single-transition', /eq\(schema\.retakeRequests\.status, "pending"\)/],
  ['user API responses exclude password and TOTP secrets', /adminTotpSecret: __, adminTotpPendingSecret: ___, \.\.\.safeUser/g],
];

for (const [label, pattern] of checks) {
  assert.match(api, pattern, `Security regression: ${label}`);
  console.log(`PASS: ${label}`);
}
console.log(`PASS: ${checks.length} source-level security regression guards. These are static checks, not a substitute for live API integration tests.`);
