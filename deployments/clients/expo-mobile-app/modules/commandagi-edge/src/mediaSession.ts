import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import {
  getNativeModule,
  type AndroidMediaPlaybackState,
  type AndroidMediaSession,
  type AndroidMediaSessionSnapshot,
  type AndroidMediaSessionStatus,
  type AndroidMediaTransportAction,
} from "./CommandagiEdgeModule";

export const MAX_ANDROID_MEDIA_SESSIONS = 8;
export const MAX_ANDROID_MEDIA_TEXT = 512;
export const MAX_ANDROID_MEDIA_POSITION_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_IDENTIFIER = 256;
const MAX_SPEED = 16;
const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const PACKAGE_NAME = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/u;
const MEDIA_STATES = new Set<AndroidMediaPlaybackState>([
  "none",
  "playing",
  "paused",
  "stopped",
  "buffering",
  "connecting",
  "fast-forwarding",
  "rewinding",
  "skipping-next",
  "skipping-previous",
  "skipping-queue",
  "error",
]);
const TRANSPORT_ACTIONS = new Set<AndroidMediaTransportAction>([
  "play",
  "pause",
  "stop",
  "seek",
  "next",
  "previous",
]);

export interface AndroidMediaEdgeStatus extends AndroidMediaSessionStatus {
  maxActiveSessions: number;
  metadataLimitChars: number;
  authorization: "android-notification-access-plus-media-sharing-toggle";
  revocation: "media-toggle-or-android-settings";
}

/** Android's active MediaSession bridge; iOS and desktop use distinct, narrower future bindings. */
export class AndroidMediaSessionShim implements EdgeIntegrationProvider {
  readonly id = "media-session";
  readonly shim = "media/android-session";
  readonly events = ["playback-changed"] as const;

