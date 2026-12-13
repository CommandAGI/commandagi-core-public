// THE FRONTIER ON THIS COMPUTER'S DISK (ui/model/frontier.ts): the 3D service's process keeps each document's frontier
// in a folder of the host's cache (`THREED_FRONTIER_DIR`, `<user>/cache/threed-frontier`), so a service started again
// (a host restart, a kernel that trapped and was replaced, an update) continues a document from its steps' binary BRep
// instead of building every step again. Over 297 seed documents a kernel started again built them in 288 s from nothing
// and in 107 s from their frontiers read back from disk (docs/research/3d-performance.md § the frontier over every
// document). One file a document (its key's sha256), written whole and renamed into place, so a reader never meets half
// a file; read and written least recently used first out under `FRONTIER_DISK_TOTAL`. A file that does not read is
// removed and is no frontier.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import type { FrontierBlob } from "@commandagi/app-3d-design/ui/model/frontier";
import type { KeptStore } from "./source-cache.js";

/** The most bytes every document's frontier together keeps on disk. */
export const FRONTIER_DISK_TOTAL = 2 * 1024 * 1024 * 1024;

const fileOf = (dir: string, key: string) => join(dir, `${createHash("sha256").update(key).digest("hex")}.frontier`);

/** A store of frontiers in `dir`, at most `total` bytes of files (the least recently read or written go first). */
export function diskFrontierStore(dir: string, total = FRONTIER_DISK_TOTAL): KeptStore<FrontierBlob> {
  mkdirSync(dir, { recursive: true });
  const trim = (keep: string) => {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".frontier"))
      .map((f) => {
        const s = statSync(join(dir, f), { throwIfNoEntry: false });
        return s ? { path: join(dir, f), bytes: s.size, at: s.mtimeMs } : null;
      })
      .filter((f): f is NonNullable<typeof f> => !!f)
      .sort((a, b) => a.at - b.at);
    let sum = files.reduce((n, f) => n + f.bytes, 0);
    for (const f of files) {
      if (sum <= total) break;
      if (f.path === keep) continue;
      try {
        unlinkSync(f.path);
      } catch {
        // Another process removed it.
      }
      sum -= f.bytes;
    }
  };
  return {
    async get(key) {
      const path = fileOf(dir, key);
      let bytes: Buffer;
      try {
        bytes = readFileSync(path);
      } catch {
        return undefined;
      }
      try {
        const blob = deserialize(bytes) as FrontierBlob;
        if (!Array.isArray(blob?.entries)) throw new Error("not a frontier");
        const now = new Date();
        utimesSync(path, now, now);
        return blob;
      } catch {
        try {
          unlinkSync(path);
        } catch {
          // Gone already.
        }
        return undefined;
      }
    },
    async put(key, value) {
      const path = fileOf(dir, key);
      const part = `${path}.${process.pid}.part`;
      writeFileSync(part, serialize(value));
      renameSync(part, path);
      trim(path);
    },
  };
}
