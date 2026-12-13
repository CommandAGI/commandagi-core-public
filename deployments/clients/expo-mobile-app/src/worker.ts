/**
 * Worker mode — the account-level supply-side identity (docs/architecture/economy/WORKER_MODE.md). This module is the
 * mobile client for the `/worker/*` API contract (status / enable / disable) plus a *stable embodiment
 * identity* for the phone so it registers as a persistent embodiment in the account's registry rather
 * than a fresh session-scoped one each time (§8, phone-as-daemon).
 *
 * The API client + the status shape are kept import-light (only config) so they're easy to unit test;
 * the React hook lives in `useWorkerStatus.ts`.
 */
import * as SecureStore from "expo-secure-store";
import * as Crypto from "expo-crypto";
import { getApiKey, getBaseUrl, getWebUrl } from "./config";

/** The provider/worker kinds a person can opt into (mirrors the web `ProviderKind` subset that a
 *  phone-as-worker can actually fulfill). */
export type WorkerKind = "robot" | "humanoid" | "human-gig";

/** Worker lifecycle status returned by `GET /worker/status`. */
export interface WorkerStatus {
  /** The denormalized opt-in flag (fast UI gate). */
  workerEnabled: boolean;
  /** Who enabled it: `self` or `org:<id>`. */
  workerEnabledBy: string | null;
  /** Lifecycle stage label (e.g. "disabled" | "enabled" | "onboarded" | …). */
  stage: string | null;
  /** True when Stripe Connect onboarding still needs to be completed. */
  needsOnboarding: boolean;
  /** True once payouts are live (Stripe Connect charges/payouts enabled). */
  payoutsEnabled: boolean;
  /** Raw Stripe payout status string, if surfaced. */
  payoutStatus: string | null;
  /** Government-ID (KYC) verified via Stripe Identity — an onboarding gate before payout/availability. */
  idVerified: boolean;
  /** The member's OWN acceptance of the current worker agreement (org enablement never implies it).
   *  Defaults true when the server predates the field, so old servers don't lock the gate shut. */
  agreementAccepted: boolean;
  /** Supplier presence (online) — informational. */
  online: boolean;
  /** When set, this worker is an org resource (Model B); payouts settle to the org. */
  managedByOrgId: string | null;
  /** ISO country code on file (prefill for onboarding). */
  country: string | null;
  /** Provider kinds already on file (prefill / skip the profile step). */
  providerKinds: string[];
  /** When the in-app profile was completed (null = not yet). */
  profileCompletedAt: number | null;
  /** Workforces (labor pools) the person belongs to, with per-pool `active` presence. The master
   *  `online` switch gates all of them (docs/architecture/economy/WORKER_MODE.md §8b). */
  workforces: WorkforceMembership[];
}

/** A workforce the person belongs to + whether they're currently supplying it. */
export interface WorkforceMembership {
  orgId: string;
  name: string;
  joinedAt: number;
  active: boolean;
}

/** A safe default used before the first fetch resolves (treated as "not a worker"). */
export const EMPTY_WORKER_STATUS: WorkerStatus = {
  workerEnabled: false,
  workerEnabledBy: null,
  stage: null,
  needsOnboarding: true,
  payoutsEnabled: false,
  payoutStatus: null,
  idVerified: false,
  agreementAccepted: false,
  online: false,
  managedByOrgId: null,
  country: null,
  providerKinds: [],
  profileCompletedAt: null,
  workforces: [],
};

/** Parse the workforces array defensively (unknown server shape). */
function parseWorkforces(raw: unknown): WorkforceMembership[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w): w is Record<string, unknown> => !!w && typeof w === "object")
    .map((w) => ({
      orgId: typeof w.orgId === "string" ? w.orgId : "",
      name: typeof w.name === "string" ? w.name : "Workforce",
      joinedAt: typeof w.joinedAt === "number" ? w.joinedAt : 0,
      active: w.active == null ? true : !!w.active,
    }))
    .filter((w) => w.orgId);
}

/** Coerce a raw `/worker/status` body into a typed {@link WorkerStatus} (defensive — unknown server). */
export function parseWorkerStatus(raw: unknown): WorkerStatus {
  if (!raw || typeof raw !== "object") return { ...EMPTY_WORKER_STATUS };
  const r = raw as Record<string, unknown>;
  const kinds = Array.isArray(r.providerKinds)
    ? (r.providerKinds.filter((k) => typeof k === "string") as string[])
    : [];
  return {
    workerEnabled: !!r.workerEnabled,
    workerEnabledBy: typeof r.workerEnabledBy === "string" ? r.workerEnabledBy : null,
    stage: typeof r.stage === "string" ? r.stage : null,
    needsOnboarding: r.needsOnboarding == null ? !r.payoutsEnabled : !!r.needsOnboarding,
    payoutsEnabled: !!r.payoutsEnabled,
    payoutStatus: typeof r.payoutStatus === "string" ? r.payoutStatus : null,
    idVerified: !!r.idVerified,
    agreementAccepted: r.agreementAccepted == null ? true : !!r.agreementAccepted,
    online: !!r.online,
    managedByOrgId: typeof r.managedByOrgId === "string" ? r.managedByOrgId : null,
    country: typeof r.country === "string" ? r.country : null,
    providerKinds: kinds,
    profileCompletedAt: typeof r.profileCompletedAt === "number" ? r.profileCompletedAt : null,
    workforces: parseWorkforces(r.workforces),
  };
}

