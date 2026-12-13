/**
 * Home — the CommandAGI WORKBENCH in a WebView: the same client the browser and the desktop app load (tabs, split
 * panes, regions, editors, apps), so the phone gets it without a second frontend and without a competing native tab
 * bar. The URL is the hosted workbench (src/config.ts getWorkbenchUrl).
 *
 * It injects the `window.commandagi` native bridge (src/bridge.ts) so the page can reach the phone's native
 * superpowers — **Worker mode** (camera streaming), the BLE transport, the native jobs-supplier + settings screens —
 * and answers the workbench's file bridge (src/workbench/bridge.ts: `save` → the OS share sheet, `open` → the
 * OS document picker). Only pages on the workbench's origin may use either bridge; every other http(s) link opens
 * in the system browser.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import { useRouter, useLocalSearchParams } from "expo-router";
import * as Linking from "expo-linking";
import Constants from "expo-constants";
import { getWorkbenchUrl } from "@/config";
import { nativeBridgeJs, embodimentRegion, rpcTarget, type BridgeMessage } from "@/bridge";
import { webviewPadding } from "@/webviewInset";
import { providerId, runSignIn } from "@/oauth";
import {
  openLinkScript,
  openLinkUrl,
  originOf,
  parseRequest,
  replyScript,
  sameOrigin,
  type BridgeReply,
} from "@/workbench/bridge";
import { open as openDocument, save as saveDocument } from "@/workbench/files";
import { createBleBridge, type BleBridge } from "@/bleBridge";
import { reportCrash } from "@/diagnostics";
import { getStorefrontCountry } from "../modules/commandagi-sensors";
import { l10n } from "@/i18n";

/** ios | android — feeds the surface flag + the iOS-only Apple payment compliance gating in the web. */
const PLATFORM: "ios" | "android" = Platform.OS === "android" ? "android" : "ios";

/** Jurisdiction for Apple's payment rules: the App Store **storefront** country (authoritative) when
 *  available, else the embodiment locale region as a proxy. Resolved once before the WebView mounts. */
async function resolveRegion(): Promise<string | null> {
  return (await getStorefrontCountry()) ?? embodimentRegion();
}

