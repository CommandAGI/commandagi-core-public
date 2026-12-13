import type { NodeType } from "@commandagi/primitives";
import { isDirectory } from "@commandagi/fs-core";
// memfs.ts — an in-memory `ShellFs`. Ships as part of the package (not just the tests) because it is
// genuinely useful: it is the reference implementation of the `ShellFs` contract, the only way to
// exercise the builtins without a backing store, and a ready fixture for anyone binding the shell.
//
// It mirrors the resolve/normalize/glob semantics of the deleted Drive-backed `shell/fs.ts` exactly
// (paths normalized with no leading slash, "" = root, `resolve` can never escape the root, one level of
// path-prefix globbing), but the store is two plain Maps. No platform: strings in, strings out.

import { baseName, joinPath, normPath, parentOf } from "./path";
import { globToRegExp } from "./glob";
import { textBytes, type ShellFs } from "./types";

/**
 * Build an in-memory ShellFs. `seed` maps file paths → contents; every parent directory is created
 * implicitly. `rootPath` pins the workspace root (default ""), and `canEdit` (default true) toggles
 * whether mutating builtins are allowed.
 *
 *   makeMemoryFs({ "src/a.txt": "hello\n", "src/b.txt": "world\n" })
 */
export function makeMemoryFs(
  seed: Record<string, string> = {},
  opts: { rootPath?: string; canEdit?: boolean; types?: Record<string, NodeType> } = {},
): ShellFs {
  const root = normPath(opts.rootPath ?? "");
  const canEdit = opts.canEdit ?? true;
  const files = new Map<string, Uint8Array>(); // abs path → text
  const nodeTypes = new Map<string, NodeType>(
    Object.entries(opts.types ?? {}).map(([path, type]) => [normPath(joinPath(root, path)), type]),
  );
  const mtimes = new Map<string, number>();
  const dirs = new Set<string>([root]);

  const ensureDirChain = (abs: string) => {
    let p = abs;
    while (p && p !== root && !dirs.has(p)) {
      dirs.add(p);
      p = parentOf(p);
    }
  };

  for (const [path, text] of Object.entries(seed)) {
    const abs = normPath(joinPath(root, path));
    files.set(abs, textBytes(text));
    ensureDirChain(parentOf(abs));
  }

  const fs: ShellFs = {
    canEdit,
    dirty: false,

    resolve(cwd: string, path: string): string {
      let p = path;
      if (p === "~" || p === "~/") return root;
      if (p.startsWith("~/")) ((p = p.slice(2)), (p = joinPath(root, p)));
      else if (p.startsWith("/")) p = joinPath(root, p.replace(/^\/+/, ""));
      else if (p === "" || p === ".") return normPath(cwd);
      else p = joinPath(normPath(cwd), p);
      // Reduce . and .. segments, staying within root.
      const segs = normPath(p).split("/").filter(Boolean);
      const rootSegs = root.split("/").filter(Boolean);
      const out: string[] = [];
      for (const s of segs) {
        if (s === ".") continue;
        if (s === "..") {
          if (out.length > rootSegs.length) out.pop();
          continue;
        }
        out.push(s);
      }
      const joined = out.join("/");
      return joined.startsWith(root) || root === "" ? joined : root;
    },

    isFile(abs) {
      const a = normPath(abs);
      return files.has(a) && !dirs.has(a);
    },
    isDir(abs) {
      const a = normPath(abs);
      return a === root || dirs.has(a);
    },
    exists(abs) {
      const a = normPath(abs);
      return files.has(a) || dirs.has(a) || a === root;
    },

    async stat(abs) {
      if (!this.exists(abs)) throw new Error(`no such file: ${abs}`);
      return {
        type: nodeTypes.get(normPath(abs)) ?? (this.isDir(abs) ? "folder" : "other"),
        size: files.get(normPath(abs))?.byteLength ?? 0,
        mtime: mtimes.get(normPath(abs)) ?? 0,
        etag: String(mtimes.get(normPath(abs)) ?? 0),
      };
    },
    async read(abs, options = {}) {
      const a = normPath(abs);
      if (dirs.has(a)) throw new Error(`is a directory: ${a || "/"}`);
      const t = files.get(a);
      if (t === undefined) throw new Error(`no such file: ${a || "/"}`);
      const offset = options.offset ?? 0;
      const length = options.length ?? Math.max(0, t.byteLength - offset);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0
      )
        throw new Error("invalid byte range");
      return t.slice(offset, offset + length);
    },

    async write(abs, text, options) {
      const a = normPath(abs);
      if (!canEdit) throw new Error("read-only workspace");
      if (dirs.has(a)) throw new Error(`is a directory: ${a}`);
      ensureDirChain(parentOf(a));
      files.set(a, text.slice());
      if (options?.type) nodeTypes.set(a, options.type);
      mtimes.set(a, Date.now());
      this.dirty = true;
    },

    async append(abs, bytes) {
      const previous = files.get(normPath(abs)) ?? new Uint8Array();
      const next = new Uint8Array(previous.length + bytes.length);
      next.set(previous);
      next.set(bytes, previous.length);
      await this.write(abs, next);
    },

    async remove(abs, recursive = false) {
      const a = normPath(abs);
      if (!canEdit) throw new Error("read-only workspace");
      if (this.isDir(a)) {
        if (!recursive) throw new Error(`is a directory: ${a}`);
        for (const p of [...files.keys()]) if (p === a || p.startsWith(a + "/")) files.delete(p);
        for (const d of [...dirs])
          if (d !== root && (d === a || d.startsWith(a + "/"))) dirs.delete(d);
        this.dirty = true;
        return;
      }
      if (!files.has(a)) throw new Error(`no such file: ${a}`);
      files.delete(a);
      nodeTypes.delete(a);
      this.dirty = true;
    },

    async mkdir(abs, options) {
      if (options?.type && !isDirectory(options.type)) throw new Error("not_directory");
      const a = normPath(abs);
      if (!canEdit) throw new Error("read-only workspace");
      if (this.exists(a) && !this.isDir(a)) throw new Error(`file exists: ${a}`);
      ensureDirChain(a);
      if (options?.type) nodeTypes.set(a, options.type);
      this.dirty = true;
    },

    async readdir(abs) {
      return this.list(abs);
    },

    list(abs) {
      const a = normPath(abs);
      const seen = new Map<string, boolean>(); // name → isDir
      for (const p of files.keys()) if (parentOf(p) === a) seen.set(baseName(p), false);
      for (const d of dirs) if (d !== a && parentOf(d) === a) seen.set(baseName(d), true);
      return [...seen.entries()]
        .map(([name, dir]) => ({ name, dir }))
        .sort((x, y) => (x.dir === y.dir ? x.name.localeCompare(y.name) : x.dir ? -1 : 1));
    },

    // The memory fs has no external ids; paths are the only handle. `open` therefore just echoes the
    // path back through the id channel when the file exists.
    fileId(abs) {
      const a = normPath(abs);
      return files.has(a) ? a : null;
    },

    glob(cwd, pattern) {
      if (!/[*?[]/.test(pattern)) return [pattern];
      const slash = pattern.lastIndexOf("/");
      const dirPart = slash === -1 ? "" : pattern.slice(0, slash);
      const base = slash === -1 ? pattern : pattern.slice(slash + 1);
      const dirAbs = this.resolve(cwd, dirPart || ".");
      if (!this.isDir(dirAbs)) return [pattern];
      const re = globToRegExp(base);
      const matches = this.list(dirAbs)
        .filter((c) => re.test(c.name) && !(c.name.startsWith(".") && !base.startsWith(".")))
        .map((c) => (dirPart ? `${dirPart}/${c.name}` : c.name))
        .sort((x, y) => x.localeCompare(y));
      return matches.length ? matches : [pattern];
    },
  };

  return fs;
}
