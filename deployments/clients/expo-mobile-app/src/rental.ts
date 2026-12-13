/**
 * RENT THIS PHONE OUT — the marketplace supply path.
 *
 * Every other "make this phone available" mode in the app answers to the OWNER'S OWN agent. This one
 * does not: a stranger pays through the marketplace and their agent drives this handset. So it is a
 * separate identity end to end — a `rental_embodiment` row registered against the API rather than the
 * per-install phone embodiment id (`worker.ts#getPhoneEmbodimentId`), reached by a keyless PULL
 * (`StandbyLoop` polls; nothing ever dials in), and served with a deliberately smaller adapter set
 * than the owner's own client gets (see `useStandbyHost` for the withheld list).
 *
 * Registration happens ONCE per install: `POST /v1/rental-embodiments` mints a long-lived runtime
 * token (`rental:<id>` scope, one year) and a poll URL, and both are cached in the keychain. Toggling
 * availability off and on again must NOT mint a second listing — the desktop does the same thing at
 * `deployments/clients/electron-desktop-app/src/host-bridge.ts#setMonetize`.
 *
 * This module is import-light on purpose (config + secure-store + host-core, no React and no native
 * modules) so the state machine is unit-testable with an injected `fetchImpl`; the React wrapper is
 * `useStandbyHost.ts`.
 */
import { StandbyLoop, processClockEpoch, type StandbyOptions } from "@commandagi/host-core";
import * as SecureStore from "expo-secure-store";
import { getApiKey, getBaseUrl } from "./config";
import { l10n } from "./i18n";

/** The keychain slot holding this install's rental listing + its poll credentials. */
const KEY_RENTAL = "commandagi.rentalEmbodiment";

/** What `POST /v1/rental-embodiments` hands back for a phone. (`command` is null for this kind — the
 *  phone's standby runtime is this app, not a docker line, so we never read it.) */
export interface RentalCredentials {
  /** The rental embodiment id — the marketplace listing this phone answers as. */
  id: string;
  /** Full https URL of this embodiment's poll endpoint. */
  pollUrl: string;
  /** Long-lived runtime token scoped to this rental embodiment. NOT the account api key. */
  token: string;
}

function isCredentials(value: unknown): value is RentalCredentials {
  const c = value as Partial<RentalCredentials> | null;
  return (
    !!c && typeof c.id === "string" && typeof c.pollUrl === "string" && typeof c.token === "string"
  );
}

/**
 * The persisted listing, or null when this phone has never registered one. A blob that does not parse
 * (or is missing a field) reads as "never registered" so the next `start` mints a fresh listing — the
 * alternative is a phone that can never go available again until the app is reinstalled.
 */
export async function loadRentalCredentials(): Promise<RentalCredentials | null> {
  const raw = await SecureStore.getItemAsync(KEY_RENTAL);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isCredentials(parsed) ? parsed : null;
}

export async function saveRentalCredentials(creds: RentalCredentials): Promise<void> {
  await SecureStore.setItemAsync(KEY_RENTAL, JSON.stringify(creds));
}

/** Forget this install's listing. The row itself lives on server-side; this only drops our copy of
 *  the poll credentials, so the next availability toggle registers a new one. */
export async function clearRentalCredentials(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_RENTAL);
}