export default function Home() {
  const router = useRouter();
  // The WebView is full-screen with no native header; where the WebView does not report the status bar as
  // a safe-area inset, the native view reserves it as a solid dark bar (src/webviewInset.ts).
  const insets = useSafeAreaInsets();
  // A tapped notification can deeplink the WebView to a specific path (e.g. /run/abc?prompt=xyz)
  // via the `to` param — used for the initial load and re-navigated on subsequent taps.
  const { to } = useLocalSearchParams<{ to?: string }>();
  const target = typeof to === "string" && to.startsWith("/") ? to : null;
  const [base, setBase] = useState<string | null>(null);
  const [injected, setInjected] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const baseRef = useRef<string | null>(null);
  const webRef = useRef<WebView>(null);
  const bleRef = useRef<BleBridge | null>(null);
  /**
   * WHETHER THE WEB APP HAS ANYWHERE TO GO BACK TO — the native half of "back exists on this surface".
   *
   * The web app used to ship its own back arrow in the header, on nine hand-picked routes, and it was
   * there to paper over this file: a full-screen WebView with no native header and, on iOS, no
   * back/forward gesture either (`allowsBackForwardNavigationGestures` defaults to false). That is a
   * native gap, and patching it in the web header meant every OTHER deep route — every file, every
   * editor, every `/app/<id>/<node>` — silently had no way back at all. Closing it here fixes all of
   * them at once and lets the web header hold one control (the drawer's) instead of two that swap.
   *
   * Kept in a ref rather than state because only the BackHandler reads it: re-rendering the WebView
   * on every navigation is exactly what you must not do to it.
   */
  const canGoBackRef = useRef(false);
  // When the WebView itself fails to load (network down, server 5xx, or the render/content process is
  // killed — the iOS WKWebView memory-pressure case), the page goes blank with no web JS to report it.
  // Track that natively so we can both surface a retry screen AND record it in the crash pipeline.
  const [loadError, setLoadError] = useState<string | null>(null);
  // The phone's half of the web app's CINEMA mode (see src/bridge.ts `setFullScreen`). Hiding the
  // system bar and dropping the top inset is ALL the native side does — the WebView keeps rendering
  // the same interactive document, which is the entire reason cinema does not go through the
  // Fullscreen API here. Reset on unmount so leaving this screen can never strand a hidden status bar.
  const [chromeless, setChromeless] = useState(false);
  useEffect(() => {
    StatusBar.setHidden(chromeless, "fade");
  }, [chromeless]);
  useEffect(() => () => StatusBar.setHidden(false, "fade"), []);
  // Lazy: only spin up the BLE manager (a native module) when the web actually asks for it.
  const getBle = useCallback((): BleBridge => {
    if (!bleRef.current)
      bleRef.current = createBleBridge((js) => webRef.current?.injectJavaScript(`${js}; true;`));
    return bleRef.current;
  }, []);

  // ── WebView native-layer failures (invisible to the web app's own error handlers) ──
  const onWebViewError = useCallback(
    (e: { nativeEvent: { description?: string; code?: number; url?: string } }) => {
      const { description, code, url } = e.nativeEvent;
      reportCrash(
        {
          name: "WebViewLoadError",
          message: `${description || "load failed"} (code ${code ?? "?"})`,
        },
        { fatal: true, source: "webview-error" },
      );
      setLoadError(description || l10n("phone.ui.this-page-couldn-t-load", "This page couldn’t load."));
    },
    [],
  );

  const onWebViewHttpError = useCallback(
    (e: { nativeEvent: { statusCode?: number; url?: string; description?: string } }) => {
      const { statusCode, url, description } = e.nativeEvent;
      const code = statusCode ?? 0;
      // Only the main document failing matters; subresource 4xx (a missing image) shouldn't blank the app.
      const isMainDoc = !!url && !!baseRef.current && url.startsWith(baseRef.current);
      if (!isMainDoc || code < 400) return;
      reportCrash(
        {
          name: "WebViewHttpError",
          message: `HTTP ${code} ${description || ""} ${url || ""}`.trim(),
        },
        { fatal: code >= 500, source: "webview-http" },
      );
      if (code >= 500) setLoadError(l10n("phone.ui.the-server-returned-an-error-code", "The server returned an error ({code}).", { code }));
    },
    [],
  );

  // Android: the WebView render process was killed (usually OOM). The view is dead — show retry.
  const onRenderProcessGone = useCallback((e: { nativeEvent: { didCrash?: boolean } }) => {
    reportCrash(
      {
        name: "WebViewProcessGone",
        message: e.nativeEvent.didCrash
          ? "render process crashed"
          : "render process killed (low memory)",
      },
      { fatal: true, source: "webview-process-gone" },
    );
    setLoadError(l10n("phone.ui.the-app-ran-low-on-memory", "The app ran low on memory and needs to reload."));
    return true; // tell RN we've handled it (don't crash the activity)
  }, []);

  // iOS: the WKWebView content process terminated (typically memory pressure). Auto-reload — it usually
  // recovers — but record it, since it's the same memory ceiling that blocks heavy editors on iPhone.
  const onContentProcessDidTerminate = useCallback(() => {
    reportCrash(
      {
        name: "WebViewContentTerminated",
        message: "WKWebView content process terminated (memory pressure)",
      },
      { fatal: false, source: "webview-content-terminated" },
    );
    webRef.current?.reload();
  }, []);

  const retry = useCallback(() => {
    setLoadError(null);
    webRef.current?.reload();
  }, []);

  /**
   * ANDROID'S SYSTEM BACK (hardware key or the edge-swipe gesture) drives the WEB history.
   *
   * Without this the gesture goes straight to the activity and closes the app — from anywhere, on the
   * first swipe, with the web app's own history untouched. iOS gets the same capability from
   * `allowsBackForwardNavigationGestures` on the WebView below; this is the Android half of the same
   * guarantee, and both exist so that "back" is a property of the SURFACE rather than something nine
   * hand-picked web routes each remembered to draw a button for.
   *
   * Returning `true` claims the event, so the app only exits once the web history is exhausted —
   * which is the platform convention, and is what the system back already does in a browser tab.
   */
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBackRef.current) return false; // nothing left in web history → let the app exit
      webRef.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    // Resolve the web origin + payment jurisdiction before mounting the WebView, so the injected bridge +
    // the User-Agent carry both; the region drives Apple's jurisdiction-specific external-payment allowances
    // server-side.
    Promise.all([
      getWorkbenchUrl(Constants.expoConfig?.extra?.workbenchUrl),
      resolveRegion(),
    ]).then(([u, reg]) => {
      if (!originOf(u)) {
        setLoadError(l10n("phone.ui.the-workbench-url-is-not-an", "The workbench URL is not an http(s) URL: {u}", { u }));
        return;
      }
      const b = u.replace(/\/$/, "");
      baseRef.current = b;
      setBase(b);
      setRegion(reg);
      setInjected(nativeBridgeJs(PLATFORM, reg));
    });
  }, []);

  // A notification tapped while the app is already running updates the `to` param — the loaded workbench opens the
  // app showing that page in a pane (no reload; the initial uri carries the one-shot `?open=` on a cold start).
  useEffect(() => {
    if (!target || !baseRef.current || !webRef.current) return;
    webRef.current.injectJavaScript(openLinkScript(target));
  }, [target]);

  const reply = useCallback(
    (r: BridgeReply) => webRef.current?.injectJavaScript(replyScript(r)),
    [],
  );

  // Web → native messages: the workbench's file bridge (save/open), and the injected bridge's native screens + RPC.
  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      // Only the workbench's own origin may use the bridges; a page it navigated to elsewhere may not.
      if (!baseRef.current || !sameOrigin(e.nativeEvent.url, baseRef.current)) return;
      let parsed: { type?: unknown; id?: unknown } | null;
      try {
        parsed = JSON.parse(e.nativeEvent.data) as { type?: unknown; id?: unknown } | null;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      if (parsed.type === "save" || parsed.type === "open") {
        const id = typeof parsed.id === "string" ? parsed.id.slice(0, 64) : undefined;
        const type = parsed.type;
        void (async () => {
          try {
            const request = parseRequest(e.nativeEvent.data);
            reply(request.type === "save" ? await saveDocument(request) : await openDocument(request));
          } catch (err) {
            reply({ id, type, ok: false, error: err instanceof Error ? err.message : String(err) });
          }
        })();
        return;
      }
      const msg = parsed as BridgeMessage;
      // RPC: the auth session (a provider sign-in) or the BLE bridge (react-native-ble-plx); then resolve the
      // web-side promise.
      if (msg.type === "rpc") {
        const { id, method, args } = msg;
        const answer =
          rpcTarget(method) === "auth"
            ? runSignIn(providerId(args?.[0])).then((tokens) => tokens?.access_token ?? null)
            : getBle().handle(method, args);
        answer
          .then(
            (payload) =>
              webRef.current?.injectJavaScript(
                `window.__cagiResolve(${id}, true, ${JSON.stringify(payload ?? null)}); true;`,
              ),
            (err) =>
              webRef.current?.injectJavaScript(
                `window.__cagiResolve(${id}, false, ${JSON.stringify(String((err && err.message) || err))}); true;`,
              ),
          );
        return;
      }
      switch (msg.type) {
        case "openNativeJobs":
          router.push("/jobs");
          break;
        case "openNativeCaptures":
          router.push("/captures");
          break;
        case "openNativeSettings":
          router.push("/settings");
          break;
        case "openWorkerMode":
          router.push("/robot");
          break;
        case "setFullScreen":
          setChromeless(!!msg.on);
          break;
      }
    },
    [router, getBle, reply],
  );

  // Stay on the workbench's origin. Other http(s) links and the app's own deep links (commandagi://, e.g. the OAuth
  // return) leave the WebView through the system; every other scheme is refused.
  const onShouldStart = useCallback((req: ShouldStartLoadRequest): boolean => {
    const b = baseRef.current;
    if (!b) return false;
    if (sameOrigin(req.url, b) || /^(about|blob|data):/i.test(req.url)) return true;
    if (/^https?:\/\//i.test(req.url) && req.isTopFrame !== false) void Linking.openURL(req.url);
    else if (req.url.startsWith("commandagi://")) void Linking.openURL(req.url);
    return false;
  }, []);

  if (loadError && !base) {
    return (
      <View style={styles.errorOverlay}>
        <Text style={styles.errorTitle}>{l10n("phone.ui.couldn-t-load", "Couldn’t load")}</Text>
        <Text style={styles.errorBody}>{loadError}</Text>
      </View>
    );
  }

  if (!base || !injected) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color="#fff" />
      </View>
    );
  }

  return (
    <View style={[styles.fill, webviewPaddingStyle(webviewPadding(Platform.OS, Platform.Version, insets, chromeless))]}>
      <WebView
        ref={webRef}
        source={{ uri: target ? openLinkUrl(base, target) : `${base}/` }}
        style={styles.web}
        // Tag the User-Agent so the web server knows the surface at SSR time (no per-user env on the
        // public server) — used to gate Apple-payment-restricted CTAs server-side on iOS, with no flash.
        applicationNameForUserAgent={`CommandAGIApp/${PLATFORM}${region ? `;${region}` : ""}`}
        // Define window.commandagi before the page's own scripts run so the web nav sees it on hydrate.
        injectedJavaScriptBeforeContentLoaded={injected}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStart}
        // A fresh navigation clears any prior failure screen (the handlers below re-set it on error).
        onLoadStart={() => setLoadError(null)}
        // Native-layer load/process failures — invisible to the web app's own crash handlers.
        onError={onWebViewError}
        onHttpError={onWebViewHttpError}
        onRenderProcessGone={onRenderProcessGone}
        onContentProcessDidTerminate={onContentProcessDidTerminate}
        // iOS: the two-finger/edge back-forward swipe, which WKWebView ships and react-native-webview
        // leaves OFF by default. This is the whole reason the web header could drop its back arrow —
        // with no native header and no gesture, a full-screen WebView had no way back at all, and the
        // arrow was a web-side patch applied to nine routes out of dozens.
        allowsBackForwardNavigationGestures
        // Feeds the Android BackHandler above. Cheap, and deliberately a ref write rather than state:
        // re-rendering the WebView on every navigation would reload it.
        onNavigationStateChange={(nav) => {
          canGoBackRef.current = nav.canGoBack;
        }}
        // The workbench origin (plus about:/blob:/data: the page makes itself); onShouldStart routes the rest.
        originWhitelist={[base, "about:*", "blob:*", "data:*", "commandagi://*"]}
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        webviewDebuggingEnabled={__DEV__}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
      />
      {loadError && (
        <View style={[styles.errorOverlay, { paddingTop: chromeless ? 0 : insets.top }]}>
          <Text style={styles.errorTitle}>{l10n("phone.ui.couldn-t-load", "Couldn’t load")}</Text>
          <Text style={styles.errorBody}>{loadError}</Text>
          <Pressable style={styles.retryBtn} onPress={retry}>
            <Text style={styles.retryText}>{l10n("phone.ui.retry", "Retry")}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  web: { flex: 1, backgroundColor: "#0a0a0a" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#0a0a0a" },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    backgroundColor: "#0a0a0a",
  },
  errorTitle: { color: "#fff", fontSize: 18, fontWeight: "600", marginBottom: 8 },
  errorBody: { color: "#9ca3af", fontSize: 14, textAlign: "center", marginBottom: 20 },
  retryBtn: {
    backgroundColor: "#fff",
    borderRadius: 999,
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  retryText: { color: "#0a0a0a", fontSize: 15, fontWeight: "600" },
});

function webviewPaddingStyle(p: { top: number; bottom: number }) {
  return { paddingTop: p.top, paddingBottom: p.bottom };
}
