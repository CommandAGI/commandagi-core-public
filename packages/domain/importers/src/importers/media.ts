// Photos and videos in any export or folder, as events (owner, 2026-11-21: "photos, videos, and files imported should
// also be events"). One event a picture or clip: `import.item`, kind `photo` or `video`, at the time it was taken,
// with where (lat, lon) when the file or its export says so. Its bytes are kept in the node's frames by their hash,
// as a phone's photo is, so Timeline shows it.
//
// What says when and where, first found wins: the export's own record of the file (Google Photos' sidecar JSON,
// Meta's posts and media JSON), then the file's own metadata (a JPEG's EXIF, a HEIC's or AVIF's EXIF item, a MP4 or MOV's movie header and its ISO
// 6709 location), then the archive entry's time. These are machine formats read by their grammar.
import { stableId, normPerson } from '../events.ts';
import type { Entry } from '../archive.ts';
import { type Importer, type ImportContext, batcher, readJson, toMs, fixMojibake } from './common.ts';
import type { NewEv } from '../events.ts';

const PHOTO = /\.(jpe?g|png|heic|heif|avif|webp|gif)$/i, VIDEO = /\.(mp4|mov|m4v|3gp)$/i;
const MAX_BYTES = 500_000_000; // a file is read whole: a longer video is named in the log and left out

export interface MediaMeta { time?: number; lat?: number; lon?: number; camera?: string; width?: number; height?: number }

