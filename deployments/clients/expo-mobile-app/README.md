# CommandAGI mobile (Expo)

The phone app. Its home screen (`app/index.tsx`) is the **workbench** in a `react-native-webview` — the same client the
browser and the desktop app load; it is not a second frontend. Around it are old commandagi's native pieces, kept as
they were: the local Expo modules in `modules/` (`commandagi-a11y`, `-display`, `-edge`, `-health`, `-hid`, `-robot`,
`-sensors`), the iOS ReplayKit broadcast extension (`targets/ScreenBroadcast`, `plugins/withScreenBroadcast.js`), the
BLE bridge (`src/bleBridge.ts`), worker mode (`app/robot.tsx`, `src/worker.ts`), jobs, captures and settings. In the
new ontology the phone is a device with channels (camera, screen, sensors, HID relay, a USB servo arm); worker mode is
how those channels are served.

- The workbench URL is `src/config.ts` `getWorkbenchUrl`: a URL saved in Settings → advanced, else `expo.extra.workbenchUrl`
  (`app.json`, or `COMMANDAGI_WORKBENCH_URL` at start/build time through `app.config.ts`), else the hosted workbench.
- The WebView stays on the workbench's origin. Other http(s) links open in the system browser; `commandagi://` deep
  links go to the app; other schemes are refused. Only pages on that origin can use the bridges.
- **Deep links.** `commandagi://thread/abc` and `commandagi://open/app/marketplace` (the OS, a notification) open the app
  answering that route in a workbench pane: `app/+native-intent.ts` rewrites the system path before expo-router matches
  it (`src/workbench/deeplink.ts`); the phone's own screens (`commandagi://jobs`, `settings`, …) stay native and the
  sign-in callback is left to the auth session. Android minSdk is 26 (Health Connect's floor). `scripts/android-smoke.mjs`
  drives an install, launch and these links on an emulator through adb (CI: `mobile-build.yml` `android-smoke`).
- **Languages.** The workbench's nine locales are declared to the OS (`expo.locales`, `plugins/withLocales.js`:
  iOS `CFBundleLocalizations`, Android `localeConfig`), so the per-app language setting lists the app. The app name
  and the iOS permission prompts are in `locales/<locale>.json`; the native modules' Android strings in
  `modules/*/android/src/main/res/values-<qualifier>/`; the store listings in `store/text/<locale>/`. The web view
  follows the workbench's own locale. The native screens' words are `l10n('phone.ui.<words>', 'English')` over
  `messages/<locale>.json` (`src/i18n.ts`; `scripts/workbench/phone-i18n.mjs` keeps them whole), and
  `src/direction.ts` lays them out right to left in ar (`docs/regions.md` § labels).
- Android back walks the page history before leaving the app; iOS gets the back/forward swipe.
- Camera and microphone in the page are asked of the person by the OS (the WebView's default prompt). Google sign-in
  inside an embedded WebView is blocked by Google; sign-in goes through the system browser (`src/oauth.ts`).
- **Bundled offline mode is not implemented.** The later route is to ship the static build
  (`deployments/platform/cloudflare/workbench-web/dist`) as app assets and serve it from a local origin; the bridges
  stay the same.

## Fumbl, the member flow that is the product

Fumbl is mobile-app first (the owner's direction of 2026-10-25; `companies/fumbl/charter.md` § mobile app first). Its
member flow is native in this app, not a page in the WebView:

- `app/fumbl/index.tsx` is the gate: what the member does next comes from the server's `/fumbl/me` and
  `src/fumbl/flow.ts` § `stepFor` — sign in, join (a date of birth, then the state's notice as a click-through), the age
  check (Stripe Identity in the system browser; the app never sees the document), the profile, or the tabs.
- `app/fumbl/(tabs)/` are the three bottom tabs: browse (a swipe likes or passes; report and block one tap from the
  card), matches, and me (pause, my reports, export, delete, sign out, the legal pages).
- `app/fumbl/chat/[id].tsx` is a conversation; report and block are in its header. `app/fumbl/report.tsx` names a
  reason, an optional note and, in a conversation, the last messages a reviewer may read.
- `src/fumbl/api.ts` is the member's client for `/fumbl/*`, with no native import, so the journey test drives the same
  code: `src/fumbl/journey.test.ts` runs joining, the age gate, a match, a conversation, report, block and deletion
  against the api worker's real Fumbl routes (`src/test-support/fumbl-server.ts`), standing in only for sign-in and
  Stripe's webhook. `pnpm --filter @commandagi/expo-mobile-app test` runs it.
- A match or a new message tells the member in the app and on the phone. Fumbl notices carry `data.fumbl` (the
  conversation) and never a message's text; `src/push.ts` § `routeForNotification` opens it, and every such notice is
  the server's (`data/fumbl.ts` § `tell`), in-app and push only, never by text or email.
- Deep links: `commandagi://fumbl` and `commandagi://fumbl/chat/<id>` stay native (`src/workbench/deeplink.ts`).
- There are no profile photos at launch (charter § the launch decisions): the camera path waits for image screening.

## run

```sh
pnpm install                                         # from the repository root (this is a workspace package)
pnpm --filter @commandagi/host-core build
pnpm --filter @commandagi/expo-mobile-app typecheck
pnpm --filter @commandagi/expo-mobile-app test       # jest (src/**/*.test.ts)
pnpm workbench:test                                  # includes src/workbench/bridge.test.mjs
pnpm --filter @commandagi/expo-mobile-app export     # Metro bundles for Android + iOS into dist/ (no device, no account)
pnpm --filter @commandagi/expo-mobile-app android    # local dev build: Android SDK required
node scripts/build-android.mjs --release             # a local APK, no Expo account (prebuild + Gradle; docs/releases.md)
pnpm --filter @commandagi/expo-mobile-app ios        # local dev build: macOS + Xcode required
```

Expo Go cannot load the local native modules; use a development build (`build:dev`, EAS). Store/device builds need
the Expo account (`owner: commandagi`) and, for iOS, the Apple developer account.

## the two bridges

**`window.commandagi`** (`src/bridge.ts`, injected before the page loads): `isMobile`, `platform`, `region`,
`openWorkerMode()`, `openNativeJobs()`, `openNativeCaptures()`, `openNativeSettings()`, `ble.*` (proxies
`react-native-ble-plx`), `currentWifiSsid()`, `setFullScreen(on)`.

**The workbench file bridge** (`src/workbench/bridge.ts`, `src/workbench/files.ts`). Web → native, from an explicit user
action in the page:

```js
window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'save', id, name, mime, base64 }))
window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'open', id, accept: ['application/json'] }))
```

- `id`: any string (<= 64 chars) the page uses to match the reply.
- `save`: `name` is a file name (folders are stripped), `mime` optional, `base64` the bytes (<= 32 MiB decoded). The app
  writes a cache copy and opens the OS share sheet; the person chooses where it goes.
- `open`: shows the OS document picker; `accept` is optional MIME types.

Native → web, one reply per request:

```js
window.addEventListener('commandagi-native', (e) => e.detail)
// { id, type: 'save', ok: true, completion: 'unknown' }   share sheet closed; saved or dismissed is not known
// { id, type: 'open', ok: true, canceled: true }
// { id, type: 'open', ok: true, canceled: false, file: { name, mime, size, base64 } }
// { id, type, ok: false, error }
```
