import { isDirectory, type NodeType, type StoreCapabilities } from "@commandagi/node-kinds";
import { normalizePath, pathWithin } from "./path";

export interface FsStat {
  id: string;
  type: NodeType;
  /**
   * Byte length, or ABSENT when the store reports none.
   *
   * Optional because a live channel file (`.commandagi/<kind>/<id>/screen.latest.jpg`) genuinely has
   * no byte length, and `0` is a value a real file can hold — so a store with nothing to say could
   * not be told apart from an empty file by anything downstream. A byte PROTOCOL that has no way to
   * spell "unknown" (`Content-Length`, WebDAV `getcontentlength`) fills it at its own boundary, where
   * the choice is visible; that is not the same as a filesystem pretending to know.
   */
  size?: number;
  /** Lowest available byte address; omitted means the whole file is retained. */
  firstOffset?: number;
  mtime: number;
  etag: string | null;
}
export interface FsEntry extends FsStat {
  name: string;
  path: string;
}
export interface ReadOptions {
  offset?: number;
  length?: number;
}
/** Body may be inline bytes or an opaque transport handle; positions always describe bytes. */
export interface FsReadResult<Body = Uint8Array> {
  body: Body;
  contentType?: string;
  size: number;
  firstOffset?: number;
  etag: string | null;
  range: { offset: number; length: number };
}
export interface WriteOptions {
  ifMatch?: string;
  /** Write only if nothing is at the path (`If-None-Match: *`). */
  mustBeNew?: boolean;
  contentType?: string;
  type?: NodeType;
}
/** All mounted stores expose every verb. An unavailable operation is an explicit refusal. */
export interface FsStore<
  Node extends FsEntry = FsEntry,
  Read extends FsReadResult<unknown> = FsReadResult,
> {
  readonly id: string;
  readonly capabilities: StoreCapabilities;
  stat(path: string): Promise<Node | null>;
  readdir(path: string): Promise<Node[]>;
  read(path: string, options?: ReadOptions): Promise<Read>;
  write(path: string, bytes: Uint8Array, options?: WriteOptions): Promise<void>;
  append(path: string, bytes: Uint8Array, options?: WriteOptions): Promise<void>;
  mkdir(path: string, options?: Pick<WriteOptions, "type" | "mustBeNew">): Promise<void>;
  move(from: string, to: string): Promise<void>;
  remove(path: string, options?: WriteOptions): Promise<void>;
}
export interface FsMount<
  Node extends FsEntry = FsEntry,
  Read extends FsReadResult<unknown> = FsReadResult,
> {
  id: string;
  prefix: string;
  store: FsStore<Node, Read>;
  /**
   * The owner this mount is already scoped to, when it is one owner's tree (a `/home/<handle>`
   * instance, a `/mnt/<mountId>` instance) rather than a shared/common root (`/marketplace`, …).
   *
   * This is how ownership stops being a second coordinate beside the path
   * (docs/records/decisions/2026-08-31-one-path-namespace-with-mounted-stores-not-an-owner-scoped-vfs.md):
   * a caller reads it off the RESOLVED MOUNT (`Filesystem.resolve(path).mount.owner`), never passes
   * it into `stat`/`readdir`/`read`/`write`. The `store` bound into this mount already answers only
   * for this owner — `owner` here is metadata for the caller (access checks, display, billing
   * attribution), not a value the store needs back.
   */
  owner?: { type: string; id: string };
}
export type MountSource<Node extends FsEntry, Read extends FsReadResult<unknown>> =
  | readonly FsMount<Node, Read>[]
  | {
      mountsForPath(path: string): Promise<readonly FsMount<Node, Read>[]>;
    };
