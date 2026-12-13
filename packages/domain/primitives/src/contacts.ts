/**
 * Contacts — a per-user ADDRESS BOOK, kept deliberately general purpose (not email-specific). A
 * contact is a person/email known to a single platform user, with optional name/org/phone/notes/tags.
 *
 * Ownership & visibility (the load-bearing rules):
 *   - Every contact is owned by exactly one `userId`. Contacts are NEVER shared between users — the
 *     same correspondent can exist independently in many users' books.
 *   - Books fill automatically from email traffic (inbound senders accrue to the address's
 *     grant-holders; outbound recipients accrue to the acting user) and can also be edited by hand.
 *   - Only ADMINS surface contacts (the admin /contacts browser + admin-gated agent tools). They are
 *     never exposed in any non-admin interface, API, or UX.
 *
 * `email` is normalized via {@link normalizeEmail} (lowercased, display-name stripped) and is the
 * dedupe key within a user's book.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import { normalizeEmail } from "./scalars.js";

/** How a contact first entered a user's book. */
export const ContactSource = lazySchema(() => z.enum(["inbound", "outbound", "manual", "agent"]));
export type ContactSource = z.infer<typeof ContactSource>;
export const CONTACT_SOURCES = ContactSource.options;

/** A contact as surfaced to admins (DB row → API shape; `tags` split from its stored CSV form). */
export const Contact = lazySchema(() => z.object({
  id: z.string(),
  /** Owner — the platform user whose address book this entry belongs to. */
  userId: z.string(),
  email: z.string(),
  name: z.string().default(""),
  organization: z.string().default(""),
  phone: z.string().default(""),
  notes: z.string().default(""),
  tags: z.array(z.string()).default([]),
  source: ContactSource.default("manual"),
  inboundCount: z.number().int().default(0),
  outboundCount: z.number().int().default(0),
  firstSeenAt: z.number(),
  lastSeenAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
}));
export type Contact = z.infer<typeof Contact>;

/** The editable fields of a contact (manual create/edit + agent save tool). */
export const ContactInput = lazySchema(() => z.object({
  email: z.string().min(1),
  name: z.string().optional(),
  organization: z.string().optional(),
  phone: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(z.string()).optional(),
}));
export type ContactInput = z.infer<typeof ContactInput>;

/**
 * Extract the display name from a header address like `"Jane Doe" <jane@x.com>` or `Jane <jane@x.com>`.
 * Returns "" when the string is a bare address (no name) — callers keep any existing name in that case.
 */
export function contactNameFromAddress(raw: string): string {
  const s = (raw || "").trim();
  const m = s.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
  return m ? m[1]!.trim() : "";
}

/** Normalize the dedupe key for a contact email (re-exported convenience). */
export function normalizeContactEmail(raw: string): string {
  return normalizeEmail(raw);
}

/** Parse a stored CSV tag string into a clean, de-duplicated, trimmed array. */
export function parseContactTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** Serialize a tag array back to the stored CSV form. */
export function serializeContactTags(tags: string[] | null | undefined): string {
  return (tags ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .join(",");
}
