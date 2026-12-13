/**
 * The native bridge the mobile WebView injects into the web app as `window.commandagi` — the mobile
 * sibling of the Electron desktop preload. The web app feature-detects this object to behave as an
 * app, not a website (no cookie banner, app-first home, LHS nav), to apply surface-specific
 * compliance (iOS Apple-payment rules — keyed on `platform === "ios"`), and to reach the phone's
 * native screens the web can't render itself (the jobs-supplier + settings screens, and Worker mode).
 * Worker mode is reachable directly via `openWorkerMode()` (a standalone "be a worker now" session) as
 * well as by accepting a job (app/jobs.tsx). Messages flow one way, web → native, over
 * `window.ReactNativeWebView.postMessage`; native routes them to the matching Expo screen (see
 * app/index.tsx).
 *
 * Injected *before* page content so `window.commandagi` exists by the time React hydrates and the
 * web decides surface-specific UI.
 */

/** Message types the web bridge can post to native. Keep in sync with the handler in app/index.tsx. */
export type BridgeMessage =
  | { type: "openNativeSettings" }
  | { type: "openNativeJobs" }
  | { type: "openNativeCaptures" }
  | { type: "openWorkerMode" }
  /** The web app's CINEMA mode asking the PHONE to put its own bars away (docs: the web
   *  `hooks/useHostChrome.ts`). Deliberately not `requestFullscreen`: in a WebView that request is
   *  routed to the host's `onShowCustomView` — the video-player path — and a computer surface that
   *  expects taps, keys and a stable element rect must not go through it. */
  | { type: "setFullScreen"; on: boolean }
  | { type: "rpc"; id: number; method: string; args: unknown[] };

/**
 * Build the JS injected into the WebView (a string evaluated in the page) that defines
 * `window.commandagi`. `platform` is the real OS (`Platform.OS`) so the web can apply the
 * iOS-specific Apple App Store payment rules precisely (Android is treated distinctly). `region` is
 * the embodiment's ISO-3166 region (a proxy for the App Store storefront) so the web can apply Apple's
 * jurisdiction-specific external-payment *allowances* (US / EU-EEA / KR) precisely — it also rides
 * the User-Agent (see app/index.tsx) so the gating happens server-side at SSR with no flash. The phone's
 * account key is not exposed: the workbench signs in through its own account door.
 */
export function nativeBridgeJs(
  platform: "ios" | "android",
  region?: string | null,
): string {
  const platformLiteral = JSON.stringify(platform);
  const regionLiteral = region ? JSON.stringify(region) : "null";
  return `
(function () {
  if (window.commandagi) return;
  function post(type, extra) {
    try {
      var m = { type: type };
      if (extra) for (var k in extra) m[k] = extra[k];
      window.ReactNativeWebView.postMessage(JSON.stringify(m));
    } catch (e) {}
  }

  // Async RPC: web → native (postMessage) and native → web (injected __cagiResolve / __cagiNotify).
  // Backs the BLE bridge + currentWifiSsid; native side is app/index.tsx + src/bleBridge.ts.
  var seq = 0, pending = {}, notifyCbs = {};
  function rpc(method, args) {
    var id = ++seq;
    return new Promise(function (res, rej) {
      pending[id] = { res: res, rej: rej };
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "rpc", id: id, method: method, args: args || [] })); }
      catch (e) { rej(e); }
    });
  }
  window.__cagiResolve = function (id, ok, payload) {
    var p = pending[id]; if (!p) return; delete pending[id];
    ok ? p.res(payload) : p.rej(new Error(payload || "bridge error"));
  };
  window.__cagiNotify = function (sub, payload) {
    var cb = notifyCbs[sub]; if (cb) cb(payload);
  };

  window.commandagi = {
    isMobile: true,
    platform: ${platformLiteral},
    region: ${regionLiteral},
    openNativeSettings: function () { post("openNativeSettings"); },
    openNativeJobs: function () { post("openNativeJobs"); },
    openNativeCaptures: function () { post("openNativeCaptures"); },
    openWorkerMode: function () { post("openWorkerMode"); },
    // BLE transport for in-WebView camera pairing (proxies react-native-ble-plx).
    ble: {
      scan: function (s, t) { return rpc("ble.scan", [s, t]); },
      connect: function (i) { return rpc("ble.connect", [i]); },
      disconnect: function (i) { return rpc("ble.disconnect", [i]); },
      read: function (i, s, c) { return rpc("ble.read", [i, s, c]); },
      write: function (i, s, c, b) { return rpc("ble.write", [i, s, c, b]); },
      subscribe: function (i, s, c, cb) {
        return rpc("ble.subscribe", [i, s, c]).then(function (sub) { notifyCbs[sub] = cb; return sub; });
      },
      unsubscribe: function (sub) { delete notifyCbs[sub]; return rpc("ble.unsubscribe", [sub]); },
    },
    currentWifiSsid: function () { return rpc("wifi.ssid", []); },
    // Sign in with a provider in the system's auth session (src/oauth.ts runSignIn). Resolves to the app's access
    // token, or null when the person closes the session; the page trades the token for its session.
    signInWith: function (provider) { return rpc("auth.signIn", [provider]); },
    // Cinema: hide/restore the phone's own status bar and the WebView's top safe-area inset. The web
    // app has already withdrawn its header, nav and docks by the time this arrives.
    setFullScreen: function (on) { post("setFullScreen", { on: !!on }); return Promise.resolve(); },
  };
  window.dispatchEvent(new Event("commandagi:ready"));
})();
true;
`;
}

/** Which native side answers an RPC from the page: the auth session, or the BLE bridge (which also answers `wifi.*`). */
export function rpcTarget(method: unknown): "auth" | "ble" {
  return typeof method === "string" && method.startsWith("auth.") ? "auth" : "ble";
}

/** The embodiment's ISO-3166 region (e.g. "US"), parsed from the runtime locale. Null if undetectable. */
export function embodimentRegion(): string | null {
  try {
    const loc = new Intl.DateTimeFormat().resolvedOptions().locale || "";
    const m = loc.match(/[-_]([A-Za-z]{2})(?:[-_]|$)/);
    return m ? m[1]!.toUpperCase() : null;
  } catch {
    return null;
  }
}
