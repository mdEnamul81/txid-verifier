# TXID Verifier

Android project repository and automated debug APK build.

## Build the APK

1. Upload the Android source archive to the repository root with the exact name `txid-android.zip`.
2. GitHub Actions starts automatically when that ZIP is added or replaced.
3. Open the **Actions** tab and select **Build Android APK**.
4. When the run succeeds, open the run and download the `txid-verifier-apk` artifact.

You can also start a build manually from **Actions → Build Android APK → Run workflow**.

## Important

The source ZIP is not currently present in this repository. The workflow is configured, but an APK cannot be built until the Android project ZIP is uploaded. The workflow produces a debug APK, not a signed release APK.
