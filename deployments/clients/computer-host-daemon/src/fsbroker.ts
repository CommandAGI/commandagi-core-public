/**
 * The reference local FILE BROKER (docs/architecture/platform/NETWORK_FS.md §4b, layer A) — the background-service
 * implementation of host-core's {@link FileBroker}, the transport behind a `remote-host` Drive mount.
 * Sibling of {@link module:./ports} ({@link LocalPortBroker}): where that brokers a embodiment's `dev/`
 * ports on demand, this brokers its FILES on demand — stat/list/ranged-read/tail ONE file (or a log
 * slice) reached DO→host, so the cloud never syncs the tree.
 *
 * The consent boundary is an EXPLICIT host-declared allowlist of exported roots
 * ({@link HostExportDecl}) — a path outside every export is unreachable (`not_exported`), exactly like a
 * port the host didn't declare. Each export maps a stable `name` to an absolute host dir; the mount's
 * `target.root` addresses one by `${name}` (optionally `${name}/sub/dir`). Writes are refused unless the
 * matched export is `writable`. Bounded: a per-op byte cap on read/tail (base64), request/response — NOT
 * the streaming spine.
 *
 * {@link LocalHomeDriveBroker} below is the sibling behind a "<user>'s <computer>" DRIVE
 * (docs/architecture/platform/SERVERLESS_OS.md §2j) — same shape, rooted at the whole home directory instead of named
 * exports, gated by a live per-folder allow-list instead of a flat list.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { FileBroker, FileBrokerEntry, FileBrokerStat } from "@commandagi/host-core";
import type { HostExportDecl } from "./config.js";

const MAX_READ = 1 << 20; // 1 MiB per read/tail op (base64-expanded on the wire)

/**
 * Re-verify containment against REAL (symlink-resolved) paths, not just the syntactic `path.resolve`
 * check every broker does first. `path.resolve` only normalizes `..`/`.` — it never dereferences a
 * symlink, so a symlink placed *inside* an exported/visible directory and pointing outside `rootAbs`
 * would otherwise be followed by `fs.stat`/`fs.readFile`/`fs.writeFile` right past the syntactic guard.
 * `abs` may not exist yet (e.g. a `write()` target) — walk up to the nearest existing ancestor, realpath
 * that, and rejoin the remaining suffix. Throws `not_exported` on escape.
 */
async function assertRealContainment(rootAbs: string, abs: string): Promise<void> {
  let dir = abs;
  let suffix = "";
  for (;;) {
    try {
      const realDir = await fs.realpath(dir);
      const real = suffix ? path.join(realDir, suffix) : realDir;
      const rootReal = await fs.realpath(rootAbs).catch(() => rootAbs);
      if (real !== rootReal && !real.startsWith(rootReal + path.sep))
        throw new Error("not_exported");
      return;
    } catch (e) {
      if (e instanceof Error && e.message === "not_exported") throw e;
      const code = (e as NodeJS.ErrnoException).code;
      const parent = path.dirname(dir);
      if (code !== "ENOENT" || parent === dir) throw new Error("not_exported");
      suffix = suffix ? path.join(path.basename(dir), suffix) : path.basename(dir);
      dir = parent;
    }
  }
}

export class LocalFileBroker implements FileBroker {
  private readonly exports = new Map<string, { path: string; writable: boolean }>();

  constructor(decls: HostExportDecl[]) {
    for (const d of decls)
      if (d?.name && d?.path)
        this.exports.set(d.name, { path: path.resolve(d.path), writable: !!d.writable });
  }

  available(): boolean {
    return this.exports.size > 0;
  }

  /** Resolve a broker path (`<export>` or `<export>/rel/sub`) to a REAL absolute path, or throw. Guards
   *  traversal: the resolved path must stay within the matched export's root (no `..` escape, no symlink
   *  jailbreak beyond the root prefix). Returns the export's writability too. */
  private async resolve(p: string): Promise<{ abs: string; writable: boolean }> {
    const norm = p.replace(/^\/+|\/+$/g, "");
    const [name, ...rest] = norm.split("/");
    const exp = name ? this.exports.get(name) : undefined;
    if (!exp) throw new Error("not_exported");
    const abs = path.resolve(exp.path, ...rest);
    // Containment: `abs` must equal the root or sit under `root + sep` (blocks `..` traversal).
    if (abs !== exp.path && !abs.startsWith(exp.path + path.sep)) throw new Error("not_exported");
    await assertRealContainment(exp.path, abs); // and blocks a symlink escape inside the export
    return { abs, writable: exp.writable };
  }

