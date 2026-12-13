/**
 * Presence — the phone as a nearby SUPPLIER in the Exchange dispatch (Uber/Lyft for robots/computers/
 * located human gigs). When you go "Available" the phone heartbeats its location + the resource
 * classes it will fill to `POST /me/presence`; going offline `DELETE`s it. The platform geo-matches
 * nearby bids (jobs) against online suppliers and pushes them to you.
 *
 * The location + payload builders are kept pure (no React, no native imports) so they are unit
 * testable; the hook composes them with expo-location + the authed fetch.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import { getApiKey, getBaseUrl } from "./config";
import { l10n } from "./i18n";

/** Default dispatch region — matches the platform default. */
export const DEFAULT_REGION = "us-central1";

/** Persisted supplier intent so an opted-in user stays available across app launches (low friction:
 *  reopen → still available → nearby jobs show immediately, no re-toggle). */
const PREFS_KEY = "commandagi.availability";
export interface AvailabilityPrefs {
  online: boolean;
  classes: string[];
}
export async function loadAvailabilityPrefs(): Promise<AvailabilityPrefs | null> {
  try {
    const raw = await SecureStore.getItemAsync(PREFS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<AvailabilityPrefs>;
    const classes =
      Array.isArray(p.classes) && p.classes.length
        ? (p.classes as string[])
        : DEFAULT_CLASSES.slice();
    return { online: !!p.online, classes };
  } catch {
    return null;
  }
}
export async function saveAvailabilityPrefs(prefs: AvailabilityPrefs): Promise<void> {
  try {
    await SecureStore.setItemAsync(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* best-effort */
  }
}

/** A phone is a human/robot actuator, so the class it fills by default is a bring-your-own robot. */
export const DEFAULT_CLASSES = ["byo.robot"] as const;

/** Heartbeat cadence while online (ms). The server treats presence as fresh within ~a minute. */
export const HEARTBEAT_MS = 45_000;

/** Default supplier match radius in meters (how far away a job can be and still ping you). */
export const DEFAULT_RADIUS_M = 5_000;

/** A coordinate sample, plus optional GPS accuracy. */
export interface Coords {
  lat: number;
  lng: number;
  accuracyM?: number;
}

/** The body we POST to `/me/presence`. */
export interface PresencePayload {
  online: boolean;
  lat?: number;
  lng?: number;
  accuracyM?: number;
  radiusM?: number;
  classes?: string[];
  notifyEnabled?: boolean;
}

/**
 * Build the `/me/presence` body. Pure — given coords + options, produce the exact payload. Omits
 * coordinate fields entirely when no fix is available (e.g. permission denied) so we can still mark
 * the supplier online/offline without a stale location.
 */
export function buildPresencePayload(opts: {
  online: boolean;
  coords?: Coords | null;
  radiusM?: number;
  classes?: readonly string[];
  notifyEnabled?: boolean;
}): PresencePayload {
  const { online, coords, radiusM, classes, notifyEnabled } = opts;
  const payload: PresencePayload = { online };
  if (coords) {
    payload.lat = coords.lat;
    payload.lng = coords.lng;
    if (typeof coords.accuracyM === "number") payload.accuracyM = coords.accuracyM;
  }
  payload.radiusM = typeof radiusM === "number" ? radiusM : DEFAULT_RADIUS_M;
  payload.classes = (classes && classes.length ? classes : DEFAULT_CLASSES).slice();
  if (typeof notifyEnabled === "boolean") payload.notifyEnabled = notifyEnabled;
  return payload;
}

/** Authorization header for the stored `cagi_…` key, or an empty object if unauthenticated. */
async function authHeaders(): Promise<Record<string, string>> {
  const key = await getApiKey();
  return key ? { authorization: `Bearer ${key}` } : {};
}

/** Request foreground location permission. Returns whether it was granted. */
export async function requestLocationPermission(): Promise<boolean> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  return status === "granted";
}

/** Read the current position as our plain {lat,lng,accuracyM} shape, or null if it can't be read. */
export async function getCurrentCoords(): Promise<Coords | null> {
  try {
    const pos = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    return {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracyM: pos.coords.accuracy ?? undefined,
    };
  } catch {
    return null;
  }
}

/** POST a presence heartbeat. Returns true on a 2xx. */
export async function postPresence(payload: PresencePayload): Promise<boolean> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/me/presence`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

/** DELETE presence (go offline / stop being a supplier). Returns true on a 2xx. */
export async function deletePresence(): Promise<boolean> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/me/presence`, {
    method: "DELETE",
    headers: { ...(await authHeaders()) },
  });
  return res.ok;
}

