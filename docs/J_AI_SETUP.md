# J AI (Gemini) setup

J AI is an embedded, guest-accessible study assistant in the J-Test React app and Android WebView app. Users do not need a Google/Gemini account or a J-Test account to ask questions. The Android app still works offline for tests; J AI requires an internet connection.

## One-time server setup

The Gemini API key must be stored as a Cloudflare Worker secret. Never put it in the APK, browser code, GitHub source, or a Vite `VITE_*` variable.

1. Create a Gemini API key in the Google AI Studio account that will own the API usage.
2. In a trusted terminal, from the repository root, run:

   ```sh
   bunx wrangler secret put GEMINI_API_KEY
   ```

3. Paste the key only into Wrangler's secure prompt. Do not send the key in chat or commit it to Git.
4. Apply the D1 migration and deploy the Worker:

   ```sh
   bunx wrangler d1 migrations apply DB --remote
   bunx wrangler deploy
   ```

The Worker defaults to `gemini-3.8-flash`. To override the model, set a server-side `GEMINI_MODEL` variable/secret to a model ID enabled for the Gemini Developer API project.

## Android one-time setup

After deployment, copy the public HTTPS origin of the J-Test Worker (for example, the account's `workers.dev` origin). In the Android app, open **J AI**, paste that origin into **J-Test server address**, and tap **Save address**. The app stores only this server origin on that device. Do not paste the Gemini API key into the app.

The React web app uses its own same-origin API route and does not need the Android server-address setting.

## Guest limits and privacy

- No Google account or J-Test registration is required for J AI.
- The Gemini key is sent only from the Worker to Google in the `x-goog-api-key` header.
- The guest endpoint has D1-backed per-IP limits: 8 requests per minute and 50 requests per UTC day.
- Each request accepts at most 10 messages, 2,000 characters per message, and 8,000 characters total.
- Model output is capped at 1,200 tokens.
- Chat history is stored locally on the device/browser only; it is not written to the J-Test database.
- The limits are abuse controls, not a guarantee of zero provider charges. Check the Google AI Studio project's quota and billing settings before enabling the key.
- J AI is an educational helper. Verify important answers.

## Release boundary

The source integration and Android UI are in this branch. The feature becomes live only after the Worker secret is configured, the D1 migration is applied remotely, the Worker is deployed, and the Android server origin is set on the device.
