/**
 * The member's session in the app: this phone's account key, their `/fumbl/me`, and the step the flow is on
 * (`flow.ts` § stepFor). Screens read this; nothing here holds state of its own beyond the last answer from the server,
 * so a call that changes something re-reads `me` rather than guessing the new state.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { getApiKey, getBaseUrl } from "../config";
import { createFumblApi, type FumblApi, type Me } from "./api";
import { stepFor, type MemberStep } from "./flow";

export interface FumblSession {
  loading: boolean;
  signedIn: boolean;
  me: Me | null;
  step: MemberStep;
  error: string | null;
  /** Re-read `me`; resolves with what the server said (null when nobody is signed in). */
  reload: () => Promise<Me | null>;
  /** Run a member call with the account key, then re-read `me`. */
  run: <T>(call: (api: FumblApi) => Promise<T>) => Promise<T>;
}

export function useFumbl(): FumblSession {
  const [loading, setLoading] = useState(true);
  const [signedIn, setSignedIn] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  const api = useCallback(async (): Promise<FumblApi | null> => {
    const [key, baseUrl] = await Promise.all([getApiKey(), getBaseUrl()]);
    return key ? createFumblApi({ baseUrl, apiKey: key }) : null;
  }, []);

  const reload = useCallback(async (): Promise<Me | null> => {
    setError(null);
    try {
      const client = await api();
      setSignedIn(!!client);
      const fresh = client ? await client.me() : null;
      setMe(fresh);
      return fresh;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Fumbl did not answer");
      return null;
    } finally {
      setLoading(false);
    }
  }, [api]);

  const run = useCallback(
    async <T,>(call: (client: FumblApi) => Promise<T>): Promise<T> => {
      const client = await api();
      if (!client) throw new Error("sign-in-required");
      const out = await call(client);
      setMe(await client.me());
      return out;
    },
    [api],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  // `run` and `reload` are stable, so a screen may put them in an effect's dependencies; the state object is not.
  return useMemo(
    () => ({ loading, signedIn, me, step: stepFor(me, signedIn), error, reload, run }),
    [loading, signedIn, me, error, reload, run],
  );
}
