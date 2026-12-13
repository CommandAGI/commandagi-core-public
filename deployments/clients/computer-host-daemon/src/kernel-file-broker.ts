/** The desktop's embedded host uses the same filesystem kernel as Worker and browser mounts. */
import {
  Filesystem,
  FsOperationError,
  isDirectory,
  resolveNodeKind,
  type FsEntry,
  type FsStore,
} from "@commandagi/fs-core";
import type { FileBroker } from "@commandagi/host-core";

/** Permission and realpath checks remain with the native broker, including its live allowlist. */
export function kernelFileBroker(
  broker: FileBroker,
  id: string,
): FileBroker & { filesystem: Filesystem } {
  const relative = (p: string) => p.replace(/^\/+/, "");
  const unsupported = async (): Promise<never> => {
    throw new Error("unsupported");
  };
  const node = (p: string, s: { isDir: boolean; size: number; mtime: number }): FsEntry => ({
    id: `${id}:${p}`,
    name: p.split("/").pop() ?? "",
    path: p,
    type: s.isDir ? "folder" : resolveNodeKind({ name: p.split("/").pop() ?? "" }).id,
    size: s.size,
    mtime: s.mtime,
    etag: null,
  });
  const store: FsStore = {
    id,
    capabilities: {
      read: true,
      write: true,
      append: false,
      mkdir: false,
      move: false,
      remove: false,
      share: false,
      offline: true,
      range: true,
    },
    async stat(p) {
      const s = await broker.stat(relative(p));
      return s.exists ? node(p, s) : null;
    },
    async readdir(p) {
      return (await broker.list(relative(p))).map((s) =>
        node(`${p.replace(/\/$/, "")}/${s.name}`, s),
      );
    },
    async read(p, options) {
      const result = await broker.read(relative(p), options);
      const body = new Uint8Array(Buffer.from(result.base64, "base64"));
      return {
        body,
        size: result.size,
        etag: null,
        range: { offset: options?.offset ?? 0, length: body.byteLength },
      };
    },
    async write(p, bytes, options) {
      const nativeType = resolveNodeKind({ name: p.split("/").pop() ?? "" }).id;
      if (options?.type && options.type !== nativeType)
        throw new FsOperationError(
          "unsupported",
          "Native broker cannot persist a type independent of the filename",
        );
      await broker.write(relative(p), Buffer.from(bytes).toString("base64"));
    },
    append: unsupported,
    mkdir: unsupported,
    move: unsupported,
    remove: unsupported,
  };
  const filesystem = new Filesystem([{ id, prefix: "/", store }]);
  return {
    filesystem,
    available: () => broker.available(),
    async stat(p) {
      const s = await filesystem.stat(p);
      // The broker PROTOCOL carries a number and has no way to spell "unknown". A local disk file
      // always has one, so `?? 0` is the wire's answer at its own boundary rather than a filesystem
      // pretending to know — see `FsStat.size` in `@commandagi/fs-core`.
      return s
        ? { exists: true, isDir: isDirectory(s.type), size: s.size ?? 0, mtime: s.mtime }
        : { exists: false, isDir: false, size: 0, mtime: 0 };
    },
    async list(p) {
      return (await filesystem.readdir(p)).map((s) => ({
        name: s.name,
        isDir: isDirectory(s.type),
        size: s.size ?? 0,
        mtime: s.mtime,
      }));
    },
    async read(p, options) {
      const s = await filesystem.read(p, options);
      return {
        base64: Buffer.from(s.body).toString("base64"),
        size: s.size,
        eof: s.range.offset + s.range.length >= s.size,
      };
    },
    async write(p, base64) {
      const bytes = new Uint8Array(Buffer.from(base64, "base64"));
      await filesystem.write(p, bytes);
      return { ok: true, bytes: bytes.byteLength };
    },
    async tail(p, options) {
      const s = await filesystem.stat(p);
      if (!s) throw new Error("not_found");
      const offset = (s.size ?? 0) < (options?.after ?? 0) ? 0 : (options?.after ?? 0);
      const result = await filesystem.read(p, { offset, length: options?.maxBytes });
      return {
        base64: Buffer.from(result.body).toString("base64"),
        next: result.range.offset + result.range.length,
        eof: result.range.offset + result.range.length >= result.size,
      };
    },
  };
}
