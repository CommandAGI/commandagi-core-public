// The Node edge: an export on disk as an Archive (a zip read by random access through a file handle, a folder, or one
// file) and the inflate a zip needs, from Node's own zlib. The importers stay pure: they read only an Archive.
// Ported from Exocortex's app/packages/core/src/node/archives.ts (4ab8ff8) without its .tar reader, which reads
// Exocortex's own export and stays there.
import { open, readdir, stat, readFile } from 'node:fs/promises';
import { join, relative, basename, sep } from 'node:path';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { ZipArchive, type Archive, type Entry } from './archive.ts';

const inflateRawP = promisify(inflateRaw);
export const inflate = async (d: Uint8Array) => new Uint8Array(await inflateRawP(d));

// media and caches inside exports that no importer reads; skipping them keeps folder scans fast
const SKIP_DIR = /(^|\/)(node_modules|\.git|tweets_media|direct_messages_media|direct_messages_group_media|profile_media|deleted_tweets_media|moments_media|community_tweet_media|grok_chat_media|media|photos|videos|audio|gifs|stickers_used|files|assets)$/i;

class FolderArchive implements Archive {
  name: string; root: string; list: Entry[];
  constructor(root: string, list: Entry[]) { this.root = root; this.name = basename(root); this.list = list; }
  entries() { return this.list; }
  async read(p: string) { return new Uint8Array(await readFile(join(this.root, ...p.split('/')))); }
}

async function walk(root: string, dir: string, out: Entry[], depth = 0) {
  if (depth > 8 || out.length > 200000) return;
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, d.name);
    const rel = relative(root, full).split(sep).join('/');
    if (d.isDirectory()) { if (!SKIP_DIR.test(rel)) await walk(root, full, out, depth + 1); }
    else if (d.isFile() && !d.name.startsWith('._')) { const s = await stat(full); out.push({ path: rel, size: s.size, mtime: Math.round(s.mtimeMs) }); } // a time is whole milliseconds
  }
}

export async function openPath(p: string): Promise<Archive & { close?: () => Promise<void> }> {
  const s = await stat(p);
  if (s.isDirectory()) { const list: Entry[] = []; await walk(p, p, list); return new FolderArchive(p, list); }
  const fh = await open(p, 'r');
  const head = Buffer.alloc(4);
  await fh.read(head, 0, 4, 0);
  if (s.size >= 4 && head.readUInt32LE(0) === 0x04034b50) {
    const src = { size: s.size, read: async (o: number, n: number) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } };
    const z = await ZipArchive.open(basename(p), src, inflate);
    return Object.assign(z, { close: () => fh.close() });
  }
  await fh.close();
  return new FolderArchive(join(p, '..'), [{ path: basename(p), size: s.size, mtime: Math.round(s.mtimeMs) }]);
}