export class FsOperationError extends Error {
  constructor(
    readonly code: "unmounted" | "unsupported" | "invalid_range",
    message: string,
  ) {
    super(message);
    this.name = "FsOperationError";
  }
}
/** Shared mount lookup. Discovery may use a database, but precedence and path arithmetic are portable. */
export function mountForPath<M extends { id: string; prefix: string }>(
  mounts: readonly M[],
  path: string,
): { mount: M; path: string } {
  const absolute = normalizePath(path);
  let found: M | undefined;
  let prefix = "";
  const prefixes = new Set<string>(),
    ids = new Set<string>();
  for (const m of mounts) {
    const p = normalizePath(m.prefix);
    if (prefixes.has(p) || ids.has(m.id)) throw new Error(`Duplicate mount: ${m.id} ${p}`);
    prefixes.add(p);
    ids.add(m.id);
    if (pathWithin(absolute, p) && (!found || p.length > prefix.length)) {
      found = m;
      prefix = p;
    }
  }
  if (!found) throw new FsOperationError("unmounted", `No mounted store serves ${absolute}`);
  return { mount: found, path: prefix === "/" ? absolute : absolute.slice(prefix.length) || "/" };
}
export class Filesystem<
  Node extends FsEntry = FsEntry,
  Read extends FsReadResult<unknown> = FsReadResult,
> {
  constructor(readonly mounts: MountSource<Node, Read>) {}
  async resolve(path: string) {
    const absolute = normalizePath(path);
    return mountForPath(
      "mountsForPath" in this.mounts ? await this.mounts.mountsForPath(absolute) : this.mounts,
      absolute,
    );
  }
  async stat(path: string) {
    const r = await this.resolve(path);
    return r.mount.store.stat(r.path);
  }
  async readdir(path: string) {
    const r = await this.resolve(path);
    return r.mount.store.readdir(r.path);
  }
  async read(path: string, options?: ReadOptions) {
    for (const n of [options?.offset, options?.length])
      if (n !== undefined && (!Number.isSafeInteger(n) || n < 0))
        throw new FsOperationError(
          "invalid_range",
          "Byte offsets and lengths must be nonnegative safe integers",
        );
    const r = await this.resolve(path);
    this.require(r.mount.store, "read");
    return r.mount.store.read(r.path, options);
  }
  async write(path: string, bytes: Uint8Array, options?: WriteOptions) {
    const r = await this.resolve(path);
    this.require(r.mount.store, "write");
    return r.mount.store.write(r.path, bytes, options);
  }
  async append(path: string, bytes: Uint8Array, options?: WriteOptions) {
    const r = await this.resolve(path);
    this.require(r.mount.store, "append");
    return r.mount.store.append(r.path, bytes, options);
  }
  async mkdir(path: string, options?: Pick<WriteOptions, "type" | "mustBeNew">) {
    if (options?.type && !isDirectory(options.type)) throw new Error("not_directory");
    const r = await this.resolve(path);
    this.require(r.mount.store, "mkdir");
    return r.mount.store.mkdir(r.path, options);
  }
  async remove(path: string, options?: WriteOptions) {
    const r = await this.resolve(path);
    this.require(r.mount.store, "remove");
    return r.mount.store.remove(r.path, options);
  }
  async move(from: string, to: string) {
    const a = await this.resolve(from),
      b = await this.resolve(to);
    if (a.mount.store.id !== b.mount.store.id)
      throw new FsOperationError(
        "unsupported",
        "Cross-store move requires an explicit copy and removal",
      );
    this.require(a.mount.store, "move");
    return a.mount.store.move(a.path, b.path);
  }
  /** Copy uses the same byte read/write contract even when the stores differ. */
  async copy(from: string, to: string, bytes: (read: Read) => Promise<Uint8Array>): Promise<Node> {
    const source = await this.stat(from);
    if (!source) throw new Error(`not_found: ${from}`);
    const origin = normalizePath(from),
      target = normalizePath(to);
    if (target === origin || pathWithin(target, origin)) throw new Error("invalid_move");
    if (isDirectory(source.type)) {
      await this.mkdir(target, { type: source.type });
      for (const child of await this.readdir(origin))
        await this.copy(`${origin}/${child.name}`, `${target}/${child.name}`, bytes);
    } else {
      const content = await this.read(origin);
      await this.write(target, await bytes(content), {
        type: source.type,
        contentType: content.contentType,
      });
    }
    const result = await this.stat(target);
    if (!result) throw new Error(`not_found: ${target}`);
    return result;
  }

  private require(store: FsStore<Node, Read>, operation: keyof StoreCapabilities) {
    if (!store.capabilities[operation])
      throw new FsOperationError("unsupported", `${store.id} cannot ${operation}`);
  }
}
