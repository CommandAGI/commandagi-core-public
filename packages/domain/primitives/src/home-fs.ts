/**
 * THE `/home` NAMESPACE — one global filesystem path space over every owner.
 *
 * Until now a Drive path was owner-RELATIVE: `Documents/notes.txt` meant nothing without the
 * `(ownerType, ownerId)` carried alongside it in request context. Two half-built owner-in-path spaces
 * grew up around that gap — `shell-fs.ts`'s `/home/<user>` (hardcoded to a single owner) and WebDAV's
 * `/dav/u/…` vs `/dav/p/<orgId>/…`. This module is the one that replaces both:
 *
 *     /home/<handle>/…     every owner's files, in one namespace
 *     ~                    an alias for the caller's own `/home/<handle>`
 *
 * ## Why a handle and not an id
 *
 * The handle is an ALIAS resolved at route time, never a storage key. `drive_files` stays keyed on
 * `(ownerType, ownerId, path)` and an R2 key stays `drive/<type>/<id>/<fileId>` — neither contains a
 * path or a handle. So claiming or changing a handle is a rename of exactly one row, not a rewrite of
 * everything the owner has ever stored. That property is what makes a visitor's eventual signup free:
 * `/home/<opaque>` becomes `/home/alice` and not one byte moves.
 *
 * ## Why `/home` and not `/users`
 *
 * `~` has to expand to something, and `$HOME` = `/home/<you>` is the only spelling where the tilde is
 * not an arbitrary alias. It is also already what `shell-fs.ts` prints today. And it keeps the
 * FILESYSTEM namespace (`/home/<handle>`) lexically distinct from the WEB route (`/user/<handle>`), so
 * the two can never be confused for one another — which is the mistake the plural invites.
 *
 * Orgs live here too. There are exactly two owners on this platform (docs/architecture/platform/ORGANIZATIONS.md),
 * they share one slug pool, and `/home/acme` reads correctly.
 */
import { Handle, isReservedHandle } from "./scalars.js";

/** The single top-level directory every owner's files hang under. */
export const HOME_ROOT = "home";

/**
 * The read-only home every first-time visitor sees before they have one of their own. A real owner
 * with a real handle — not a null case — so the guest landing surface is `readdir` like any other and
 * needs no branch of its own.
 */
export const GUEST_HANDLE = "guest";

/** Owner kinds that can hold a handle. Mirrors `DriveOwner["type"]` in the API's drive layer. */
export type HandleOwnerType = "user" | "org";

export interface HomeOwnerRef {
  type: HandleOwnerType;
  id: string;
}

/**
 * The opaque handle an owner gets before they claim a pretty one.
 *
 * Deliberately NOT derived from an email local part or a person's name: a default handle is published
 * at `/user/<handle>` and printed in every shell prompt, so deriving it from an identifier the owner
 * gave us for a different purpose would leak that identifier to the whole internet. An org's name is
 * already public, so an org may be seeded from its name instead (see the backfill migration); a user
 * may not.
 */
export function defaultHandleFor(owner: HomeOwnerRef): string {
  const prefix = owner.type === "org" ? "o_" : "u_";
  const body = owner.id.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  // `Handle` caps at 30 and requires >= 3; ids are uuids, so the slice is the binding constraint.
  return `${prefix}${body.slice(0, 24) || "0"}`;
}

/** Is this a well-formed handle? (Reservation is a separate question — see {@link isReservedHandle}.) */
export function isValidHandle(slug: string): boolean {
  return Handle.safeParse(slug).success;
}

/** The absolute `/home` path of an owner's root, with no leading slash (`normPath` convention). */
export function homeRootOf(handle: string): string {
  return `${HOME_ROOT}/${handle}`;
}

/** Join an owner-relative Drive path onto its `/home/<handle>` root. */
export function homePathOf(handle: string, rel: string): string {
  const clean = rel.replace(/^\/+|\/+$/g, "");
  return clean ? `${homeRootOf(handle)}/${clean}` : homeRootOf(handle);
}

export interface ParsedHomePath {
  /** The owner segment. */
  handle: string;
  /** The owner-RELATIVE Drive path — exactly what `drive_files.path` + `name` still store. */
  rel: string;
}

/**
 * Split an absolute `/home/<handle>/…` path into its owner and the owner-relative remainder.
 *
 * Returns null for anything that is not under `/home/<handle>` — including bare `/home` itself, which
 * is a synthetic listing of owners rather than an owner's root. Callers must treat null as "not my
 * namespace" and fall through to the next provider, never as an error.
 *
 * ## This checks PATH SAFETY, not naming policy — deliberately
 *
 * It rejects `.` and `..` (a path segment that would escape the namespace) and nothing else. It does
 * NOT apply {@link Handle}, because that schema governs what a NEW handle may be CLAIMED as, and the
 * two are not the same question. Handles predating it are real and in the database right now —
 * `org-airbnb`, `partner-atlas`, `charterhouse-sterling` all contain hyphens, which `Handle`'s
 * `^[a-z0-9_]+$` forbids. Validating shape here would have quietly made every one of those owners
 * unaddressable in the filesystem while their `/user/<handle>` page kept working.
 *
 * Whether a segment names a real owner is answered by the resolver's lookup, which is the only place
 * that actually knows. An unknown segment 404s; it does not need a regex to pre-empt it.
 */
export function parseHomePath(path: string): ParsedHomePath | null {
  const segs = path
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  if (segs[0] !== HOME_ROOT) return null;
  const handle = segs[1];
  if (!handle || handle === "." || handle === "..") return null;
  return { handle, rel: segs.slice(2).join("/") };
}

/** Is this path inside the `/home` namespace at all (including the bare `/home` listing)? */
export function isUnderHome(path: string): boolean {
  const p = path.replace(/^\/+|\/+$/g, "");
  return p === HOME_ROOT || p.startsWith(`${HOME_ROOT}/`);
}
