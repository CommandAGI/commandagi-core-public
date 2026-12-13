/**
 * First-party crash / diagnostics / performance capture for the native Expo app. Batches lines and
 * posts them to the platform site's analytics (docs/site-analytics.md § the platform site), the same
 * site the web app's pages write to: `POST <api>/v1/a/platform/e`, each line carrying `platform`
 * (`ios` | `android`) and `app` (the app's version). There is no Sentry, Crashlytics, or Firebase
 * anywhere, by design: keeping it first-party means the Google Play "Data safety" form stays
 * "Collected, NOT Shared" with no third-party SDK disclosure.
 *
 * Lines:
 *   - `errors` — uncaught JS errors (ErrorUtils global handler), unhandled promise rejections, the
 *                top-level React error boundary and the WebView's failures (`source: "crash"`).
 *   - `events` — `app_perf` (cold-start time, API latency), `app_diagnostics` (embodiment model, OS
 *                version, network type) and the app's named UI events (`trackNative`).
 *
 * Privacy: we send only the error message + stack and structured embodiment/app fields — never user
 * message content, prompts, auth tokens, precise location, email, or name. App functionality /
 * Analytics purpose, never advertising. Best-effort and non-blocking: failures are swallowed.
 */
import { AppState, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import Constants from "expo-constants";
import NetInfo from "@react-native-community/netinfo";
import { getBaseUrl } from "./config";

/** Best-effort: the instant the JS bundle began evaluating, for the cold-start measurement. */
const BUNDLE_START = Date.now();
const ANON_KEY = "commandagi.anonId";
const FLUSH_MS = 5000;
const MAX_QUEUE = 50;

const PLATFORM: "ios" | "android" = Platform.OS === "android" ? "android" : "ios";
const APP_VERSION =
  Constants.expoConfig?.version ??
  (Constants as { nativeAppVersion?: string }).nativeAppVersion ??
  "native";

/** The platform site's ingest (docs/site-analytics.md § the script, the wire format). */
const INGEST_PATH = "/v1/a/platform/e";
/** One session per launch of the app. */
const SESSION_ID = Crypto.randomUUID();

/** One line of the wire format; `vid`, `sid`, `platform` and `app` are added when it is sent. */
type Line = { t: "error" | "event"; ts: number } & Record<string, unknown>;

let queue: Line[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let anonId: string | undefined;
let baseUrl: string | undefined;
let installed = false;
let lastNetwork: string | undefined;

async function ensureAnonId(): Promise<string> {
  if (anonId) return anonId;
  try {
    let id = await SecureStore.getItemAsync(ANON_KEY);
    if (!id) {
      id = Crypto.randomUUID();
      await SecureStore.setItemAsync(ANON_KEY, id);
    }
    anonId = id;
  } catch {
    anonId = Crypto.randomUUID(); // ephemeral fallback if the keychain is unavailable
  }
  return anonId;
}

function trimStack(stack: unknown): string | undefined {
  if (typeof stack !== "string" || !stack) return undefined;
  return stack.split("\n").slice(0, 30).join("\n").slice(0, 5000);
}

/** A bounded embodiment-model token (no user-set embodiment *name*, which would be PII). */
function embodimentModel(): string | undefined {
  try {
    const c = Platform.constants as { Model?: string; interfaceIdiom?: string } | undefined;
    if (PLATFORM === "android" && c?.Model) return String(c.Model).slice(0, 60);
    if (PLATFORM === "ios" && c?.interfaceIdiom) return `ios-${c.interfaceIdiom}`;
  } catch {
    /* ignore */
  }
  return undefined;
}

function osVersion(): string {
  return `${PLATFORM} ${String(Platform.Version)}`.slice(0, 60);
}

function enqueue(line: Line): void {
  queue.push(line);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  scheduleFlush();
}

function event(name: string, props: Record<string, unknown>): void {
  enqueue({ t: "event", ts: Date.now(), name, props });
}

function scheduleFlush(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, FLUSH_MS);
}

async function flush(): Promise<void> {
  if (!queue.length) return;
  if (!baseUrl) baseUrl = (await getBaseUrl()).replace(/\/$/, "");
  if (!anonId) await ensureAnonId();
  const batch = queue;
  queue = [];
  const vid = anonId ?? null;
  try {
    // The install's random id is the visitor, as the store declarations state (store/privacy-and-ratings.md).
    await fetch(`${baseUrl}${INGEST_PATH}`, {
      method: "POST",
      headers: { "content-type": "text/plain" }, // CORS-simple; unauthenticated anonymous telemetry
      body: JSON.stringify({
        v: 1,
        sid: SESSION_ID,
        vid,
        uid: null,
        consent: true,
        lines: batch.map((l) => ({ ...l, sid: SESSION_ID, vid, platform: PLATFORM, app: APP_VERSION })),
      }),
    });
  } catch {
    // Re-queue (bounded) so a later flush retries — mirrors the web client's retry behavior.
    queue = batch.concat(queue).slice(-MAX_QUEUE);
  }
}

/** The embodiment fields of a diagnostics event. */
function diagnostics(): Record<string, unknown> {
  return { os: osVersion(), embodiment: embodimentModel(), network: lastNetwork };
}

/** First-party, anonymous native UI event. Never include user content, credentials, or health values. */
export function trackNative(name: string, props: Record<string, unknown> = {}): void {
  if (!/^[a-z][a-z0-9_]{1,79}$/.test(name)) return;
  event(name, props);
}

/** Report a crash into the first-party pipeline. Exported for the React error boundary. */
export function reportCrash(err: unknown, info?: { fatal?: boolean; source?: string }): void {
  try {
    const e = err as { message?: string; name?: string; stack?: string } | undefined;
    const message = (e?.message || String(err) || "Unknown error").slice(0, 1000);
    enqueue({
      t: "error",
      ts: Date.now(),
      route: info?.source || "global",
      message: `${(e?.name || "Error").slice(0, 80)}: ${message}`,
      stack: trimStack(e?.stack),
      source: "crash",
      fatal: info?.fatal ?? true,
    });
    void flush(); // crashes are worth an immediate attempt (the next handler may kill the app)
  } catch {
    /* never throw from the crash path */
  }
}

/** Web-Vitals-style rating buckets for the metrics where a threshold is meaningful. */
const PERF_THRESHOLDS: Record<string, [number, number]> = {
  cold_start: [2000, 5000],
  api_latency: [500, 2000],
};
function rate(metric: string, value: number): "good" | "ni" | "poor" | undefined {
  const t = PERF_THRESHOLDS[metric];
  if (!t) return undefined;
  return value <= t[0] ? "good" : value > t[1] ? "poor" : "ni";
}

/** Report a performance metric (ms unless otherwise noted). */
export function reportPerf(metric: string, value: number, extra?: Record<string, unknown>): void {
  if (!isFinite(value) || value < 0) return;
  event("app_perf", {
    metric,
    value: Math.round(value),
    rating: rate(metric, value),
    ...extra,
  });
}

/** Time an async API call and report its latency as an `app_perf` `api_latency` sample. */
export async function measureApi<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    reportPerf("api_latency", Date.now() - start, { api: name.slice(0, 60) });
  }
}

