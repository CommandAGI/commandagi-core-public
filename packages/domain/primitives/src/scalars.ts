import { greatCircleDistanceM } from "@commandagi/geo-core";
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

/**
 * Pure, generic scalar primitives shared across open packages.
 */

export const Id = lazySchema(() => z.string().min(1));
export type Id = z.infer<typeof Id>;

/**
 * Nominal wrapper so the compiler distinguishes ID spaces that share a runtime
 * representation (strings) without adding any runtime overhead.
 */
export type Brand<T, B extends string> = T & { readonly __brand: B };

export const Timestamp = lazySchema(() => z.number().int().describe("epoch milliseconds"));

export const Region = lazySchema(() => z.enum([
  "us-central1",
  "us-east1",
  "us-east-2",
  "europe-west4",
  "asia-southeast1",
]));
export type Region = z.infer<typeof Region>;

/** ISO 3166-1 alpha-2 country code for each known cloud region. */
export const REGION_COUNTRY: Readonly<Record<Region, string>> = Object.freeze({
  "us-central1": "US",
  "us-east1": "US",
  "us-east-2": "US",
  "europe-west4": "NL",
  "asia-southeast1": "SG",
});

/** The country a region string is in, or null when unrecognised. */
export function countryOfRegion(region: string | null | undefined): string | null {
  if (!region) return null;
  const parsed = Region.safeParse(region);
  return parsed.success ? REGION_COUNTRY[parsed.data] : null;
}

/** Public vanity handle: 3-30 chars, lowercase letters/digits/underscore. */
export const Handle = lazySchema(() =>
  z
    .string()
    .min(3)
    .max(30)
    .regex(/^[a-z0-9_]+$/, "handle must be lowercase letters, digits, or underscores"),
);
export type Handle = z.infer<typeof Handle>;

/** Reserved handles: top-level route segments and system names not claimable as vanity handles. */
export const RESERVED_HANDLES = new Set<string>([
  "me",
  "admin",
  "administrator",
  "root",
  "system",
  "support",
  "help",
  "staff",
  "official",
  "commandagi",
  "api",
  "app",
  "www",
  "mail",
  "settings",
  "dashboard",
  "new",
  "explore",
  "env",
  "environments",
  "user",
  "users",
  "project",
  "orgs",
  "agent",
  "agents",
  "thread",
  "threads",
  "snapshots",
  "billing",
  "invites",
  "login",
  "logout",
  "signup",
  "signin",
  "auth",
  "about",
  "pricing",
  "status",
  "legal",
  "privacy",
  "terms",
  "null",
  "undefined",
  "anon",
  "anonymous",
  "home",
  "guest",
  "visitor",
  "visitors",
  "marketplace",
  "market",
  "listing",
  "listings",
  "recommended",
  "apps",
  "files",
  "drive",
  "code",
  "search",
  "skills",
  "integrations",
  "connections",
  "watch",
  "published",
  "preview",
  "shop",
  "cart",
  "checkout",
  "embodiment",
  "devices",
  "template",
  "templates",
  "service",
  "services",
  "providers",
  "sites",
  "docs",
  "blog",
]);

export function isReservedHandle(slug: string): boolean {
  if (RESERVED_HANDLES.has(slug)) return true;
  if (/^[uo]_/.test(slug)) return true;
  return false;
}

/** Normalize an email address for storage/lookup: trim, lowercase, strip surrounding `<...>`. */
export function normalizeEmail(raw: string): string {
  let s = (raw || "").trim();
  const m = s.match(/<([^>]+)>/);
  if (m) s = m[1]!;
  return s.trim().toLowerCase();
}

/** Open model I/O modality string (e.g. "text", "image", "audio", "mesh", ...). */
export type ModelModality = string;

/** Great-circle distance in meters between two `{ lat, lng }` WGS84 points. */
export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  return greatCircleDistanceM({ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng });
}