  async available(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    const module = getNativeModule();
    if (!module) return false;
    try {
      return normalizeMediaStatus(await module.mediaSessionStatus()).platformSupported;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const module = getNativeModule();
    if (!module || Platform.OS !== "android") {
      throw new Error("android_media_session_unavailable");
    }
    switch (operation) {
      case "status":
        rejectArgs(args, []);
        return edgeMediaStatus(await module.mediaSessionStatus());
      case "authorize":
        throw new Error("user_initiated_operation_required");
      case "stop-sharing":
        rejectArgs(args, []);
        return edgeMediaStatus(await module.setMediaSessionSharingEnabled(false));
      case "now-playing":
        rejectArgs(args, []);
        return normalizeMediaSnapshot(await module.listMediaSessions());
      case "transport": {
        const request = parseMediaTransport(args);
        const result = record(
          await module.controlMediaSession(
            request.sessionId,
            request.revision,
            request.action,
            request.positionMs ?? null,
          ),
        );
        if (result.requested !== true) throw new Error("media_transport_refused");
        return {
          requested: true,
          sessionId: request.sessionId,
          revision: request.revision,
          action: request.action,
        };
      }
      default:
        throw new Error(`unsupported_android_media_session_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const module = getNativeModule();
    if (Platform.OS !== "android" || !module?.addListener) return () => {};
    let lastFingerprint: string | null = null;
    const subscription = module.addListener("onMediaPlaybackChanged", (value) => {
      const raw = record(value);
      const sessions = normalizeMediaSessions(raw.sessions);
      const fingerprint = JSON.stringify(sessions);
      if (fingerprint === lastFingerprint) return;
      lastFingerprint = fingerprint;
      const observed = timestamp(raw.observedAt);
      emit({
        event: "playback-changed",
        payload: { sessions },
        observedAt: observed,
        id: `media:${observed}:${sessions.map((session) => `${session.sessionId}:${session.revision}`).join(",")}`,
      });
    });
    return () => subscription.remove();
  }
}

export function makeAndroidMediaSessionEdgeIntegrations(): EdgeIntegrationProvider[] {
  return Platform.OS === "android" && getNativeModule() ? [new AndroidMediaSessionShim()] : [];
}

export async function androidMediaSessionStatus(): Promise<AndroidMediaSessionStatus | null> {
  if (Platform.OS !== "android") return unsupportedMediaStatus();
  const module = getNativeModule();
  if (!module) return null;
  return normalizeMediaStatus(await module.mediaSessionStatus());
}

/** Foreground Settings handoff. The provider never dispatches this method remotely. */
export async function authorizeAndroidMediaSessions(): Promise<AndroidMediaSessionStatus | null> {
  if (Platform.OS !== "android") return unsupportedMediaStatus();
  const module = getNativeModule();
  if (!module) return null;
  await module.setMediaSessionSharingEnabled(true);
  const status = normalizeMediaStatus(await module.mediaSessionStatus());
  if (!status.permissionGranted) await module.openNotificationSettings();
  return normalizeMediaStatus(await module.mediaSessionStatus());
}

/** Immediate app-local stop; Android's broader listener grant remains owner-controlled in Settings. */
export async function stopAndroidMediaSessionSharing(): Promise<AndroidMediaSessionStatus | null> {
  if (Platform.OS !== "android") return unsupportedMediaStatus();
  const module = getNativeModule();
  if (!module) return null;
  return normalizeMediaStatus(await module.setMediaSessionSharingEnabled(false));
}

export function edgeMediaStatus(value: unknown): AndroidMediaEdgeStatus {
  return {
    ...normalizeMediaStatus(value),
    maxActiveSessions: MAX_ANDROID_MEDIA_SESSIONS,
    metadataLimitChars: MAX_ANDROID_MEDIA_TEXT,
    authorization: "android-notification-access-plus-media-sharing-toggle",
    revocation: "media-toggle-or-android-settings",
  };
}

export function normalizeMediaStatus(value: unknown): AndroidMediaSessionStatus {
  const raw = record(value);
  const supported = raw.provider === "android-media-session" && raw.platformSupported === true;
  return {
    provider: supported ? "android-media-session" : "ios-unavailable",
    platformSupported: supported,
    sharingEnabled: supported && raw.sharingEnabled === true,
    permissionGranted: supported && raw.permissionGranted === true,
    serviceConnected: supported && raw.serviceConnected === true,
    activeSessionCount: boundedInteger(raw.activeSessionCount, 0, 0, MAX_ANDROID_MEDIA_SESSIONS),
    ...(typeof raw.note === "string" ? { note: safeText(raw.note, 512) ?? undefined } : {}),
  };
}

export function normalizeMediaSnapshot(value: unknown): AndroidMediaSessionSnapshot {
  const raw = record(value);
  return {
    capturedAt: timestamp(raw.capturedAt),
    sessions: normalizeMediaSessions(raw.sessions),
  };
}

export function parseMediaTransport(args: Record<string, unknown>): {
  sessionId: string;
  revision: number;
  action: AndroidMediaTransportAction;
  positionMs?: number;
} {
  const action = args.action;
  if (typeof action !== "string" || !TRANSPORT_ACTIONS.has(action as AndroidMediaTransportAction)) {
    throw new Error("media_transport_action_invalid");
  }
  rejectArgs(
    args,
    action === "seek"
      ? ["sessionId", "revision", "action", "positionMs"]
      : ["sessionId", "revision", "action"],
  );
  const sessionId =
    typeof args.sessionId === "string" && SESSION_ID.test(args.sessionId) ? args.sessionId : null;
  if (!sessionId) throw new Error("media_session_id_invalid");
  const revision = boundedRequiredInteger(
    args.revision,
    "media_session_revision_invalid",
    1,
    Number.MAX_SAFE_INTEGER,
  );
  if (action === "seek") {
    return {
      sessionId,
      revision,
      action,
      positionMs: boundedRequiredInteger(
        args.positionMs,
        "media_seek_position_invalid",
        0,
        MAX_ANDROID_MEDIA_POSITION_MS,
      ),
    };
  }
  return { sessionId, revision, action: action as AndroidMediaTransportAction };
}

function normalizeMediaSessions(value: unknown): AndroidMediaSession[] {
  if (!Array.isArray(value)) return [];
  const sessions: AndroidMediaSession[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const session = normalizeMediaSession(candidate);
    if (!session || seen.has(session.sessionId)) continue;
    seen.add(session.sessionId);
    sessions.push(session);
    if (sessions.length >= MAX_ANDROID_MEDIA_SESSIONS) break;
  }
  return sessions;
}

function normalizeMediaSession(value: unknown): AndroidMediaSession | null {
  const raw = record(value);
  const sessionId =
    typeof raw.sessionId === "string" && SESSION_ID.test(raw.sessionId) ? raw.sessionId : null;
  const packageName =
    typeof raw.packageName === "string" &&
    raw.packageName.length <= MAX_IDENTIFIER &&
    PACKAGE_NAME.test(raw.packageName)
      ? raw.packageName
      : null;
  const revision =
    typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 1
      ? raw.revision
      : null;
  const state =
    typeof raw.state === "string" && MEDIA_STATES.has(raw.state as AndroidMediaPlaybackState)
      ? (raw.state as AndroidMediaPlaybackState)
      : null;
  if (!sessionId || !packageName || revision === null || !state) return null;
  const supportedActions = Array.isArray(raw.supportedActions)
    ? [...new Set(raw.supportedActions)]
        .filter(
          (action): action is AndroidMediaTransportAction =>
            typeof action === "string" &&
            TRANSPORT_ACTIONS.has(action as AndroidMediaTransportAction),
        )
        .slice(0, TRANSPORT_ACTIONS.size)
    : [];
  const session: AndroidMediaSession = {
    sessionId,
    revision,
    packageName,
    appLabel: safeText(raw.appLabel, MAX_IDENTIFIER) ?? packageName,
    state,
    supportedActions,
  };
  for (const key of ["title", "artist", "album"] as const) {
    const text = safeText(raw[key], MAX_ANDROID_MEDIA_TEXT);
    if (text) session[key] = text;
  }
  for (const key of ["positionMs", "durationMs"] as const) {
    const number = boundedOptionalNumber(raw[key], 0, MAX_ANDROID_MEDIA_POSITION_MS);
    if (number !== null) session[key] = number;
  }
  const speed = boundedOptionalNumber(raw.speed, -MAX_SPEED, MAX_SPEED);
  if (speed !== null) session.speed = speed;
  return session;
}

function unsupportedMediaStatus(): AndroidMediaSessionStatus {
  return {
    provider: "ios-unavailable",
    platformSupported: false,
    sharingEnabled: false,
    permissionGranted: false,
    serviceConnected: false,
    activeSessionCount: 0,
    note: "iOS does not expose other applications' active media sessions to third-party apps.",
  };
}

function safeText(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!clean) return null;
  const bounded = clean.slice(0, limit);
  return /[\ud800-\udbff]$/u.test(bounded) ? bounded.slice(0, -1) : bounded;
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : fallback;
}

function boundedRequiredInteger(value: unknown, error: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(error);
  }
  return value;
}

function boundedOptionalNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : null;
}

function rejectArgs(args: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error("media_session_payload_unsupported");
  }
}

function timestamp(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : Date.now();
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