/**
 * Install global crash handlers, capture a diagnostics snapshot + cold-start time, and start watching
 * the network type. Idempotent; call once at app root. Returns nothing.
 */
export function initDiagnostics(): void {
  if (installed) return;
  installed = true;

  void ensureAnonId();

  // ── Network type (for diagnostics + crash attribution) ──
  try {
    NetInfo.addEventListener((state) => {
      lastNetwork = state.type || undefined;
    });
    void NetInfo.fetch().then((s) => {
      lastNetwork = s.type || undefined;
      event("app_diagnostics", diagnostics());
    });
  } catch {
    event("app_diagnostics", diagnostics());
  }

  // ── Cold start: bundle-eval → first init tick (best-effort proxy for time-to-interactive) ──
  reportPerf("cold_start", Date.now() - BUNDLE_START);

  // ── Uncaught JS errors (chain the existing handler so we don't swallow RN's red box in dev) ──
  try {
    const g = globalThis as {
      ErrorUtils?: { getGlobalHandler?: () => unknown; setGlobalHandler?: (h: unknown) => void };
    };
    const prev = g.ErrorUtils?.getGlobalHandler?.() as
      | ((e: unknown, fatal?: boolean) => void)
      | undefined;
    g.ErrorUtils?.setGlobalHandler?.((error: unknown, isFatal?: boolean) => {
      reportCrash(error, { fatal: !!isFatal, source: "global-handler" });
      prev?.(error, isFatal);
    });
  } catch {
    /* ErrorUtils unavailable */
  }

  // ── Unhandled promise rejections (Hermes/RN expose this on the global event target) ──
  try {
    const g = globalThis as { addEventListener?: (t: string, cb: (e: unknown) => void) => void };
    g.addEventListener?.("unhandledrejection", (e: unknown) => {
      const reason = (e as { reason?: unknown })?.reason ?? e;
      reportCrash(reason, { fatal: false, source: "unhandledrejection" });
    });
  } catch {
    /* not supported on this runtime */
  }

  // ── Flush when the app is backgrounded (analogous to the web's pagehide flush) ──
  try {
    AppState.addEventListener("change", (s) => {
      if (s === "background" || s === "inactive") void flush();
    });
  } catch {
    /* ignore */
  }
}
