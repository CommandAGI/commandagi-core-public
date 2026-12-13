/**
 * Capture requests near the phone: the supplier side of "capture this place". A capture request is a marketplace
 * request of kind `capture` (its budget, its deadline and its place), posted from the marketplace app or by an agent,
 * and written as `Requests/<id>.contract.tsx` in the poster's Drive. Its budget is held in escrow from the post; the
 * poster's accept of the delivery pays it to the claimer (docs/billing.md § a service request's escrow). This module is
 * the API client for the board (`GET /services/requests?kind=capture&near=`), the claim, the delivery
 * (`POST /services/requests/:id/deliver`, from Worker mode) and the claimer's own list
 * (`GET /me/service-requests/claimed`), plus pure helpers (parse and sort, the request's address for a report) kept
 * import-light for unit testing.
 */
import { getApiKey, getBaseUrl } from "./config";
import { measureApi } from "./diagnostics";
import { haversineMeters, formatDistance } from "./jobs";
import { l10n } from "./i18n";

export { formatDistance };

/** A capture request as `GET /services/requests?kind=capture&near=` returns it. */
export interface CaptureRequest {
  id: string;
  title: string;
  brief: string;
  budgetCents: number;
  deadline: number | null;
  place: { lat: number; lng: number; radiusM?: number };
  /** The poster's account: a person's bare id, or `acct:org:<id>`. */
  customerPrincipal: string;
  /** The request's file in the poster's Drive (`Requests/<id>.contract.tsx`). */
  requestPath: string | null;
  /** open | claimed | delivered | accepted | rejected | cancelled | expired. */
  status: string;
  /** The budget still held in escrow; 0 once it was paid or returned. */
  escrowedCents: number;
  /** The claimer's delivery, and why the poster sent the last one back: only on the claimer's own list. */
  deliveryUrl: string | null;
  rejectedReason: string | null;
  createdAt: number;
  distanceM?: number;
}

/** One raw entry as a CaptureRequest, or null when it lacks a place or an id. */
export function parseCaptureRequest(raw: unknown): CaptureRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const place = r.place as Record<string, unknown> | null | undefined;
  if (typeof r.id !== "string" || !place || typeof place.lat !== "number" || typeof place.lng !== "number") return null;
  return {
    id: r.id,
    title: typeof r.title === "string" ? r.title : "",
    brief: typeof r.brief === "string" ? r.brief : "",
    budgetCents: typeof r.budgetCents === "number" ? r.budgetCents : 0,
    deadline: typeof r.deadline === "number" ? r.deadline : null,
    place: {
      lat: place.lat,
      lng: place.lng,
      ...(typeof place.radiusM === "number" ? { radiusM: place.radiusM } : {}),
    },
    customerPrincipal: typeof r.customerPrincipal === "string" ? r.customerPrincipal : "",
    requestPath: typeof r.requestPath === "string" ? r.requestPath : null,
    status: typeof r.status === "string" ? r.status : "open",
    escrowedCents: typeof r.escrowedCents === "number" ? r.escrowedCents : 0,
    deliveryUrl: typeof r.deliveryUrl === "string" ? r.deliveryUrl : null,
    rejectedReason: typeof r.rejectedReason === "string" ? r.rejectedReason : null,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : 0,
    distanceM: typeof r.distanceM === "number" ? r.distanceM : undefined,
  };
}

/** Parse the board's answer, nearest first (the API sorts it; a missing distance is measured from `origin`). */
export function parseNearbyRequests(body: unknown, origin?: { lat: number; lng: number } | null): CaptureRequest[] {
  const list = (body as { requests?: unknown })?.requests;
  if (!Array.isArray(list)) return [];
  const out = list
    .map(parseCaptureRequest)
    .filter((r): r is CaptureRequest => r !== null)
    .map((r) => ({ ...r, distanceM: r.distanceM ?? (origin ? haversineMeters(origin, r.place) : undefined) }));
  out.sort((a, b) =>
    a.distanceM != null && b.distanceM != null && a.distanceM !== b.distanceM ? a.distanceM - b.distanceM : b.createdAt - a.createdAt,
  );
  return out;
}

/**
 * The request's address, `cloud://home/<poster's account>/<its file>`: what a report and a block name. The API reads
 * the account from it (`subjectOf`, api-worker data/blocks.ts), as for any file of a home.
 */
export function requestRef(r: Pick<CaptureRequest, "customerPrincipal" | "requestPath" | "id">): string {
  const account = r.customerPrincipal.replace(/^acct:(?:org|user):/, "");
  return `cloud://home/${account}/${r.requestPath ?? `Requests/${r.id}.contract.tsx`}`;
}

/** Authorization header for the stored `cagi_…` key, or an empty object if unauthenticated. */
async function authHeaders(): Promise<Record<string, string>> {
  const key = await getApiKey();
  return key ? { authorization: `Bearer ${key}` } : {};
}

/** Open capture requests near a point, nearest first. */
export async function fetchNearbyCaptureRequests(opts: { lat: number; lng: number; radiusKm?: number }): Promise<CaptureRequest[]> {
  const base = await getBaseUrl();
  const radiusKm = opts.radiusKm ?? 25;
  const url = `${base.replace(/\/$/, "")}/v1/services/requests?kind=capture&near=${opts.lat},${opts.lng}&radiusKm=${radiusKm}`;
  const headers = { accept: "application/json", ...(await authHeaders()) };
  const res = await measureApi("requests/nearby", () => fetch(url, { headers }));
  if (!res.ok) throw new Error(l10n("phone.ui.requests-failed-status", "requests failed ({status})", { status: res.status }));
  return parseNearbyRequests(await res.json().catch(() => ({})), { lat: opts.lat, lng: opts.lng });
}

/** Claim a capture request as this person: `POST /services/requests/:id/claim`. The request then names them. */
export async function claimCaptureRequest(id: string): Promise<CaptureRequest | null> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/services/requests/${encodeURIComponent(id)}/claim`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
  });
  const json = (await res.json().catch(() => ({}))) as { request?: unknown; error?: string };
  if (!res.ok) throw new Error(json.error || l10n("phone.ui.claim-failed-status", "claim failed ({status})", { status: res.status }));
  return parseCaptureRequest(json.request);
}

/** The requests this person claimed, newest first: what is to deliver, waits for the poster, or was paid. */
export async function fetchClaimedRequests(): Promise<CaptureRequest[]> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/me/service-requests/claimed`, {
    headers: { accept: "application/json", ...(await authHeaders()) },
  });
  if (!res.ok) throw new Error(l10n("phone.ui.requests-failed-status", "requests failed ({status})", { status: res.status }));
  const list = ((await res.json().catch(() => ({}))) as { requests?: unknown }).requests;
  return Array.isArray(list) ? list.map(parseCaptureRequest).filter((r): r is CaptureRequest => r !== null) : [];
}

/**
 * Deliver the capture to the claimed request: `POST /services/requests/:id/deliver` with a link to it. The poster then
 * accepts (the escrow pays this person) or sends it back with a reason.
 */
export async function deliverCaptureRequest(id: string, artifactUrl: string): Promise<CaptureRequest | null> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/services/requests/${encodeURIComponent(id)}/deliver`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ artifactUrl }),
  });
  const json = (await res.json().catch(() => ({}))) as { request?: unknown; error?: string };
  if (!res.ok) throw new Error(json.error || l10n("phone.ui.submit-failed-status", "submit failed ({status})", { status: res.status }));
  return parseCaptureRequest(json.request);
}
