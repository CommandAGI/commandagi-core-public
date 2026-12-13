/**
 * THE `/mnt` NAMESPACE — a stable, id-addressed alias into a remote mount's native (owner-relative)
 * path, independent of who's asking (docs/architecture/platform/SERVERLESS_OS.md §2e, scratch/MOUNT_SHARING_REFACTOR.md
 * Phase 2).
 *
 *     /mnt/<mountId>/…     one mount (yours, or one shared with you), by a stable id
 *
 * Unlike `/home/<handle>` — a general address for ANY content, given an owner and a path — `/mnt` names
 * exactly one thing: a mount, by its row id. That's on purpose: before this, the ONLY way to reach a
 * mount at all was a special-cased entry in the `DrivePicker` dropdown. `/mnt` gives it a real address —
 * a URL that survives a refresh, a bookmark, an agent tool call — the same way `/home/<handle>` gave
 * every owner's whole drive one.
 *
 * A pure address-translation layer, same shape as `home-fs.ts`'s `parseHomePath`/`homeRootOf`: resolving
 * `/mnt/<id>/<rest>` hands the kernel exactly the `(owner, path)` pair it already knows how to serve —
 * no new provider, no new storage, no new node-id scheme. (The API-side resolver,
 * `deployments/platform/cloudflare/api-worker/src/data/vfs/mnt.ts`, does the actual mount lookup + access check; this module is pure path
 * grammar, mirroring how `home-fs.ts` only owns the `/home` grammar and `deployments/platform/cloudflare/api-worker/src/data/vfs/home.ts`
 * does the resolving.)
 */

/** The single top-level directory every reachable mount is addressable under. */
export const MNT_ROOT = "mnt";

export interface ParsedMntPath {
  /** The mount's row id (`remote_mounts.id`). */
  mountId: string;
  /** The mount-relative remainder — exactly what the mount's own native path resolution wants. */
  rel: string;
}

/** The absolute `/mnt` path of a mount's own root, with no leading slash (`normPath` convention). */
export function mntRootOf(mountId: string): string {
  return `${MNT_ROOT}/${mountId}`;
}

/**
 * Split an absolute `/mnt/<mountId>/…` path into the mount id and the mount-relative remainder.
 * Returns null for anything not under `/mnt/<mountId>` — including bare `/mnt`, which is a synthetic
 * listing of reachable mounts rather than one mount's root. Callers must treat null as "not my
 * namespace," never as an error — same convention as `parseHomePath`.
 */
export function parseMntPath(path: string): ParsedMntPath | null {
  const segs = path
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  if (segs[0] !== MNT_ROOT) return null;
  const mountId = segs[1];
  if (!mountId || mountId === "." || mountId === "..") return null;
  return { mountId, rel: segs.slice(2).join("/") };
}

/** Is this path inside the `/mnt` namespace at all (including the bare `/mnt` listing)? */
export function isUnderMnt(path: string): boolean {
  const p = path.replace(/^\/+|\/+$/g, "");
  return p === MNT_ROOT || p.startsWith(`${MNT_ROOT}/`);
}