  async stat(p: string): Promise<FileBrokerStat> {
    // A bare "" / "/" lists the set of exports as a synthetic root dir.
    if (!p.replace(/^\/+|\/+$/g, "")) return { exists: true, isDir: true, size: 0, mtime: 0 };
    const { abs } = await this.resolve(p);
    try {
      const s = await fs.stat(abs);
      return { exists: true, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) };
    } catch {
      return { exists: false, isDir: false, size: 0, mtime: 0 };
    }
  }

  async list(p: string): Promise<FileBrokerEntry[]> {
    // The broker root ("") enumerates the exported roots themselves as top-level folders.
    if (!p.replace(/^\/+|\/+$/g, "")) {
      return [...this.exports.keys()].map((name) => ({ name, isDir: true, size: 0, mtime: 0 }));
    }
    const { abs } = await this.resolve(p);
    const names = await fs.readdir(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    const out: FileBrokerEntry[] = [];
    for (const name of names) {
      try {
        const s = await fs.stat(path.join(abs, name));
        out.push({ name, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) });
      } catch {
        /* skip an entry we can't stat (perms/races) */
      }
    }
    return out;
  }

  async read(
    p: string,
    opts?: { offset?: number; length?: number },
  ): Promise<{ base64: string; size: number; eof: boolean }> {
    const { abs } = await this.resolve(p);
    const s = await fs.stat(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    if (s.isDirectory()) throw new Error("is_a_directory");
    const offset = Math.max(0, opts?.offset ?? 0);
    const want = Math.max(0, Math.min(opts?.length ?? MAX_READ, MAX_READ));
    const fh = await fs.open(abs, "r");
    try {
      const end = Math.min(s.size, offset + want);
      const len = Math.max(0, end - offset);
      const buf = Buffer.alloc(len);
      if (len > 0) await fh.read(buf, 0, len, offset);
      return { base64: buf.toString("base64"), size: s.size, eof: end >= s.size };
    } finally {
      await fh.close();
    }
  }

  async write(p: string, base64: string): Promise<{ ok: boolean; bytes: number }> {
    const { abs, writable } = await this.resolve(p);
    if (!writable) throw new Error("not_writable");
    const buf = Buffer.from(base64, "base64");
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, buf);
    return { ok: true, bytes: buf.length };
  }

  async tail(
    p: string,
    opts?: { after?: number; maxBytes?: number },
  ): Promise<{ base64: string; next: number; eof: boolean }> {
    const { abs } = await this.resolve(p);
    const s = await fs.stat(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    if (s.isDirectory()) throw new Error("is_a_directory");
    // Resume from `after` (0 = start). A rotated/truncated file (size < after) restarts from 0.
    const after = s.size < (opts?.after ?? 0) ? 0 : Math.max(0, opts?.after ?? 0);
    const cap = Math.max(0, Math.min(opts?.maxBytes ?? MAX_READ, MAX_READ));
    const end = Math.min(s.size, after + cap);
    const len = Math.max(0, end - after);
    const fh = await fs.open(abs, "r");
    try {
      const buf = Buffer.alloc(len);
      if (len > 0) await fh.read(buf, 0, len, after);
      return { base64: buf.toString("base64"), next: end, eof: end >= s.size };
    } finally {
      await fh.close();
    }
  }
}

/**
 * The NAMED-MOUNT broker (docs/architecture/platform/SERVERLESS_OS.md §2j, the multi-drive model) — the sibling of
 * {@link LocalFileBroker} behind a "<user>'s <computer>" Drive mount instead of a named `exports` list.
 * One instance per {@link module:./config.HostConfig.namedMounts} entry, rooted at that entry's own
 * directory (the default entry's is the whole OS home directory; additional entries are any folder the
 * owner picked); the consent boundary is a LIVE, default-deny, per-folder allow-list — that entry's own
 * `visiblePaths`/`writablePaths` — set only from the desktop app's Drives settings tab. `host.ts` keys one
 * broker instance per mount id in a `Map`, so multiple named mounts on the same embodiment never share state.
 *
 * A path is one of three things, and the distinction is what makes the tree NAVIGABLE without being
 * fully exposed:
 *   - **visible** — itself or an ancestor is in `visiblePaths`: full stat/list/read (and, if also under
 *     `writablePaths`, write).
 *   - **a stub** — not visible, but some `visiblePaths` entry sits BELOW it: listable (so you can descend
 *     toward the allowed subtree) with its listing pruned to only children that are themselves visible or
 *     a stub — never a preview of its other, unselected contents.
 *   - **unreachable** — neither: `not_exported`, exactly like a path outside every `exports` root.
 * The home root ("") is always at least a stub, even with zero visible paths, so an empty drive still
 * lists (as empty) rather than 403ing.
 */
export class LocalHomeDriveBroker implements FileBroker {
  private readonly root: string;
  private readonly visible: string[];
  private readonly writable: string[];

  /** `root` defaults to the real OS home directory; overridable for tests only. */
  constructor(visiblePaths: string[] = [], writablePaths: string[] = [], root: string = homedir()) {
    this.root = root;
    this.visible = visiblePaths.map(normRel);
    this.writable = writablePaths.map(normRel);
  }

  available(): boolean {
    return true; // the drive always exists — empty (default-deny) until a folder is checked visible.
  }

