/**
 * THE STORE TABLE — what each mounted store can DO, declared once and keyed by store id.
 *
 * These are facts about a STORE, so they live in one table and a node names its store by ID. They
 * were carried as a ten-boolean object ON EVERY NODE until 2026-09-08, which put a fact about one
 * thing in a copy on every other thing — the shape this filesystem's redesign exists to delete — and
 * serialized five hundred identical objects in a five-hundred-file listing.
 *
 * It lives in `fs-core` rather than in the api worker because the browser and desktop kernels resolve
 * the same ids: a capability table only the server can read is one the other two hosts must guess at.
 */
import type { StoreCapabilities } from "@commandagi/node-kinds";

export const STORE_CAPABILITIES = {
  "drive": {
    read: true,
    write: true,
    append: true,
    mkdir: true,
    move: true,
    remove: true,
    share: true,
    offline: true,
    range: true,
  },
  "git": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "catalogs": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "integrations": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "remote-host": {
    read: true,
    write: true,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: true,
    offline: true,
    range: true,
  },
  "remote-dav": {
    read: true,
    write: true,
    append: false,
    mkdir: true,
    move: false,
    remove: true,
    share: false,
    offline: false,
    range: true,
  },
  // A write and a removal are commits at the origin (a mount with no credential refuses them in words); a folder is
  // made by the file a commit puts in it.
  "remote-git": {
    read: true,
    write: true,
    append: false,
    mkdir: false,
    move: false,
    remove: true,
    share: false,
    offline: false,
    range: false,
  },
  // A connector mount: a remote API's listing and its files' bytes, by Range; nothing is written (docs/namespace.md § connectors).
  "remote-connector": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "container": {
    read: true,
    write: true,
    append: false,
    mkdir: false,
    move: false,
    remove: true,
    share: false,
    offline: false,
    range: true,
  },
  "cagi": {
    read: true,
    write: true,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "virtual-children": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "publications": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "home": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "marketplace": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "namespace": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  /** Compiled registered app declarations: readable and identity-stable, never editable. */
  "apps": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  /**
   * The `apps/` OVERLAY's lower layers (`providers/apps-dir.ts`): a first-party app dir on the platform
   * drive, or the registry's compiled declaration, seen through your own `apps/`. Readable by every
   * viewer, mutable by none. Your own app dirs there are ordinary `DRIVE_STORE` nodes.
   */
  "apps-dir": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  /**
   * The `apps/` ROOT itself. A reserved directory: creates land in your own drive (a new app dir is
   * yours), but the root cannot be renamed, moved, trashed or shared away — it is where apps live.
   */
  "apps-dir-root": {
    read: true,
    write: true,
    append: true,
    mkdir: true,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  "command": {
    read: true,
    write: true,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  /** Live market tapes: readable at a durable address, never edited in place. */
  "markets": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
  /** Browser storage: mutable, identity-stable, and the one store that works offline. */
  "local": {
    read: true,
    write: true,
    append: true,
    mkdir: true,
    move: true,
    remove: true,
    share: false,
    offline: true,
    range: true,
  },
  /** A browser aggregation: readable entries with no mutable backing storage of its own. */
  "overlay": {
    read: true,
    write: false,
    append: false,
    mkdir: false,
    move: false,
    remove: false,
    share: false,
    offline: false,
    range: true,
  },
} as const satisfies Record<string, StoreCapabilities>;

/** Every store a node may name. A node carries this id; the booleans stay in the table above. */
export type StoreId = keyof typeof STORE_CAPABILITIES;

/**
 * The capabilities of a declared store. Throws on an id no store declares: an unknown store is a
 * routing bug, and answering one with a permissive default is how a refusal silently becomes an allow.
 */
export function storeCapabilities(id: string): StoreCapabilities {
  const declared = (STORE_CAPABILITIES as Record<string, StoreCapabilities>)[id];
  if (!declared) throw new Error(`Unknown store: ${id}`);
  return declared;
}

/**
 * Narrow a store id that arrived as a plain string — off the wire, out of a zod schema in `core`,
 * which sits BELOW this package and so cannot name {@link StoreId} without a cycle. Throws on an id
 * no store declares, at the boundary where the string entered, rather than deep in a capability check.
 */
export function asStoreId(id: string): StoreId {
  if (!(id in STORE_CAPABILITIES)) throw new Error(`Unknown store: ${id}`);
  return id as StoreId;
}