/** Authorization header for the stored `cagi_…` key, or an empty object if unauthenticated. */
async function authHeaders(): Promise<Record<string, string>> {
  const key = await getApiKey();
  return key ? { authorization: `Bearer ${key}` } : {};
}

/** GET /worker/status — the caller's worker lifecycle status. Throws on a non-2xx. */
export async function fetchWorkerStatus(): Promise<WorkerStatus> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/worker/status`, {
    headers: { accept: "application/json", ...(await authHeaders()) },
  });
  if (!res.ok) throw new Error(`worker/status failed (${res.status})`);
  return parseWorkerStatus(await res.json().catch(() => ({})));
}

/** POST /worker/enable { agreed: true } — records the worker-agreement consent + flips the flag on. */
export async function enableWorker(): Promise<WorkerStatus> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/worker/enable`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ agreed: true }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error || `worker/enable failed (${res.status})`);
  return parseWorkerStatus(json);
}

/** POST /workforces/:orgId/active — pause/resume one workforce (the master `online` switch gates all). */
export async function setWorkforceActive(orgId: string, active: boolean): Promise<WorkerStatus> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/workforces/${orgId}/active`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ active }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error || `workforces/active failed (${res.status})`);
  return parseWorkerStatus(json);
}

/**
 * Persist the in-app provider profile (country + provider kinds) through the same door the web
 * onboarding uses, `POST /connect/profile`, with the app's `cagi_` key. The API stamps the completion
 * time, so the adaptive onboarding skips the step next time. The Stripe KYC/bank step is separate.
 */
export async function saveProviderProfile(input: {
  country: string;
  providerKinds: string[];
}): Promise<void> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/connect/profile`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({
      country: input.country.slice(0, 2).toUpperCase(),
      providerKinds: input.providerKinds.slice(0, 8),
    }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error || `provider profile save failed (${res.status})`);
  }
}

/** POST /worker/disable — opt out of worker mode. */
export async function disableWorker(): Promise<WorkerStatus> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/worker/disable`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
  });
  if (!res.ok) throw new Error(`worker/disable failed (${res.status})`);
  return parseWorkerStatus(await res.json().catch(() => ({})));
}

/** True when the worker is fully ready to take work. Trusts the server's `needsOnboarding` (which
 *  accounts for org-managed payouts, Model B, and the member's own consent) rather than requiring a
 *  personal payout account — an org-managed worker never has one. */
export function workerReady(status: WorkerStatus): boolean {
  return status.workerEnabled && status.agreementAccepted && !status.needsOnboarding;
}

/**
 * The web Stripe Connect onboarding URL to open in a browser for the payout/KYC step. The mobile app
 * does not re-implement Connect; it hands off to the web flow, which round-trips to Stripe and lands
 * the user back. `?onboard=1` tells the Sell page to auto-open the Connect wizard.
 */
export async function workerConnectUrl(): Promise<string> {
  const web = await getWebUrl();
  return `${web.replace(/\/$/, "")}/v1/sell?onboard=1`;
}

// ─── persistent phone embodiment identity (docs/architecture/economy/WORKER_MODE.md §8) ───────────────

const KEY_EMBODIMENT_ID = "commandagi.phoneEmbodimentId";

/**
 * A *stable* per-install embodiment id for the phone, so the phone presents the same identity across app
 * launches / worker sessions instead of a fresh random one each time (the prerequisite for it being a
 * persistent embodiment in the account registry rather than a session-scoped throwaway). Generated once
 * and cached in the keychain; survives until the app is uninstalled.
 *
 * NOTE: the *server* must honor this id (reuse the embodiment row keyed by it) for true persistence — see
 * the report's "API change still needed" note. Sending it is forward-compatible: the current API
 * ignores unknown fields, so this is safe to ship ahead of the server change.
 */
export async function getPhoneEmbodimentId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEY_EMBODIMENT_ID);
  if (existing) return existing;
  const id = `phone-${Crypto.randomUUID()}`;
  await SecureStore.setItemAsync(KEY_EMBODIMENT_ID, id);
  return id;
}
