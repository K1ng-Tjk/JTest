# J-Test Android build

Application version: **20.12.2026.3** (versionCode 4)  
Question bank: **845 source records across 5 subjects**. The bank contains 22 exact duplicate questions; the app identifies and filters them in practice and answer-review screens, so students see **823 unique questions**.

The Android application includes a Russian, Tajik and English interface selector and bundles the complete offline question bank in a WebView shell. The application can run the bundled study tests without an internet connection. Online bank updates use the repository's `tests.json` file. Importing PDF/DOCX files requires internet access for the document-reading libraries; TXT import works offline.

## Download

After a successful GitHub Actions run, the workflow publishes a prerelease with an installable, debug-signed APK:

- [Latest J-Test Android releases](https://github.com/K1ng-Tjk/JTest/releases)
- [Build workflow](https://github.com/K1ng-Tjk/JTest/actions/workflows/android-apk.yml)

Open the latest release and download **app-debug.apk**. The APK is a debug build intended for exam preparation and testing. Android may ask permission to install apps from the selected browser or file manager.

The Actions artifact named `J-Test-Android-20.12.2026` is also retained for 30 days.

## Build and validation

The workflow validates the embedded JSON, all 845 question records, answer-key references, duplicate-question signatures, matching-question structure, grade boundaries (including FX), answer randomization, retake wiring, and inline JavaScript syntax before building.

It uses JDK 17, Android SDK platform 35, Build Tools 35.0.0 and Gradle 8.9.

## Local build

Install JDK 17, Android SDK platform 35, Build Tools 35.0.0 and Gradle 8.9, then run:

```sh
node scripts/validate-jtest.mjs
gradle --no-daemon -p android assembleDebug
```

Output: `android/app/build/outputs/apk/debug/app-debug.apk`.

## Important

This is an offline study app. It is not a secure server-hosted examination platform: answer keys are bundled in the APK so students can practise offline. Do not use this offline build to administer a high-stakes proctored exam. A production exam system needs authenticated server-side grading and role enforcement.

The student APK hides HTML export, question-bank export and test-import controls. It is intended for student practice; it does not provide authenticated manager/admin accounts or two-factor authentication. The offline bank contains answer keys locally, so this build is not suitable for secure proctored examinations.

The debug APK is signed with the standard debug key. A separately signed production release requires a protected signing key configured in GitHub Actions; never commit signing keys or passwords to the repository.

## J AI

The Android WebView build includes a guest-accessible J AI chat screen. Gemini/Google sign-in is not required. The assistant needs internet access and a deployed J-Test Worker. After the Worker is configured, open J AI in the app and save the public HTTPS Worker origin in the server-address field. Never put the Gemini API key in the APK. See [J AI setup](docs/J_AI_SETUP.md). Until the Worker secret, remote D1 migration and deployment are complete, J AI cannot return live model responses.