// ---------- EXIF (JPEG APP1, TIFF) ----------
/** a JPEG's EXIF: when it was taken (DateTimeOriginal, with its offset when given), where (GPS), the camera */
export function exif(b: Uint8Array): MediaMeta {
  if (b[0] !== 0xff || b[1] !== 0xd8) return {};
  let o = 2;
  while (o + 4 < b.length && b[o] === 0xff) {
    const marker = b[o + 1]!, len = (b[o + 2]! << 8) | b[o + 3]!;
    if (marker === 0xe1 && b[o + 4] === 0x45 && b[o + 5] === 0x78 && b[o + 6] === 0x69 && b[o + 7] === 0x66) return tiff(b, o + 10, len - 8);
    if (marker === 0xda) break;
    o += 2 + len;
  }
  return {};
}
function tiff(b: Uint8Array, t: number, n: number): MediaMeta {
  const le = b[t] === 0x49, end = t + n;
  const u16 = (i: number) => (i + 2 > end ? 0 : le ? b[i]! | (b[i + 1]! << 8) : (b[i]! << 8) | b[i + 1]!);
  const u32 = (i: number) => (i + 4 > end ? 0 : le ? (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)) + b[i + 3]! * 2 ** 24 : b[i]! * 2 ** 24 + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!));
  const ascii = (i: number, len: number) => { let s = ''; for (let k = 0; k < len && i + k < end && b[i + k]!; k++) s += String.fromCharCode(b[i + k]!); return s.trim(); };
  type Tag = { type: number; count: number; at: number };
  const ifd = (off: number) => {
    const tags = new Map<number, Tag>(), at = t + off;
    if (!off || at + 2 > end) return tags;
    const count = u16(at);
    for (let i = 0; i < count; i++) {
      const e = at + 2 + i * 12, type = u16(e + 2), cnt = u32(e + 4), size = ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][type] ?? 1) * cnt;
      tags.set(u16(e), { type, count: cnt, at: size > 4 ? t + u32(e + 8) : e + 8 });
    }
    return tags;
  };
  const str = (tg?: Tag) => (tg ? ascii(tg.at, tg.count) : '');
  const rational = (i: number) => { const d = u32(i + 4); return d ? u32(i) / d : 0; };
  const dms = (tg?: Tag) => (tg && tg.count >= 3 ? rational(tg.at) + rational(tg.at + 8) / 60 + rational(tg.at + 16) / 3600 : NaN);
  const main = ifd(u32(t + 4)), out: MediaMeta = {};
  const camera = [str(main.get(0x010f)), str(main.get(0x0110))].filter(Boolean).join(' ');
  if (camera) out.camera = camera;
  const ex = main.get(0x8769), gps = main.get(0x8825);
  if (ex) {
    const e = ifd(u32(ex.at));
    const when = str(e.get(0x9003)) || str(main.get(0x0132)), zone = str(e.get(0x9011));
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(when);
    if (m) out.time = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${/^[+-]\d\d:\d\d$/.test(zone) ? zone : 'Z'}`);
    const w = e.get(0xa002), h = e.get(0xa003);
    if (w && h) { out.width = w.type === 3 ? u16(w.at) : u32(w.at); out.height = h.type === 3 ? u16(h.at) : u32(h.at); }
  }
  if (gps) {
    const g = ifd(u32(gps.at));
    const lat = dms(g.get(2)), lon = dms(g.get(4));
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon)) {
      out.lat = str(g.get(1)) === 'S' ? -lat : lat;
      out.lon = str(g.get(3)) === 'W' ? -lon : lon;
    }
  }
  return out;
}

// ---------- HEIC / HEIF / AVIF (ISO BMFF image items) ----------
/** a HEIF image's EXIF (a phone's HEIC, an AVIF): the item of type 'Exif' that the file's meta box lists (ISO/IEC
 *  23008-12: iinf names it, iloc says where its bytes are, in the file or in idat). Its data is a 4-byte offset to the
 *  TIFF header, then the TIFF block a JPEG's APP1 holds; read by the same reader. */
export function heif(b: Uint8Array): MediaMeta {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  type Box = { type: string; at: number; head: number; end: number };
  const boxes = (from: number, to: number): Box[] => {
    const out: Box[] = [];
    for (let o = from; o + 8 <= to;) {
      let size = dv.getUint32(o), head = 8;
      const type = String.fromCharCode(b[o + 4]!, b[o + 5]!, b[o + 6]!, b[o + 7]!);
      if (size === 1 && o + 16 <= to) { size = Number(dv.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
      if (size < head || o + size > to) break;
      out.push({ type, at: o, head, end: o + size });
      o += size;
    }
    return out;
  };
  const top = boxes(0, b.length);
  if (top[0]?.type !== 'ftyp') return {};
  const meta = top.find((x) => x.type === 'meta');
  if (!meta) return {};
  const inner = boxes(meta.at + meta.head + 4, meta.end); // meta is a full box
  const iinf = inner.find((x) => x.type === 'iinf'), iloc = inner.find((x) => x.type === 'iloc'), idat = inner.find((x) => x.type === 'idat');
  if (!iinf || !iloc) return {};
  // the Exif item's id
  let exifId = -1;
  { const v = b[iinf.at + iinf.head]!, start = iinf.at + iinf.head + 4 + (v === 0 ? 2 : 4);
    for (const e of boxes(start, iinf.end)) {
      if (e.type !== 'infe') continue;
      const ev = b[e.at + e.head]!, p = e.at + e.head + 4;
      if (ev < 2) continue;
      const id = ev === 2 ? dv.getUint16(p) : dv.getUint32(p), q = p + (ev === 2 ? 2 : 4) + 2;
      if (String.fromCharCode(b[q]!, b[q + 1]!, b[q + 2]!, b[q + 3]!) === 'Exif') { exifId = id; break; }
    } }
  if (exifId < 0) return {};
  // where its bytes are
  const v = b[iloc.at + iloc.head]!;
  let p = iloc.at + iloc.head + 4;
  const sizes = dv.getUint16(p); p += 2;
  const offSize = sizes >> 12, lenSize = (sizes >> 8) & 15, baseSize = (sizes >> 4) & 15, idxSize = v >= 1 ? sizes & 15 : 0;
  const n = (k: number) => { const x = k === 8 ? Number(dv.getBigUint64(p)) : k === 4 ? dv.getUint32(p) : k === 2 ? dv.getUint16(p) : 0; p += k; return x; };
  const count = v < 2 ? n(2) : n(4);
  for (let i = 0; i < count && p < iloc.end; i++) {
    const id = v < 2 ? n(2) : n(4);
    const method = v >= 1 ? n(2) & 15 : 0;
    n(2); // data reference index
    const base = n(baseSize), extents = n(2);
    let start = -1, length = 0;
    for (let k = 0; k < extents; k++) { n(idxSize); const off = n(offSize), len = n(lenSize); if (k === 0) { start = base + off; length = len; } }
    if (id !== exifId) continue;
    if (method === 1) { if (!idat) return {}; start += idat.at + idat.head; } else if (method !== 0) return {};
    if (start < 0 || start + 4 > b.length) return {};
    if (!length) length = b.length - start;
    const skip = dv.getUint32(start), t = start + 4 + skip;
    return t < start + length ? tiff(b, t, start + length - t) : {};
  }
  return {};
}

// ---------- MP4 / MOV (ISO BMFF) ----------
/** a movie's creation time (mvhd, seconds since 1904) and its place (the ©xyz atom of ISO 6709, 3GPP's loci, or an
 *  iPhone's location key) */
export function movie(b: Uint8Array): MediaMeta {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out: MediaMeta = {};
  const walk = (from: number, to: number) => {
    for (let o = from; o + 8 <= to;) {
      let size = dv.getUint32(o); const type = String.fromCharCode(b[o + 4]!, b[o + 5]!, b[o + 6]!, b[o + 7]!);
      let head = 8;
      if (size === 1 && o + 16 <= to) { size = Number(dv.getBigUint64(o + 8)); head = 16; } else if (size === 0) size = to - o;
      if (size < head || o + size > to) break;
      // an MP4 'meta' is a full box (4 bytes of version and flags first); a QuickTime one is not
      if (type === 'moov' || type === 'udta' || type === 'meta' || type === 'ilst') walk(o + head + (type === 'meta' && dv.getUint32(o + head) === 0 ? 4 : 0), o + size);
      else if (type === 'mvhd') {
        const v = b[o + head], secs = v === 1 ? Number(dv.getBigUint64(o + head + 4)) : dv.getUint32(o + head + 4);
        if (secs > 0) out.time = (secs - 2082844800) * 1000;
      } else if (type === 'loci' && o + head + 7 < o + size) {
        // 3GPP TS 26.244 location: version and flags, language, a name ending in 0, a role, then longitude, latitude
        // and altitude as signed 16.16 fixed point
        let i = o + head + 6; while (i < o + size && b[i]) i++;
        i += 2;
        if (i + 8 <= o + size) { out.lon = dv.getInt32(i) / 65536; out.lat = dv.getInt32(i + 4) / 65536; }
      } else if (type === '\u00a9xyz') {
        let s = ''; for (let i = o + head + 4; i < o + size; i++) s += String.fromCharCode(b[i]!);
        const m = /([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(s);
        if (m) { out.lat = Number(m[1]); out.lon = Number(m[2]); }
      }
      o += size;
    }
  };
  walk(0, b.length);
  // an iPhone's movie keeps its place as the value of com.apple.quicktime.location.ISO6709 in moov's keys and items
  if (out.lat === undefined) {
    const key = 'com.apple.quicktime.location.ISO6709', at = indexOf(b, key);
    if (at >= 0) {
      let s = ''; for (let i = at + key.length; i < Math.min(b.length, at + key.length + 400); i++) s += String.fromCharCode(b[i]!);
      const m = /([+-]\d{1,2}\.\d+)([+-]\d{1,3}\.\d+)/.exec(s);
      if (m) { out.lat = Number(m[1]); out.lon = Number(m[2]); }
    }
  }
  return out;
}

function indexOf(b: Uint8Array, s: string): number {
  const c = s.charCodeAt(0);
  for (let i = b.indexOf(c); i >= 0 && i + s.length <= b.length; i = b.indexOf(c, i + 1)) {
    let k = 1; while (k < s.length && b[i + k] === s.charCodeAt(k)) k++;
    if (k === s.length) return i;
  }
  return -1;
}

async function sha256(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** the export's own record of each media file, by its path in the archive (Google Photos' and Meta's) */
interface Side { time?: number; lat?: number; lon?: number; title?: string; text?: string; people?: string[]; source?: string }
async function sidecars(ctx: Parameters<Importer['run']>[0], E: Entry[]): Promise<Map<string, Side>> {
  const out = new Map<string, Side>();
  // Google Photos: IMG_1.jpg.json, IMG_1.jpg.supplemental-metadata.json (and names Takeout cut short)
  for (const f of E.filter((e) => /\/Google Photos\/.+\.json$/i.test(e.path) && !/^(metadata(\(\d+\))?\.json|print-subscriptions\.json|shared_album_comments\.json|user-generated-memory-titles\.json)$/i.test(e.path.split('/').pop()!))) {
    const j = await readJson(ctx.archive, f.path).catch(() => null);
    if (!j?.title) continue;
    const dir = f.path.slice(0, f.path.lastIndexOf('/') + 1);
    const geo = j.geoDataExif?.latitude || j.geoDataExif?.longitude ? j.geoDataExif : j.geoData;
    out.set(dir + j.title, {
      time: toMs(j.photoTakenTime?.timestamp), title: j.title, text: j.description || undefined, source: 'google',
      lat: geo?.latitude || geo?.longitude ? geo.latitude : undefined, lon: geo?.latitude || geo?.longitude ? geo.longitude : undefined,
      people: (j.people ?? []).map((p: any) => p?.name).filter(Boolean),
    });
  }
  // Meta: posts and media lists name each file by its uri, with its time and its words
  for (const f of E.filter((e) => /(^|\/)(your_facebook_activity|your_instagram_activity|posts|content)\/.+\.json$/i.test(e.path))) {
    const j = await readJson(ctx.archive, f.path).catch(() => null);
    const visit = (x: any, ts?: number, words?: string) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { for (const y of x) visit(y, ts, words); return; }
      const t = x.creation_timestamp ?? x.timestamp ?? ts, w = fixMojibake(x.title || x.description || x.data?.find?.((d: any) => d.post)?.post) || words;
      if (typeof x.uri === 'string' && (PHOTO.test(x.uri) || VIDEO.test(x.uri))) {
        const exifGps = x.media_metadata?.photo_metadata?.exif_data?.[0];
        const key = E.find((e) => e.path.endsWith(x.uri))?.path;
        if (key) out.set(key, { time: toMs(t), text: w || undefined, source: /instagram/i.test(f.path) ? 'instagram' : 'facebook', lat: exifGps?.latitude, lon: exifGps?.longitude });
      }
      for (const v of Object.values(x)) if (v && typeof v === 'object') visit(v, t, w);
    };
    visit(j);
  }
  return out;
}

export const isPhoto = (name: string) => PHOTO.test(name), isVideo = (name: string) => VIDEO.test(name);
export const MEDIA_MAX_BYTES = MAX_BYTES;

/** one photo or video as an event, or null when nothing says when it was taken. Its id is the hash of its bytes, so
 *  the same picture from an export, a folder and a phone is one event; `keep` stores the bytes in the node's frames */
export async function mediaEvent(bytes: Uint8Array, name: string, o: { side?: Side; mtime?: number; source?: string; keep?: ImportContext['keepFile']; extra?: Record<string, unknown> } = {}): Promise<(NewEv & { id: string }) | null> {
  const video = VIDEO.test(name), ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  const own = video ? movie(bytes) : /\.jpe?g$/i.test(name) ? exif(bytes) : /\.(heic|heif|avif)$/i.test(name) ? heif(bytes) : {};
  const s = o.side ?? {};
  const time = [s.time, own.time, o.mtime].find((t) => typeof t === 'number' && Number.isFinite(t) && t > 0);
  if (!time) return null;
  const lat = s.lat ?? own.lat, lon = s.lon ?? own.lon;
  const hash = await sha256(bytes), file = hash + ext;
  if (o.keep) await o.keep('frames', file, async () => bytes); // false when the node holds it already
  return {
    id: stableId('media', hash), type: 'import.item', source: s.source ?? o.source ?? 'files', kind: video ? 'video' : 'photo', time, actor: 'me',
    people: s.people?.map(normPerson), title: s.title ?? name, text: [s.text, s.people?.length ? `with ${s.people.join(', ')}` : ''].filter(Boolean).join('\n') || undefined,
    payload: { sha256: hash, file: o.keep ? file : undefined, name, bytes: bytes.length, camera: own.camera, width: own.width, height: own.height, ...o.extra,
      ...(typeof lat === 'number' && typeof lon === 'number' && (lat || lon) ? { lat, lon } : {}) },
  };
}

export const media: Importer = {
  id: 'media',
  name: 'Photos and videos',
  hint: 'Google Takeout with Google Photos, Facebook or Instagram with media, or any folder or zip of photos and videos.',
  detect(entries) {
    const n = entries.filter((e) => PHOTO.test(e.path) || VIDEO.test(e.path)).length;
    return n ? Math.min(0.9, 0.5 + n / 200) : 0;
  },
  async run(ctx) {
    const b = batcher(ctx, 500);
    const E = ctx.archive.entries();
    const side = await sidecars(ctx, E);
    const all = E.filter((e) => (PHOTO.test(e.path) || VIDEO.test(e.path)) && e.size > 0), files = all.filter((e) => e.size < MAX_BYTES);
    for (const e of all) if (e.size >= MAX_BYTES) ctx.log(`${e.path}: ${Math.round(e.size / 1e6)} MB, past what one import reads; left out`);
    let i = 0;
    for (const f of files) {
      if (i++ % 50 === 0) ctx.progress({ stage: 'photos and videos', done: i, total: files.length });
      const ev = await mediaEvent(await ctx.archive.read(f.path), f.path.split('/').pop()!, { side: side.get(f.path), mtime: f.mtime, keep: ctx.keepFile });
      if (ev) b.add(ev); else ctx.log(`${f.path}: no time in the file or its export; left out`);
    }
    return b.done();
  },
};
