# Administrator security setup

## Required GitHub Actions secrets

In **GitHub → Settings → Secrets and variables → Actions**, configure:

- `CLOUDFLARE_API_TOKEN` — deploy Workers and apply D1 migrations.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID.
- `GEMINI_API_KEY` — Gemini Developer API key.
- `SESSION_SECRET` — independent random secret, at least 32 characters. Keep it stable; changing it makes existing encrypted TOTP secrets unreadable.

For first-time administrator creation only, temporarily add:

- `ADMIN_BOOTSTRAP_TOKEN` — a separate high-entropy random token. Do not reuse the session secret or any account password.

Never paste any secret into ChatGPT, source files, issues, or commits.

## Deploy

Run **Actions → Deploy J-Test Cloudflare Worker → Run workflow** on `jtest-full-platform-hardening`. The workflow applies the D1 migrations, stores Worker secrets, then deploys the Worker.

## Create the first administrator (only if the database has no admin)

The bootstrap endpoint is disabled unless `ADMIN_BOOTSTRAP_TOKEN` exists as a Worker secret. It also refuses to run if an admin already exists and is rate-limited. Send one HTTPS POST to:

`/api/auth/bootstrap-admin`

JSON body:

```json
{
  "token": "<ADMIN_BOOTSTRAP_TOKEN>",
  "phone": "+992XXXXXXXXX",
  "password": "<unique password of at least 14 characters>",
  "firstName": "<first name>",
  "lastName": "<last name>"
}
```

Use your deployed Worker origin and keep the request private. Do not send the token or password in chat. After the first admin is created, remove `ADMIN_BOOTSTRAP_TOKEN` from GitHub repository secrets and delete the Worker secret with Wrangler (`wrangler secret delete ADMIN_BOOTSTRAP_TOKEN`). Future deployments do not require this one-time token.

If an administrator already exists, do not call bootstrap. Sign in with that administrator account.

## Mandatory administrator TOTP

After admin login, the admin console blocks other admin APIs until TOTP is enabled. Select **Create 2FA secret**, add the displayed key to an authenticator app (TOTP, SHA-1, six digits, 30-second period), then enter the current code to enable it.

After enrollment, every administrator login requires the current six-digit TOTP code in addition to the password. The secret is encrypted at rest using `SESSION_SECRET`. Keep `SESSION_SECRET` backed up securely and never rotate it casually.

This implementation currently uses TOTP; offline recovery codes and self-service recovery are not implemented. If the authenticator is lost, recovery requires a controlled operator procedure against the database. Do not disable 2FA by editing client state.
