/**
 * **Mounts** — shared domain types for a Drive path whose storage is a provider, not the managed R2+D1
 * store (`docs/addresses.md` § mounts and clones). A mount is listed and read through its provider,
 * never copied in bulk. Three backends sit behind one mount table, discriminated by `backend`:
 *
 *  - `remote-host` (layer A) — an edge embodiment (a host) that keeps its own authoritative state and does
 *    high-frequency local writes; the cloud reaches in and reads/writes ONE file on demand, DO→host,
 *    without eagerly syncing the tree. The servo-motor log case.
 *  - `remote-dav`  (layer B) — a foreign file server (WebDAV first; S3/SFTP as siblings), proxied
 *    Worker-direct. A host folder as a `local://` drive is the same idea.
 *  - `remote-git`  (layer C) — a git host's file API (GitHub, GitLab, Hugging Face): a paged listing and a file
 *    fetched when it is opened. Read-only until a write is a commit to the provider.
 *  - `remote-connector` (layer D) — any remote API that a connector document (`<name>.connector.tsx`) declares as a
 *    folder tree: its listing is the API's answer, a file's bytes are read where the API says they are, by Range
 *    (docs/namespace.md § connectors). Read-only.
 *
 * Interface-only (no D1, no I/O): the API data layer (`deployments/platform/cloudflare/api-worker/src/data/remote-mounts.ts`) and the VFS
 * kernel share these shapes. A folder with a `.git` inside a regular drive is a **clone**, not a mount
 * (`docs/addresses.md` § mounts and clones).
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

/** Which backend serves a mount's subtree — the discriminator on a `remote_mounts` row. */
export type RemoteBackend = "remote-host" | "remote-dav" | "remote-git" | "remote-connector";

/** How the kernel resolves `stat`/`readdir` for a mount. `live` proxies every op (fresh, latency per op —
 *  right for a small, high-churn servo log); `index` reads a D1 cache of `{name,size,mtime}` refreshed on
 *  a TTL / embodiment push (bytes still proxy). Start `live`; add `index` when readdir latency bites. */
export type MountCacheMode = "live" | "index";

/** Which on-embodiment broker answers a `remote-host` mount's stat/list/read/write (docs/architecture/platform/SERVERLESS_OS.md
 *  §2j — the multi-drive model): `exports` is the original named-root allowlist (the servo-log case,
 *  `HostConfig.exports`); `home` is a NAMED-MOUNT broker — one of a embodiment's `HostConfig.namedMounts`
 *  entries, each independently rooted (the OS home directory, or any other folder the owner picked) and
 *  gated by its own live, default-deny, per-folder visibility list. Two broker FAMILIES, two consent
 *  boundaries, one mount shape; `mountId` below picks which named mount within the `home` family. */
export const remoteHostBrokerSchema = lazySchema(() => z.enum(["exports", "home"]).default("exports"));
export type RemoteHostBroker = z.infer<typeof remoteHostBrokerSchema>;

/** The `namedMounts` entry id every pre-2026-08-13 `broker:"home"` mount implicitly means: the single
 *  whole-home-directory mount that predates per-folder named mounts. A embodiment's config always pre-seeds
 *  exactly one `namedMounts` entry with this id (migrated from the old singular `HostConfig.homeDrive`
 *  field, or created empty on a fresh install) — so an existing mount row with no `target.mountId` at all
 *  (every row created before this constant existed) keeps routing to the same broker it always did. */
export const DEFAULT_HOME_MOUNT_ID = "default";

/** Layer A — a subtree served on demand by an edge embodiment (reached DO→host via `requestControl`). */
export const remoteHostTargetSchema = lazySchema(() => z.object({
  kind: z.literal("remote-host"),
  /** The embodiment whose host-declared export backs this mount (the `requestControl` target). */
  embodimentId: z.string().min(1),
  /** Host-relative root within the broker's namespace ("" = the broker root itself: the export root for
   *  `broker:"exports"`; for `broker:"home"`, "" almost always too — the specific directory is already
   *  selected by which NAMED MOUNT `mountId` below addresses, so `root` only matters if that mount's own
   *  root needs a further sub-path offset). */
  root: z.string().default(""),
  /** Which on-embodiment broker resolves this mount — see {@link remoteHostBrokerSchema}. */
  broker: remoteHostBrokerSchema,
  /** For `broker:"home"` only: which of the embodiment's `HostConfig.namedMounts` entries answers this mount
   *  (a embodiment may have several — one per picked folder, plus the pre-seeded default whole-home one).
   *  Absent ⇒ {@link DEFAULT_HOME_MOUNT_ID}, so every mount row created before this field existed keeps
   *  resolving exactly as it always did. */
  mountId: z.string().min(1).optional(),
}));
export type RemoteHostTarget = z.infer<typeof remoteHostTargetSchema>;