export interface RentalFetchDeps {
  /** Injected in tests. Defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
}

/** Register this phone as a rentable embodiment. One call per install — see `ensureRentalEmbodiment`. */
export async function registerRentalEmbodiment(
  name: string,
  deps: RentalFetchDeps = {},
): Promise<RentalCredentials> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error(l10n("phone.ui.sign-in-before-renting-this-phone", "Sign in before renting this phone out."));
  const base = await getBaseUrl();
  const f = deps.fetchImpl ?? fetch;
  const res = await f(`${base.replace(/\/$/, "")}/v1/rental-embodiments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    // `kind` MUST be "phone": the API's kind list is a membership check, and an unrecognised word
    // registers this handset as a robot.
    body: JSON.stringify({ kind: "phone", name }),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<RentalCredentials> & {
    error?: string;
  };
  if (!res.ok) throw new Error(json.error || l10n("phone.ui.rental-embodiments-failed-status", "rental-embodiments failed ({status})", { status: res.status }));
  if (!isCredentials(json)) throw new Error(l10n("phone.ui.rental-embodiments-returned-no-poll-credentials", "rental-embodiments returned no poll credentials"));
  return { id: json.id, pollUrl: json.pollUrl, token: json.token };
}

/** The persisted listing, registering one the first time. Idempotent across launches and toggles. */
export async function ensureRentalEmbodiment(
  name: string,
  deps: RentalFetchDeps = {},
): Promise<RentalCredentials> {
  const existing = await loadRentalCredentials();
  if (existing) return existing;
  const fresh = await registerRentalEmbodiment(name, deps);
  await saveRentalCredentials(fresh);
  return fresh;
}

// ─── the standby state machine ───────────────────────────────────────────────────────────

/**
 * What the phone is doing for the marketplace right now.
 *
 *  - `off`        — not listed as available; the poll loop is not running.
 *  - `connecting` — registering / resolving credentials, before the first poll.
 *  - `online`     — polling, waiting for someone to rent it. Nobody is driving.
 *  - `renting`    — at least one renter is connected and driving this phone.
 *  - `error`      — the last poll or the registration failed. The loop keeps retrying while `online`
 *                   was reached; a registration failure is terminal until the user retries.
 */
export type RentalState = "off" | "connecting" | "online" | "renting" | "error";

export interface RentalStandbySnapshot {
  state: RentalState;
  /** How many renters are connected right now (0 unless `state` is "renting"). */
  activeRentals: number;
  error: string | null;
}

export interface RentalStandbyOptions {
  /** Display name for the listing. Only read on the very first registration. */
  embodimentName: string;
  /**
   * Builds the RENTER-facing adapters, fresh per rented thread. The caller decides what a stranger
   * gets; `useStandbyHost` documents and enforces the withheld set.
   */
  makeAdapters: StandbyOptions["makeAdapters"];
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  frameIntervalMs?: number;
  scale?: number;
}

type Listener = (snapshot: RentalStandbySnapshot) => void;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === "string" ? err : l10n("phone.ui.standby-failed", "Standby failed");
}

/**
 * Owns the rental listing + the `StandbyLoop`, as a plain observable object rather than a hook, so
 * the state machine can be tested without a renderer (same shape as `relayController.ts`). One
 * controller per screen; `useStandbyHost` subscribes to it.
 */
export class RentalStandbyController {
  private readonly opts: RentalStandbyOptions;
  private loop: StandbyLoop | null = null;
  private readonly listeners = new Set<Listener>();
  private snap: RentalStandbySnapshot = { state: "off", activeRentals: 0, error: null };
  /** The user's intent, which is not the same as the loop's existence: registration is async, and a
   *  toggle-off during it must not leave a loop polling behind the user's back. */
  private wanted = false;

  constructor(opts: RentalStandbyOptions) {
    this.opts = opts;
  }

  snapshot(): RentalStandbySnapshot {
    return this.snap;
  }

  /** Observe state changes. Fires immediately with the current snapshot; returns an unsubscribe. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snap);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<RentalStandbySnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l(this.snap);
  }

  /** List this phone and start polling. Idempotent — a second call while available does nothing. */
  async start(): Promise<void> {
    if (this.wanted) return;
    this.wanted = true;
    this.emit({ state: "connecting", error: null, activeRentals: 0 });
    let creds: RentalCredentials;
    try {
      creds = await ensureRentalEmbodiment(this.opts.embodimentName, {
        fetchImpl: this.opts.fetchImpl,
      });
    } catch (err) {
      this.wanted = false;
      this.emit({ state: "error", error: messageOf(err), activeRentals: 0 });
      return;
    }
    if (!this.wanted) return; // toggled off while registering — do not start behind the user
    const loop = new StandbyLoop({
      pollUrl: creds.pollUrl,
      token: creds.token,
      // One epoch per app process. A renter arriving is not this phone booting, and a second rental
      // after the first is released is not a second phone.
      clockEpoch: processClockEpoch(),
      pollIntervalMs: this.opts.pollIntervalMs,
      frameIntervalMs: this.opts.frameIntervalMs,
      scale: this.opts.scale,
      fetchImpl: this.opts.fetchImpl,
      makeAdapters: this.opts.makeAdapters,
      onState: (state, detail) => this.onLoopState(state, detail),
      onError: (err) => {
        if (this.wanted) this.emit({ error: messageOf(err) });
      },
      // No `outputs` / `audioSink` / `onPresent` / `onSay` / `onOverlay`: a renter must not be able to
      // take over the owner's screen or speak out of the owner's speaker. See useStandbyHost.
    });
    this.loop = loop;
    loop.start();
  }

  /** Stop polling and drop every live renter. Safe to call when already off. */
  stop(): void {
    this.wanted = false;
    this.loop?.stop();
    this.loop = null;
    this.emit({ state: "off", activeRentals: 0, error: null });
  }

  private onLoopState(state: "online" | "renting" | "ended" | "error", detail?: string): void {
    if (!this.wanted) return; // a late callback from a stopped loop must not resurrect the UI
    const activeRentals = this.loop?.activeCount ?? 0;
    switch (state) {
      case "error":
        this.emit({ state: "error", error: detail ?? l10n("phone.ui.standby-error", "Standby error"), activeRentals });
        return;
      // "ended" and "released" both mean a thread let go; the truth is the live count either way, and
      // a successful poll after an error is what clears the error.
      default:
        this.emit({
          state: activeRentals > 0 ? "renting" : "online",
          error: null,
          activeRentals,
        });
    }
  }
}
