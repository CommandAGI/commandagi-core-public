/** A remote answered with a redirect that leaves its origin, has no usable target, or does not end. */
export class RedirectRefused extends Error {
  constructor(public readonly target: string | null = null) {
    super("redirect_refused");
  }
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function redirectTarget(location: string | null, at: URL): URL | null {
  if (!location) return null;
  try {
    return new URL(location, at);
  } catch {
    return null;
  }
}

/** Where a request may go after it leaves its origin, and what it carries there: no credential. */
export interface OffOrigin {
  init: RequestInit;
  allows(target: URL): boolean;
}

/**
 * A request that may carry a credential. This holds the call to the URL's origin after it starts, so neither the
 * credential nor the bytes depend on what a runtime does at a redirect: a local workerd sent `Authorization` across
 * origins on a followed fetch. The target's origin must equal the URL's: same host and port, and https stays https.
 * The request is sent again as it was, because a followed 301 of a POST becomes a GET.
 *
 * With `off`, a redirect to another origin that `off.allows` is followed with `off.init` alone, and every later hop
 * stays on `off.init`, even one back at the first origin. Without it, that redirect throws {@link RedirectRefused}.
 */
export async function heldFetch(url: string, init: RequestInit = {}, off?: OffOrigin): Promise<Response> {
  const home = new URL(url);
  let at = home;
  let sent = init;
  let held = true;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const res = await fetch(at.href, { ...sent, redirect: "manual" });
    if (!REDIRECT_STATUS.has(res.status)) return res;
    await res.body?.cancel();
    const next = redirectTarget(res.headers.get("location"), at);
    if (!next || next.username || next.password) throw new RedirectRefused();
    if (held && next.origin !== home.origin) {
      if (!off) throw new RedirectRefused(next.host);
      held = false;
      sent = off.init;
    }
    if (!held && !off?.allows(next)) throw new RedirectRefused(next.host);
    at = next;
  }
  throw new RedirectRefused();
}