/** Layer B — a foreign file server. WebDAV is the first protocol (we already serve the dialect). */
export const remoteDavTargetSchema = lazySchema(() => z.object({
  kind: z.literal("remote-dav"),
  protocol: z.enum(["webdav", "s3", "sftp"]).default("webdav"),
  /** Base URL / endpoint of the foreign server. */
  url: z.string().url(),
}));
export type RemoteDavTarget = z.infer<typeof remoteDavTargetSchema>;

/** Which git host's file API a `remote-git` mount lists and reads through. A host with no such API
 *  (a bare smart-HTTP server) cannot back a mount: its files exist only in a clone. */
export const gitHostSchema = lazySchema(() => z.enum(["github", "gitlab", "huggingface"]));
export type GitHost = z.infer<typeof gitHostSchema>;

/** Which repository kind a Hugging Face id names (`org/name` is a model unless `kind` says otherwise). */
export const gitRepoKindSchema = lazySchema(() => z.enum(["repository", "model", "dataset", "space"]));
export type GitRepoKind = z.infer<typeof gitRepoKindSchema>;

/** Layer C — a **mount**: a drive whose storage is a git provider, read through the provider's file API.
 *  Nothing is copied into the Drive: a listing is one paged API call and a file is fetched when it is
 *  opened (`docs/addresses.md` § mounts and clones). Read-only: a write is a commit to the provider,
 *  which this mount does not do yet. */
export const remoteGitTargetSchema = lazySchema(() => z.object({
  kind: z.literal("remote-git"),
  host: gitHostSchema,
  /** The repository's https page (`https://github.com/owner/repo`, `https://gitlab.com/group/sub/repo`,
   *  `https://huggingface.co/org/name`). */
  url: z.string().url(),
  /** The provider's repository kind; a GitHub or GitLab mount is always a `repository`. */
  repo: gitRepoKindSchema.default("repository"),
  /** The branch, tag or commit the mount reads. Absent = the provider's default branch, resolved on
   *  each listing, so the mount follows the provider until a revision is pinned. */
  revision: z.string().min(1).max(255).optional(),
  /** A folder inside the repository the mount is rooted at ("" = the repository root). A dataset
   *  published in `data/` is mounted from `data/` without listing the repository's other folders. */
  root: z.string().max(1024).default(""),
}));
export type RemoteGitTarget = z.infer<typeof remoteGitTargetSchema>;

/** Layer D — a **connector mount**: a drive whose storage is a remote API that a connector document declares as a
 *  folder tree (`packages/domain/world/connectors.js`). The mount names the connector by its address; the connector
 *  names the API, its rate, its cache and the licence of each entry. Nothing is copied (docs/namespace.md §
 *  connectors). Read-only. A connector's credential is a service account's field it names (docs/services.md), never
 *  the mount's own. */
export const remoteConnectorTargetSchema = lazySchema(() => z.object({
  kind: z.literal("remote-connector"),
  /** The connector document's address (`cloud://home/user-commandagi/global/connectors/polyhaven.connector.tsx`, or one in a Drive). */
  connector: z.string().min(1).max(2048).regex(/^(?:cloud|local):\/\/.+\.connector\.(?:[jt]sx|py|rs)$/i, "a connector is the address of a <name>.connector.tsx"),
  /** A folder of the connector's tree the mount is rooted at ("" = its root). */
  root: z.string().max(1024).default(""),
}));
export type RemoteConnectorTarget = z.infer<typeof remoteConnectorTargetSchema>;

/** The web origin of each git host: the host a credential of a `remote-git` mount must name. Its API calls go to this
 *  provider's own API origin (`api.github.com`), and `url` is not where the token goes. */
const GIT_HOST_ORIGINS: Record<GitHost, string> = {
  github: "https://github.com",
  gitlab: "https://gitlab.com",
  huggingface: "https://huggingface.co",
};

/** The URL a mount's credential goes to, compared with the credential's host (`credentialCoversUrl`). A `remote-host`
 *  mount reaches an embodiment through its host link and sends no credential: null, which nothing covers. */
export function mountCredentialUrl(target: RemoteMountTarget): string | null {
  if (target.kind === "remote-dav") return target.url;
  if (target.kind === "remote-git") return GIT_HOST_ORIGINS[target.host];
  return null;
}

/** Why a link cannot back a mount. `no_file_api` is the one that is not an error about the LINK: the
 *  host is real, but it publishes no way to list one repository folder, so its files exist only in a
 *  clone (`docs/addresses.md` § mounts and clones). */
export type MountTargetRefusal =
  | "not_a_url"
  | "not_https"
  | "no_file_api"
  | "not_a_repository";

/** GitLab project paths reserve these segments for the pages inside a project, so a link holding one
 *  (`/-/tree/main`, or the older `/tree/main`) names a view, not a project in nested groups. */
