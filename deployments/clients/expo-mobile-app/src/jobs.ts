/**
 * Jobs — the supplier side of the Exchange. A "job" is a geo-pinned bid the platform surfaced near
 * you: a resource class someone wants filled, at a credits/min price, within some radius. This module
 * holds the API client for `GET /jobs/nearby` + `POST /markets/:id/orders/:orderId/accept`, plus pure
 * helpers (parse/sort the response, derive distance) kept import-free for unit testing.
 */
import { getApiKey, getBaseUrl } from "./config";
import { DEFAULT_REGION } from "./presence";
import { measureApi } from "./diagnostics";
import { haversineMeters, resourceClassKind } from "@commandagi/primitives";

/** A geo pin attached to a job (where the work is). */
export interface JobGeo {
  lat: number;
  lng: number;
  radiusM?: number;
}

/** A nearby job (bid) as returned by `/jobs/nearby`. */
export interface Job {
  id: string;
  /** The market the job rests on; the worker accepts it through that market's door. */
  marketId: string;
  resourceClass: string;
  region: string;
  side: string;
  price: number;
  qty: number;
  geo?: JobGeo;
  job?: { label?: string; estMinutes?: number; setupCost?: number };
  createdAt: number;
}

/** A job with a precomputed distance (meters) from the supplier, when both points are known. */
export interface JobWithDistance extends Job {
  distanceM: number | null;
}

/**
 * Great-circle distance in meters between two lat/lng points.
 *
 * Re-exported, not reimplemented. This was a fifth verbatim copy of the same haversine — the two in
 * `packages/domain/core` (`market.ts`, `providers.ts`), the flat-earth one in the api's imagery clients, and
 * `@commandagi/geo-core`'s. The phone shows a distance from the same order book the api matches on,
 * so a phone that measures the earth its own way is a phone that can disagree with the server about
 * whether a job is in radius.
 */
export { haversineMeters };

/** Human-friendly distance label, e.g. "120 m" / "3.4 km", or null when unknown. */
export function formatDistance(distanceM: number | null): string | null {
  if (distanceM == null || !Number.isFinite(distanceM)) return null;
  if (distanceM < 1000) return `${Math.round(distanceM)} m`;
  return `${(distanceM / 1000).toFixed(1)} km`;
}

/** A safe label for a job (falls back to a humanized resource class). */
export function jobLabel(job: Job): string {
  const label = job.job?.label?.trim();
  if (label) return label;
  return job.resourceClass.replace(/[._]/g, " ");
}

/**
 * What the phone *becomes* when it fills a job, derived from the resource class:
 *   - "camera" — stream-only (recording / camera / data-stream): hold the phone, point it.
 *   - "robot"  — a teleoperated actuator (byo.robot, humanoid): camera + on-screen control actions.
 *   - "human"  — a located human gig (seat.*): camera + on-screen instructions for the person.
 * Both "robot" and "human" kinds are a *person* holding the phone — they stream the camera and
 * receive on-screen actions, so Worker mode frames them as a "Worker" (only "camera" is pure
 * stream). The kind still distinguishes the resource class for routing; the human-facing label does
 * not say "Robot" of a person.
 */
export type JobEmbodimentKind = "camera" | "robot" | "human";
export function jobEmbodimentKind(resourceClass: string): JobEmbodimentKind {
  const rc = resourceClass.toLowerCase();
  // THE CLASS → KIND QUESTION IS CORE'S, and this function is the phone-role projection of it.
  //
  // It used to answer independently, and the two answers had drifted: this said every `seat.` was a
  // human gig, `deployments/platform/cloudflare/web-app-worker`'s table said `seat.windows` was a machine. Both were right about the classes
  // they actually saw. `resourceClassKind` now owns the split (OS seats are machines, other seats are
  // people) and both call it, so the disagreement cannot come back.
  //
  // The heuristics below survive because they answer something core does not: `byo.recording` and
  // `data.stream` are not resource classes core knows, and the phone's ROLE is a narrower question
  // than the supplier's kind — a phone filling a `robot.humanoid` job is still a person holding it.
  switch (resourceClassKind(rc)) {
    case "human":
      return "human";
    case "camera":
      return "camera";
    case "robot":
      return "robot";
    default:
      break;
  }
  if (
    rc.includes("record") ||
    rc.includes("camera") ||
    rc.includes("stream") ||
    rc.startsWith("data")
  )
    return "camera";
  return "robot"; // byo.robot, robot.humanoid, …
}

