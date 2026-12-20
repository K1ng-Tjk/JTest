# J AI (Gemini) setup

J AI is an embedded, guest-accessible study assistant in the J-Test React app and Android WebView app. Users do not need a Google/Gemini account or a J-Test account to ask questions. The Android app still works offline for tests; J AI requires an internet connection.

## One-time setup in the project owner's accounts

The Gemini API key must be stored as a Cloudflare Worker secret. Never put it in the APK, browser code, Git source, or a Vite `VITE_*` variable.

In the GitHub repository, open **Settings → Secrets and variables → Actions** and add these repository secrets:

- `CLOUDFLARE_API_TOKEN` — token with permission to deploy Workers, update D1 migrations, and use the project's configured R2 binding.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID.
- `GEMINI_API_KEY` — Gemini Developer API key created in the project owner's Google AI Studio account.
- `SESSION_SECRET` — independent random secret with at least 32 characters; keep it stable because it encrypts administrator TOTP secrets.

For first-time admin provisioning only, temporarily add `ADMIN_BOOTSTRAP_TOKEN`. Follow [Administrator security setup](./ADMIN_SECURITY_SETUP.md), then remove the token after creating the first administrator.

Then open **Actions → Deploy J-Test Cloudflare Worker → Run workflow** and run it on the `jtest-full-platform-hardening` branch. The workflow installs dependencies, applies remote D1 migrations, stores the Gemini and session-encryption secrets (and the optional one-time admin bootstrap token) as Worker secrets, and deploys the Worker plus static app.

Do not send any of these secrets in chat or commit them to Git. The workflow transfers the Gemini key directly from GitHub Actions to Cloudflare's secret store.

The Worker defaults to `gemini-3.8-flash`. To override it, set a server-side `GEMINI_MODEL` variable/secret to a model ID enabled for the Gemini Developer API project.

## Android one-time setup

After the deployment workflow succeeds, open the Worker in Cloudflare's dashboard and copy its public HTTPS `workers.dev` origin. In the Android app, open **J AI**, paste that origin into **J-Test server address**, and tap **Save address**. The app stores only this server origin on that device. Do not paste the Gemini API key into the app.

The React web app uses its own same-origin API route and does not need the Android server-address setting.

## Guest limits and privacy

- No Google account or J-Test registration is required for J AI.
- The Gemini key is sent only from the Worker to Google in the `x-goog-api-key` header.
- The guest endpoint has D1-backed per-IP limits: 8 requests per minute and 50 requests per UTC day.
- Login attempts are throttled per IP and phone; registration attempts are throttled per IP.
- Each request accepts at most 10 messages, 2,000 characters per message, and 8,000 characters total.
- Model output is capped at 1,200 tokens.
- Chat history is stored locally on the device/browser only; it is not written to the J-Test database.
- These limits reduce abuse but do not guarantee zero provider charges. Check the Google AI Studio project's quota and billing settings before enabling the key.
- J AI is an educational helper. Verify important answers.

## Release boundary

The source integration and Android UI are in this branch. The feature becomes live only after the repository secrets are configured, the deployment workflow succeeds, and the Android Worker origin is saved on the device.