  /** `rel` is itself or a descendant of `entry` ("" as `entry` matches everything). */
  private static under(rel: string, entry: string): boolean {
    return entry === "" || rel === entry || rel.startsWith(entry + "/");
  }

  private isVisible(rel: string): boolean {
    return this.visible.some((a) => LocalHomeDriveBroker.under(rel, a));
  }

  private isWritable(rel: string): boolean {
    return this.isVisible(rel) && this.writable.some((a) => LocalHomeDriveBroker.under(rel, a));
  }

  /** `rel` is not itself visible, but some visible entry sits below it (so it must stay listable to
   *  reach that entry) — or it's the home root, which is always at least a stub. */
  private isStub(rel: string): boolean {
    if (rel === "") return true;
    return this.visible.some((a) => a !== rel && LocalHomeDriveBroker.under(a, rel));
  }

  private async resolve(rel: string): Promise<string> {
    const abs = path.resolve(this.root, rel);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) throw new Error("not_exported"); // no `..` escape from the home directory
    await assertRealContainment(this.root, abs); // and no symlink escape via a visible/stub subtree
    return abs;
  }

  async stat(p: string): Promise<FileBrokerStat> {
    const rel = normRel(p);
    if (rel === "") return { exists: true, isDir: true, size: 0, mtime: 0 };
    if (!this.isVisible(rel) && !this.isStub(rel)) throw new Error("not_exported");
    const abs = await this.resolve(rel);
    try {
      const s = await fs.stat(abs);
      return { exists: true, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) };
    } catch {
      return { exists: false, isDir: false, size: 0, mtime: 0 };
    }
  }

  async list(p: string): Promise<FileBrokerEntry[]> {
    const rel = normRel(p);
    if (rel !== "" && !this.isVisible(rel) && !this.isStub(rel)) throw new Error("not_exported");
    const abs = await this.resolve(rel);
    const names = await fs.readdir(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    const out: FileBrokerEntry[] = [];
    for (const name of names) {
      const childRel = rel ? `${rel}/${name}` : name;
      let s: { isDirectory(): boolean; size: number; mtimeMs: number };
      try {
        s = await fs.stat(path.join(abs, name));
      } catch {
        continue; // skip an entry we can't stat (perms/races)
      }
      // A file must be VISIBLE to list; a dir may be visible OR a stub (so descending stays possible).
      const include = this.isVisible(childRel) || (s.isDirectory() && this.isStub(childRel));
      if (include)
        out.push({ name, isDir: s.isDirectory(), size: s.size, mtime: Math.floor(s.mtimeMs) });
    }
    return out;
  }

  async read(
    p: string,
    opts?: { offset?: number; length?: number },
  ): Promise<{ base64: string; size: number; eof: boolean }> {
    const rel = normRel(p);
    if (!this.isVisible(rel)) throw new Error("not_exported");
    const abs = await this.resolve(rel);
    const s = await fs.stat(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    if (s.isDirectory()) throw new Error("is_a_directory");
    const offset = Math.max(0, opts?.offset ?? 0);
    const want = Math.max(0, Math.min(opts?.length ?? MAX_READ, MAX_READ));
    const fh = await fs.open(abs, "r");
    try {
      const end = Math.min(s.size, offset + want);
      const len = Math.max(0, end - offset);
      const buf = Buffer.alloc(len);
      if (len > 0) await fh.read(buf, 0, len, offset);
      return { base64: buf.toString("base64"), size: s.size, eof: end >= s.size };
    } finally {
      await fh.close();
    }
  }

  async write(p: string, base64: string): Promise<{ ok: boolean; bytes: number }> {
    const rel = normRel(p);
    if (!this.isWritable(rel)) throw new Error("not_writable");
    const abs = await this.resolve(rel);
    const buf = Buffer.from(base64, "base64");
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, buf);
    return { ok: true, bytes: buf.length };
  }

  async tail(
    p: string,
    opts?: { after?: number; maxBytes?: number },
  ): Promise<{ base64: string; next: number; eof: boolean }> {
    const rel = normRel(p);
    if (!this.isVisible(rel)) throw new Error("not_exported");
    const abs = await this.resolve(rel);
    const s = await fs.stat(abs).catch((e) => {
      throw new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "not_found" : String(e));
    });
    if (s.isDirectory()) throw new Error("is_a_directory");
    const after = s.size < (opts?.after ?? 0) ? 0 : Math.max(0, opts?.after ?? 0);
    const cap = Math.max(0, Math.min(opts?.maxBytes ?? MAX_READ, MAX_READ));
    const end = Math.min(s.size, after + cap);
    const len = Math.max(0, end - after);
    const fh = await fs.open(abs, "r");
    try {
      const buf = Buffer.alloc(len);
      if (len > 0) await fh.read(buf, 0, len, after);
      return { base64: buf.toString("base64"), next: end, eof: end >= s.size };
    } finally {
      await fh.close();
    }
  }
}

function normRel(p: string): string {
  return p.replace(/^\/+|\/+$/g, "");
}
