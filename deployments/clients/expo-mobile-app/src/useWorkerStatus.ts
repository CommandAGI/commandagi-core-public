/**
 * `useWorkerStatus` — fetches + caches the account's worker lifecycle status (`GET /worker/status`)
 * so the worker/jobs surfaces can gate their entry points (docs/architecture/economy/WORKER_MODE.md §9). Re-fetches on
 * focus (so returning from the web Stripe-Connect flow reflects newly-enabled payouts) and exposes a
 * manual `refresh` for the onboarding modal to call after enabling.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { getApiKey } from "./config";
import { EMPTY_WORKER_STATUS, fetchWorkerStatus, type WorkerStatus } from "./worker";
import { l10n } from "./i18n";

export interface WorkerStatusState {
  /** The last-known status (defaults to "not a worker" before the first load). */
  status: WorkerStatus;
  /** True while the first load is in flight (so callers can avoid a flash of the CTA). */
  loading: boolean;
  /** True once a real fetch has resolved at least once (signed in). */
  loaded: boolean;
  /** Whether an API key is present (signed in). Null while still resolving. */
  signedIn: boolean | null;
  error: string | null;
  /** Re-fetch the status (e.g. after enabling, or returning from Stripe). */
  refresh: () => Promise<void>;
  /** Optimistically patch the cached status (used by the onboarding modal). */
  setStatus: (next: WorkerStatus) => void;
}

export function useWorkerStatus(): WorkerStatusState {
  const [status, setStatus] = useState<WorkerStatus>(EMPTY_WORKER_STATUS);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const key = await getApiKey();
      if (!aliveRef.current) return;
      setSignedIn(!!key);
      if (!key) {
        setLoaded(true);
        return;
      }
      const s = await fetchWorkerStatus();
      if (!aliveRef.current) return;
      setStatus(s);
      setLoaded(true);
    } catch (e) {
      if (!aliveRef.current) return;
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-load-worker-status", "Could not load worker status."));
      // `loaded` means THE PROBE FINISHED, not "the probe succeeded". Leaving it false here is what
      // made every worker gate fail OPEN: a gate written `loaded && !ready` is skipped entirely while
      // this stays false, so the check was strict exactly when the network was up and absent exactly
      // when it was down. Consumers tell the two apart with `error`, which is still set.
      setLoaded(true);
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void refresh();
    return () => {
      aliveRef.current = false;
    };
  }, [refresh]);

  // Re-fetch when the screen regains focus (returning from the web Connect flow → payouts may now be
  // enabled). Skips the very first focus to avoid a duplicate of the mount fetch.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      void refresh();
    }, [refresh]),
  );

  return { status, loading, loaded, signedIn, error, refresh, setStatus };
}
