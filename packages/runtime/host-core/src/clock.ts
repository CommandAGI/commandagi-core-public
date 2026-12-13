/**
 * The host's clock — ONE per embodiment, shared by every channel it publishes.
 *
 * This is the producer end of `docs/architecture/platform/TIME.md`. Its whole job is to hand every outgoing `frame`
 * and `data` message a stamp minted from a SINGLE monotonic source, because that single source is what
 * makes intra-embodiment alignment exact: a laptop's microphone and its camera carry the same clock id, so
 * a consumer compares them directly with no measured correspondence and no error bar. Give each capture
 * path its own clock and the tightest alignment in the system starts routing through its loosest
 * mechanism — a network-measured sync good to tens of milliseconds.
 *
 * Cross-embodiment alignment is the other half, and it is explicitly uncertain: the AgentThread DO pings
 * this host periodically, the host answers with two readings from here, and the DO holds the resulting
 * correspondence with the uncertainty attached (`@commandagi/core/clock`). The host itself never needs
 * to know its own offset.
 */
import { StampSource } from "@commandagi/primitives/clock";
import type { ClockRef } from "@commandagi/time";

/**
 * Monotonic microseconds on whatever runtime this host is embedded in.
 *
 * Resolved once at module load, and it THROWS when no monotonic source exists rather than falling back
 * to `Date.now()`. A wall clock is not a monotonic clock: it steps under NTP and under the user, which
 * would silently make a capture appear to run backwards mid-stream — the exact class of corruption the
 * `epoch` field exists to make visible, quietly reintroduced through the back door. Every runtime this
 * package targets (Node ≥16, Electron, React Native, browsers) has `performance.now()`.
 */
function resolveMonotonic(): () => number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === "function") {
    const now = perf.now.bind(perf);
    return () => now() * 1_000;
  }
  const proc = (globalThis as { process?: { hrtime?: { bigint?: () => bigint } } }).process;
  if (proc?.hrtime?.bigint) {
    const hr = proc.hrtime.bigint.bind(proc.hrtime);
    return () => Number(hr() / 1_000n);
  }
  throw new Error(
    "host-core/clock: no monotonic time source (neither performance.now nor process.hrtime.bigint). " +
      "Refusing to substitute Date.now(): a wall clock steps under NTP, which would make a capture " +
      "appear to run backwards mid-stream with nothing reporting it.",
  );
}

const monotonicMicros = resolveMonotonic();

/** The current monotonic reading, in µs. Origin is arbitrary — that is what an epoch names. */
export function hostMonotonicMicros(): number {
  return Math.round(monotonicMicros());
}

/**
 * A fresh epoch token.
 *
 * Called once per host process, and again on nothing — a reconnect that resumes the SAME process keeps
 * its epoch, because its monotonic clock never restarted and its old stamps are still comparable to its
 * new ones. A restarted process gets a new token, which is what tells the hub to throw away every
 * measurement it holds for the old one.
 */
export function newClockEpoch(): string {
  const rand = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${Date.now().toString(36)}-${rand}`;
}

/**
 * THE EPOCH OF THIS JS REALM — one token per page load, per Node process, per MV3 worker instance.
 *
 * Memoized at module scope, which is what makes it the realm's own and not an object's. Reach for it
 * wherever a `HostClient` is built by something SHORTER-LIVED than the machine it represents but
 * inside a realm that is not: a browser page that starts a camera host per camera, a rental loop that
 * builds one client per rented thread, a daemon that rebuilds its client on an Available toggle. All
 * three used to mint per client, and every rebuild read downstream as "this machine restarted".
 *
 * IT IS NOT ALWAYS THE MACHINE'S LIFETIME, and the one case that proves it is the reason this
 * docstring is long. An MV3 service worker is a realm that dies constantly while the TAB it drives —
 * the actual machine — survives; `deployments/clients/chrome-extension` therefore persists its epoch in
 * `chrome.storage.local` and must NOT use this. The rule is unchanged and this function does not
 * decide it: the epoch has to live exactly as long as the machine's state does. This is the right
 * answer only where the realm does.
 */
let realmEpoch: string | null = null;
export function processClockEpoch(): string {
  // @clock-epoch-ok: memoized at MODULE scope — one per JS realm, which is this function's contract.
  if (realmEpoch === null) realmEpoch = newClockEpoch();
  return realmEpoch;
}

/** Build the host's one {@link StampSource}. `embodimentId` may be empty until registration assigns one. */
export function createHostStampSource(embodimentId: string, epoch = newClockEpoch()): StampSource {
  const clock: ClockRef = {
    id: `embodiment:${embodimentId || "unregistered"}`,
    domain: "monotonic",
    epoch,
  };
  return new StampSource(clock, hostMonotonicMicros);
}

/**
 * Re-key a stamp source onto a real embodiment id once registration assigns one, KEEPING the epoch and the
 * underlying monotonic source.
 *
 * Keeping the epoch is deliberate and is the subtle part: the clock did not restart, only its name
 * changed, so stamps minted before and after registration are still one timeline. The hub sees a new
 * clock id (correctly — it is a different embodiment now) and re-measures; it does not see a reset.
 */
export function rekeyStampSource(source: StampSource, embodimentId: string): StampSource {
  return new StampSource(
    { id: `embodiment:${embodimentId}`, domain: "monotonic", epoch: source.clock.epoch },
    hostMonotonicMicros,
  );
}
