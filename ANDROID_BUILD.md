# J-Test Android build

Application version: **20.12.2026**  
Question bank: **845 questions across 5 subjects**.

The Android application loads the bundled offline test app from
`android/app/src/main/assets/index.html`. Progress and grade history use
Android WebView DOM storage on the device.

## Build APK

The GitHub Actions workflow **Build J-Test Android APK** builds a debug APK
for Android. It runs automatically when the Android project changes on branch
`jtest-android-2026-12-20`, or can be started manually from Actions.

After a successful run, download the artifact named
`J-Test-Android-20.12.2026`. The APK is an unsigned debug build suitable for
testing and installation after allowing installation from the chosen file
manager. A signed release APK requires a separately configured signing key;
never commit that key or its passwords to the repository.

## Local build

Install JDK 17, Android SDK platform 35, Build Tools 35.0.0 and Gradle 8.9,
then run:

```sh
gradle --no-daemon -p android assembleDebug
```

Output: `android/app/build/outputs/apk/debug/app-debug.apk`.