export interface AvailabilityState {
  online: boolean;
  /** A transient error from the last permission/heartbeat attempt, surfaced for UI. */
  error: string | null;
  /** True while a go-online or heartbeat request is in flight. */
  busy: boolean;
  /** Toggle availability; pass the desired state, or omit to flip the current one. */
  setOnline: (next?: boolean) => Promise<void>;
  /** The resource classes this supplier will fill. */
  classes: string[];
  setClasses: (classes: string[]) => void;
}

/**
 * `useAvailability` — drives the supplier toggle. Going online requests location permission, posts an
 * initial heartbeat, then re-posts every {@link HEARTBEAT_MS}. Going offline clears the interval and
 * DELETEs presence. The class list is re-sent on the next heartbeat (and immediately if online).
 */
export function useAvailability(opts?: {
  radiusM?: number;
  initialClasses?: readonly string[];
  notifyEnabled?: boolean;
}): AvailabilityState {
  const radiusM = opts?.radiusM ?? DEFAULT_RADIUS_M;
  const notifyEnabled = opts?.notifyEnabled;
  const [online, setOnlineState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [classes, setClassesState] = useState<string[]>(() =>
    opts?.initialClasses?.length ? opts.initialClasses.slice() : DEFAULT_CLASSES.slice(),
  );
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const classesRef = useRef(classes);
  classesRef.current = classes;

  const heartbeat = useCallback(async () => {
    const coords = await getCurrentCoords();
    await postPresence(
      buildPresencePayload({
        online: true,
        coords,
        radiusM,
        classes: classesRef.current,
        notifyEnabled,
      }),
    );
  }, [radiusM, notifyEnabled]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Go-online / go-offline kept dependency-light (no `online`) so the mount restore can call goOnline
  // directly without a stale closure.
  const goOnline = useCallback(
    async (persist = true): Promise<void> => {
      setError(null);
      setBusy(true);
      try {
        const granted = await requestLocationPermission();
        if (!granted) {
          setError(l10n("phone.ui.location-permission-is-needed-to-receive", "Location permission is needed to receive nearby jobs."));
          return;
        }
        await heartbeat();
        stopTimer();
        timerRef.current = setInterval(() => {
          void heartbeat();
        }, HEARTBEAT_MS);
        setOnlineState(true);
        if (persist) void saveAvailabilityPrefs({ online: true, classes: classesRef.current });
      } catch (e) {
        setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-go-online", "Could not go online."));
      } finally {
        setBusy(false);
      }
    },
    [heartbeat, stopTimer],
  );

  const goOffline = useCallback(async (): Promise<void> => {
    stopTimer();
    setOnlineState(false);
    void saveAvailabilityPrefs({ online: false, classes: classesRef.current });
    try {
      await deletePresence();
    } catch {
      /* best-effort; we are offline locally regardless */
    }
  }, [stopTimer]);

  const setOnline = useCallback(
    async (next?: boolean) => {
      const target = typeof next === "boolean" ? next : !online;
      await (target ? goOnline() : goOffline());
    },
    [online, goOnline, goOffline],
  );

  const setClasses = useCallback(
    (next: string[]) => {
      setClassesState(next);
      classesRef.current = next;
      void saveAvailabilityPrefs({ online, classes: next });
      // Reflect the new classes immediately if we're currently advertising availability.
      if (online) void heartbeat();
    },
    [online, heartbeat],
  );

  // Restore persisted supplier intent once on mount: re-apply saved classes and, if the user was
  // available, silently resume heartbeating so they stay matchable without re-toggling.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    let alive = true;
    void loadAvailabilityPrefs().then((prefs) => {
      if (!alive || !prefs) return;
      setClassesState(prefs.classes);
      classesRef.current = prefs.classes;
      if (prefs.online) void goOnline(false);
    });
    return () => {
      alive = false;
    };
  }, [goOnline]);

  // Tidy the interval on unmount (does not DELETE presence — that's an explicit user action).
  useEffect(() => stopTimer, [stopTimer]);

  return { online, error, busy, setOnline, classes, setClasses };
}