const GITLAB_PAGE_SEGMENTS = new Set(["-", "blob", "commits", "issues", "merge_requests", "raw", "tree", "wikis"]);

/** The repository a web link addresses, as a mount's target sees it — or why it addresses none.
 *  A page INSIDE a repository (`/blob/`, `/tree/`, `/issues`) names a file or a view, not a
 *  repository; mounting it would silently mount the repository root instead. */
export function gitHostRepository(
  link: string,
): { host: GitHost; url: string; repo: GitRepoKind } | MountTargetRefusal {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return "not_a_url";
  }
  if (url.protocol !== "https:") return "not_https";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const segments = url.pathname
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (host === "github.com") {
    if (segments.length !== 2) return "not_a_repository";
    return { host: "github", url: `https://github.com/${segments.join("/")}`, repo: "repository" };
  }
  if (host === "gitlab.com") {
    if (segments.length < 2 || segments.some((s) => GITLAB_PAGE_SEGMENTS.has(s))) return "not_a_repository";
    return { host: "gitlab", url: `https://gitlab.com/${segments.join("/")}`, repo: "repository" };
  }
  if (host === "huggingface.co") {
    const prefix = ["datasets", "spaces"].includes(segments[0] ?? "") ? segments.shift() : null;
    if (segments.length !== 2) return "not_a_repository";
    const repo = prefix === "datasets" ? "dataset" : prefix === "spaces" ? "space" : "model";
    return {
      host: "huggingface",
      url: `https://huggingface.co/${prefix ? `${prefix}/` : ""}${segments.join("/")}`,
      repo,
    };
  }
  return "no_file_api";
}

/** The target a repository link mounts, or the reason it mounts none. */
export function gitHostMountTarget(
  link: string,
  opts: { revision?: string; root?: string } = {},
): { ok: true; target: RemoteGitTarget } | { ok: false; reason: MountTargetRefusal } {
  const repo = gitHostRepository(link);
  if (typeof repo === "string") return { ok: false, reason: repo };
  return {
    ok: true,
    target: {
      kind: "remote-git",
      host: repo.host,
      url: repo.url,
      repo: repo.repo,
      ...(opts.revision ? { revision: opts.revision } : {}),
      root: (opts.root ?? "").replace(/^\/+|\/+$/g, ""),
    },
  };
}

/** The backend-specific target JSON stored on a mount row (discriminated by `kind`). */
export const remoteMountTargetSchema = lazySchema(() => z.discriminatedUnion("kind", [
  remoteHostTargetSchema,
  remoteDavTargetSchema,
  remoteGitTargetSchema,
  remoteConnectorTargetSchema,
]));
export type RemoteMountTarget = z.infer<typeof remoteMountTargetSchema>;

/** The `backend` a target implies — the one source of truth so a row's discriminator can't drift. */
export function backendForTarget(t: RemoteMountTarget): RemoteBackend {
  return t.kind;
}

/** A remote-mount row as the API/kernel see it (no secrets — `credentialId` points at the encrypted vault). */
export interface RemoteMountView {
  id: string;
  ownerType: "user" | "org";
  ownerId: string;
  createdByUserId: string | null;
  /** Parent folder path within the drive ("" = root). */
  path: string;
  /** Mount folder name; the mounted subtree is rooted at `${path}/${name}`. */
  name: string;
  backend: RemoteBackend;
  target: RemoteMountTarget;
  /** Encrypted foreign-server credential (→ the credential vault; null = none / embodiment-consent boundary). */
  credentialId: string | null;
  cacheMode: MountCacheMode;
  /** When true, a Drive UI presents this mount as a top-level DRIVE (docs/architecture/platform/SERVERLESS_OS.md §2j)
   *  instead of a nested folder: hidden from its parent directory's ordinary listing (`readdir`), still
   *  directly resolvable at `${path}/${name}` by anything that navigates straight to it (the picker,
   *  `/dav`, an id lookup). Presentation only — the routing/ACL model underneath is unchanged. */
  presentAsDrive: boolean;
  /** Display label for a `presentAsDrive` mount (e.g. "Alice's MacBook") — distinct from `name`, which is
   *  the path segment. Null for an ordinary nested mount, which is labeled by `name` alone. */
  label: string | null;
  /** `public`: anyone may list and read it with no credential (only a `remote-git` or connector mount with none). */
  visibility: "private" | "public";
  /** The clone a pull of this mount is making (`POST /drive/remote-mounts/:id/pull`), or null. The mount keeps its
   *  folder until that clone's first sync completes. */
  pullCloneId?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** The full prefix a mount owns within its space (`${path}/${name}`, normalized, no leading/trailing "/"). */
export function remoteMountPrefix(m: { path: string; name: string }): string {
  return [m.path, m.name]
    .filter(Boolean)
    .join("/")
    .replace(/^\/+|\/+$/g, "");
}
