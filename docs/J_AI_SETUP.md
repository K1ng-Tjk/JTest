# J AI (Gemini) setup

J AI is an embedded study assistant in the J-Test React application. The browser and Android client must never contain the Gemini API key.

## Required server configuration

Configure the Cloudflare Worker secret:

```sh
wrangler secret put GEMINI_API_KEY
```

Paste the key from Google AI Studio only into the secret prompt. Do not commit it to Git, place it in Vite variables, or add it to Android assets.

Optional model override:

```sh
wrangler secret put GEMINI_MODEL
```

Use a model ID enabled for the Google Gemini Developer API account. If omitted, the Worker currently defaults to `gemini-2.5-flash`.

Then deploy the Worker using the repository's normal Cloudflare deployment process. Until the secret is configured and the Worker is deployed, the UI returns a clear “not configured” response.

## Behavior and limits

- J AI uses the authenticated J-Test API session; users do not need a separate Google/Gemini account.
- The API key is sent only from the Worker to Google in the `x-goog-api-key` header.
- Each request accepts at most 10 conversation messages, 2,000 characters per message, and 8,000 characters total.
- Model output is capped at 1,200 tokens.
- Provider quota and billing limits still apply. Configure usage limits/alerts in the Google project.
- Conversation messages are held in the page's memory and are not saved to J-Test history.
- J AI is an educational helper; verify important answers.

## Important release note

The React J-Test application and the legacy standalone Android WebView asset are separate front ends. This integration adds J AI to the React application. The Android APK must be rebuilt and connected to the deployed API origin before this feature can be called from the APK.
