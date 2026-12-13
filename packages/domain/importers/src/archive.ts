// What an importer reads from: a zip (read by random access, so a 7 GB export never has to fit in memory and media we
// skip is never inflated), a folder on disk, or the files a browser handed over. Paths are '/'-separated and relative
// to the export's root; a single wrapping folder (e.g. "Takeout/") is kept, importers match on suffixes.

export interface Entry { path: string; size: number; mtime?: number }

export interface Archive {
  name: string;
  entries(): Entry[];
  read(path: string): Promise<Uint8Array>;
}

export async function readText(a: Archive, path: string): Promise<string> {
  return new TextDecoder('utf-8').decode(await a.read(path));
}

// Random-access byte source: a Node file handle or a browser Blob.
export interface Source { size: number; read(offset: number, length: number): Promise<Uint8Array> }
export type Inflate = (data: Uint8Array) => Promise<Uint8Array>;

interface ZipEntry extends Entry { method: number; csize: number; local: number }

export class ZipArchive implements Archive {
  name: string;
  private list: ZipEntry[] = [];
  private byPath = new Map<string, ZipEntry>();
  private src: Source;
  private inflate: Inflate;

  private constructor(name: string, src: Source, inflate: Inflate) { this.name = name; this.src = src; this.inflate = inflate; }

  static async open(name: string, src: Source, inflate: Inflate): Promise<ZipArchive> {
    const z = new ZipArchive(name, src, inflate);
    await z.readDirectory();
    return z;
  }

  private async readDirectory() {
    const tail = Math.min(this.src.size, 65557 + 20);
    const buf = await this.src.read(this.src.size - tail, tail);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
    let count = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) { // zip64
      const loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
        const z64off = Number(dv.getBigUint64(loc + 8, true));
        const z = await this.src.read(z64off, 56);
        const zv = new DataView(z.buffer, z.byteOffset, z.byteLength);
        if (zv.getUint32(0, true) !== 0x06064b50) throw new Error('bad zip64 end record');
        count = Number(zv.getBigUint64(32, true));
        cdSize = Number(zv.getBigUint64(40, true));
        cdOff = Number(zv.getBigUint64(48, true));
      }
    }
    const cd = await this.src.read(cdOff, cdSize);
    const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const dec = new TextDecoder('utf-8');
    let p = 0;
    for (let i = 0; i < count && p + 46 <= cd.length; i++) {
      if (cv.getUint32(p, true) !== 0x02014b50) break;
      const method = cv.getUint16(p + 10, true);
      const dt = cv.getUint16(p + 12, true), dd = cv.getUint16(p + 14, true);
      const mtime = new Date(1980 + (dd >> 9), ((dd >> 5) & 15) - 1, dd & 31, dt >> 11, (dt >> 5) & 63, (dt & 31) * 2).getTime();
      let csize = cv.getUint32(p + 20, true), size = cv.getUint32(p + 24, true);
      const nlen = cv.getUint16(p + 28, true), xlen = cv.getUint16(p + 30, true), clen = cv.getUint16(p + 32, true);
      let local = cv.getUint32(p + 42, true);
      const path = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
      let x = p + 46 + nlen; const xend = x + xlen;
      while (x + 4 <= xend) { // zip64 extra field
        const id = cv.getUint16(x, true), len = cv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (size === 0xffffffff) { size = Number(cv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(cv.getBigUint64(q, true)); q += 8; }
          if (local === 0xffffffff) { local = Number(cv.getBigUint64(q, true)); q += 8; }
        }
        x += 4 + len;
      }
      p = xend + clen;
      if (path.endsWith('/') || path.includes('__MACOSX/') || /(^|\/)\._/.test(path)) continue;
      const e: ZipEntry = { path, size, method, csize, local, mtime };
      this.list.push(e); this.byPath.set(path, e);
    }
  }

  entries(): Entry[] { return this.list; }

  async read(path: string): Promise<Uint8Array> {
    const e = this.byPath.get(path);
    if (!e) throw new Error(`not in archive: ${path}`);
    const h = await this.src.read(e.local, 30);
    const hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new Error(`bad local header: ${path}`);
    const start = e.local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    const data = await this.src.read(start, e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return this.inflate(data);
    throw new Error(`unsupported zip compression ${e.method}: ${path}`);
  }
}

// Strip one common leading folder so importers see the export's own layout.
export function commonRoot(paths: string[]): string {
  if (!paths.length) return '';
  const first = paths[0]!.split('/');
  if (first.length < 2) return '';
  const root = first[0] + '/';
  return paths.every((p) => p.startsWith(root)) ? root : '';
}

// An in-memory archive (tests, and nested zips inside an export).
export class MemoryArchive implements Archive {
  name: string;
  files: Map<string, Uint8Array>;
  constructor(name: string, files: Record<string, string | Uint8Array>) {
    this.name = name;
    this.files = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : v]));
  }
  entries() { return [...this.files].map(([path, b]) => ({ path, size: b.length })); }
  async read(path: string) { const b = this.files.get(path); if (!b) throw new Error(`not in archive: ${path}`); return b; }
}
