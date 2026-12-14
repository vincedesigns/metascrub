# MetaScrub

Expo app that strips EXIF/GPS/XMP/C2PA metadata from JPEG, PNG and WebP photos on-device.

## Run it
```
npx create-expo-app@latest metascrub --template blank-typescript
cd metascrub
npx expo install expo-image-picker expo-file-system expo-media-library expo-sharing expo-status-bar
```
Then copy `App.tsx`, `app.json` (merge the plugins and iOS permission strings) and the `src/` folder into the project, and run:
```
npx expo start
```
Open it with Expo Go, or build a dev client for production-like permission prompts.

Notes:
- `expo-file-system/legacy` is the SDK 54+ import path. On SDK 53 or older, import from `expo-file-system` instead.
- iPhone HEIC photos: the picker usually converts to JPEG, but if you see "format not supported", set `preferredAssetRepresentationMode` on the picker.
