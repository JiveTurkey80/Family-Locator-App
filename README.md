# Family Locator (Expo Development Build)

Standalone Android & iOS client for the Home Assistant `family-locator` integration using the OwnTracks HTTP/JSON protocol with on-device `libsodium` (`crypto_secretbox_easy`) end-to-end encryption.

> **Important:** This app uses native `libsodium` bindings (`react-native-libsodium`), SQLite (`expo-sqlite`), and background location services (`expo-location` + `expo-task-manager`). It requires an **Expo Development Build** or EAS Build and will **not** run in Expo Go.

## Quick Start

```bash
npm install
npx expo prebuild
```

### Run Locally
```bash
# Android
npx expo run:android

# iOS (macOS)
npx expo run:ios
```

### EAS Builds (`eas.json`)
- **Android Preview APK (sideload):**
  ```bash
  eas build --profile preview --platform android
  ```
- **iOS TestFlight / Production:**
  ```bash
  eas build --profile production --platform ios
  ```
