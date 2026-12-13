/**
 * THE MOUNT TABLE — the (segment, store) shape the one path namespace mounts a store under, and the
 * two DYNAMIC roots (`/home/<handle>`, `/mnt/<mountId>`) that give ownership a place to live off the
 * path (docs/records/decisions/2026-09-09-mount-point-grammar-is-the-shipped-home-and-mnt-roots.md).
 *
 * `HOME_ROOT`/`MNT_ROOT` and their path grammar already ship from `@commandagi/core` — this module
 * does not redeclare them. What it adds is the piece the grammar alone doesn't give you: turning
 * "an owner resolved to a handle" into an `FsMount` whose `store` and `owner` are already bound, so a
 * `Filesystem` built from these mounts never receives an owner as a call parameter.
 *
 * RESERVED_ROOTS is deliberately NOT a full port of `deployments/platform/cloudflare/api-worker/src/data/vfs/kernel.ts`'s `route()`.
 * That if-chain also encodes sub-path precedence (containers before mounts, the command plane carved
 * out of `.commandagi` before the rest of it, a market winning a `markets/` collision, …) that is
 * Phase B's porting job against THIS frozen interface, not Phase A's to guess at from a static read.
 * What's listed here is only the outer, single-segment reservations that hold regardless of that
 * precedence — the ones a store declares itself as living at, unconditionally.
 */
import { HOME_ROOT, MNT_ROOT, homeRootOf, mntRootOf, type HomeOwnerRef } from "@commandagi/primitives";
import type { FsEntry, FsMount, FsReadResult, FsStore } from "./kernel";
import { asStoreId, storeCapabilities, type StoreId } from "./stores";

export { HOME_ROOT, MNT_ROOT, homeRootOf, mntRootOf };

/**
 * A reserved, OWNER-LESS top-level segment with exactly one store behind it. Only `/.commandagi` remains: the
 * common listings that used to be reserved here (`/marketplace`, `/explore`, `/markets`, `/integrations`,
 * `/catalogs`, `/apps`) are live state served by API routes, not paths in the file namespace (the new
 * commandagi's "vanilla files" rule; api-worker `routes/common-listings.ts`). Every store id here MUST be
 * declared in `STORE_CAPABILITIES` (`asStoreId` throws otherwise).
 */
export interface ReservedRoot {
  readonly segment: string;
  readonly storeId: StoreId;
}

/**
 * The outer reservations, in the precedence Phase B's `route()` port must preserve at minimum (most
 * specific/contended segments first is NOT encoded here — see the module docstring; this order is
 * merely the order the segments were introduced and carries no dispatch meaning by itself).
 */
export const RESERVED_ROOTS: readonly ReservedRoot[] = [
  { segment: ".commandagi", storeId: asStoreId("cagi") },
];

/**
 * Every reserved segment appears once. Exported so a test can assert the guard actually fires on a
 * deliberately-broken table, not only that the shipped table happens to pass it.
 */
export function assertUniqueSegments(roots: readonly ReservedRoot[]): void {
  const seen = new Set<string>();
  for (const r of roots) {
    if (seen.has(r.segment)) throw new Error(`Duplicate reserved root: ${r.segment}`);
    seen.add(r.segment);
  }
}

/** `HOME_ROOT`/`MNT_ROOT` must never collide with a reserved segment — they are dynamic, not fixed. */
export function assertNoDynamicCollision(
  roots: readonly ReservedRoot[],
  dynamicRoots: readonly string[] = [HOME_ROOT, MNT_ROOT],
): void {
  for (const dynamic of dynamicRoots) {
    if (roots.some((r) => r.segment === dynamic)) {
      throw new Error(`${dynamic} is both a reserved root and a dynamic root`);
    }
  }
}

assertUniqueSegments(RESERVED_ROOTS);
assertNoDynamicCollision(RESERVED_ROOTS);

/**
 * Build the `FsMount` for one owner's `/home/<handle>` tree. `store` is whatever the caller already
 * bound to this owner (a Worker's D1/R2-backed drive store, a browser's localStorage store, …) — this
 * function's only job is attaching the `/home/<handle>` prefix and the owner metadata, so ownership
 * is a fact about the MOUNT rather than a parameter every verb call must carry.
 */
export function homeMount<Node extends FsEntry, Read extends FsReadResult<unknown>>(
  handle: string,
  owner: HomeOwnerRef,
  store: FsStore<Node, Read>,
): FsMount<Node, Read> {
  return { id: `home:${owner.type}:${owner.id}`, prefix: homeRootOf(handle), store, owner };
}

/** Build the `FsMount` for one `/mnt/<mountId>` — the mount's owner, for the same reason as above. */
export function mntMount<Node extends FsEntry, Read extends FsReadResult<unknown>>(
  mountId: string,
  owner: HomeOwnerRef,
  store: FsStore<Node, Read>,
): FsMount<Node, Read> {
  return { id: `mnt:${mountId}`, prefix: mntRootOf(mountId), store, owner };
}

/** Build the `FsMount` for one reserved, owner-less common root. */
export function reservedMount<Node extends FsEntry, Read extends FsReadResult<unknown>>(
  root: ReservedRoot,
  store: FsStore<Node, Read>,
): FsMount<Node, Read> {
  if (store.id !== root.storeId) {
    throw new Error(`Store id mismatch: reserved root ${root.segment} names ${root.storeId}, got ${store.id}`);
  }
  return { id: root.storeId, prefix: root.segment, store };
}

/** Every reserved root's store declares real capabilities — a table entry naming a phantom store throws. */
export function assertReservedRootsDeclared(roots: readonly ReservedRoot[] = RESERVED_ROOTS): void {
  for (const r of roots) storeCapabilities(r.storeId);
}