/** Coerce one raw entry from the API into a typed Job, or null if it's missing required fields. */
export function parseJob(raw: unknown): Job | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.resourceClass !== "string" || typeof r.marketId !== "string")
    return null;
  const geoRaw = r.geo as Record<string, unknown> | undefined;
  const geo =
    geoRaw && typeof geoRaw.lat === "number" && typeof geoRaw.lng === "number"
      ? {
          lat: geoRaw.lat,
          lng: geoRaw.lng,
          radiusM: typeof geoRaw.radiusM === "number" ? geoRaw.radiusM : undefined,
        }
      : undefined;
  const jobRaw = r.job as Record<string, unknown> | undefined;
  const job = jobRaw
    ? {
        label: typeof jobRaw.label === "string" ? jobRaw.label : undefined,
        estMinutes: typeof jobRaw.estMinutes === "number" ? jobRaw.estMinutes : undefined,
        setupCost: typeof jobRaw.setupCost === "number" ? jobRaw.setupCost : undefined,
      }
    : undefined;
  return {
    id: r.id,
    marketId: r.marketId,
    resourceClass: r.resourceClass,
    region: typeof r.region === "string" ? r.region : DEFAULT_REGION,
    side: typeof r.side === "string" ? r.side : "bid",
    price: typeof r.price === "number" ? r.price : 0,
    qty: typeof r.qty === "number" ? r.qty : 1,
    geo,
    job,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : 0,
  };
}

/**
 * Parse + annotate + sort the `/jobs/nearby` response. Given the raw `{jobs:[...]}` body and the
 * supplier's coords (optional), produce typed jobs with distances, sorted nearest-first (jobs with a
 * known distance before unknown ones), and newest-first as the tiebreak.
 */
export function parseNearbyJobs(
  body: unknown,
  origin?: { lat: number; lng: number } | null,
): JobWithDistance[] {
  const list = (body as { jobs?: unknown })?.jobs;
  if (!Array.isArray(list)) return [];
  const jobs = list
    .map(parseJob)
    .filter((j): j is Job => j !== null)
    .map(
      (j): JobWithDistance => ({
        ...j,
        distanceM: origin && j.geo ? haversineMeters(origin, j.geo) : null,
      }),
    );
  jobs.sort((a, b) => {
    if (a.distanceM != null && b.distanceM != null) {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    } else if (a.distanceM != null) {
      return -1;
    } else if (b.distanceM != null) {
      return 1;
    }
    return b.createdAt - a.createdAt;
  });
  return jobs;
}

/** Authorization header for the stored `cagi_…` key, or an empty object if unauthenticated. */
async function authHeaders(): Promise<Record<string, string>> {
  const key = await getApiKey();
  return key ? { authorization: `Bearer ${key}` } : {};
}

/** Build the `/jobs/nearby` query string. Pure for testing. */
export function nearbyQuery(opts: {
  lat?: number;
  lng?: number;
  radiusM?: number;
  resourceClass?: string;
  region?: string;
}): string {
  const q = new URLSearchParams();
  if (typeof opts.lat === "number") q.set("lat", String(opts.lat));
  if (typeof opts.lng === "number") q.set("lng", String(opts.lng));
  if (typeof opts.radiusM === "number") q.set("radiusM", String(opts.radiusM));
  if (opts.resourceClass) q.set("class", opts.resourceClass);
  q.set("region", opts.region || DEFAULT_REGION);
  return q.toString();
}

/** Fetch nearby jobs and return them parsed + sorted (nearest-first when coords are known). */
export async function fetchNearbyJobs(opts: {
  lat?: number;
  lng?: number;
  radiusM?: number;
  resourceClass?: string;
  region?: string;
}): Promise<JobWithDistance[]> {
  const base = await getBaseUrl();
  const qs = nearbyQuery(opts);
  // Wrapped in measureApi so its latency feeds the first-party `$perf` `api_latency` rollup.
  const headers = { accept: "application/json", ...(await authHeaders()) };
  const res = await measureApi("jobs/nearby", () =>
    fetch(`${base.replace(/\/$/, "")}/v1/jobs/nearby?${qs}`, { headers }),
  );
  if (!res.ok) throw new Error(`jobs/nearby failed (${res.status})`);
  const body = await res.json().catch(() => ({}));
  const origin =
    typeof opts.lat === "number" && typeof opts.lng === "number"
      ? { lat: opts.lat, lng: opts.lng }
      : null;
  return parseNearbyJobs(body, origin);
}

export interface AcceptResult {
  accepted: boolean;
  fills?: unknown;
}

/**
 * Accept a job: `POST /markets/:id/orders/:orderId/accept`. The worker offers to fill the bid at its
 * price, declaring the job's own pin so the match stays geo-scoped. The market's four gates answer it.
 */
export async function acceptJob(job: Job): Promise<AcceptResult> {
  const base = await getBaseUrl();
  const market = encodeURIComponent(job.marketId);
  const id = encodeURIComponent(job.id);
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/markets/${market}/orders/${id}/accept`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify({ limitPrice: String(job.price), ...(job.geo ? { geo: job.geo } : {}) }),
  });
  const json = (await res.json().catch(() => ({}))) as AcceptResult & { error?: string };
  if (!res.ok) throw new Error(json.error || `accept failed (${res.status})`);
  return { accepted: !!json.accepted, fills: json.fills };
}
