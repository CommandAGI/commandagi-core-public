/**
 * A video file's frame rate, read from its container — a browser's <video> element has no such field.
 *
 * MP4 / MOV (ISO BMFF): the video track's `mdhd` timescale and the dominant `stts` sample delta (a variable rate is
 * its sample count over its duration); a fragmented file's `trex` / `tfhd` / `trun` default durations. WebM / Matroska:
 * the video track's `DefaultDuration`, else the spacing of its first block timestamps. Anything the container does not
 * say is unknown (null): a rate is never guessed.
 *
 * PURE: bytes in, a rate or null out. `bytes` may be the head and the tail of a large file joined (see `frameRateOf`
 * in ui/core/media.ts); the parsers skip what they cannot find.
 */

export interface FrameRate {
  fps: number;
  /** The exact rational rate, when it is an integer or one of the NTSC family. */
  exact?: [number, number];
  source: "container";
}

const NTSC: [number, number][] = [
  [24000, 1001],
  [30000, 1001],
  [48000, 1001],
  [60000, 1001],
  [120000, 1001],
];

/** A measured rate with its exact form: an integer within 0.01, or the NTSC rate within 0.01; else as measured. */
export function snapRate(fps: number): FrameRate | null {
  if (!Number.isFinite(fps) || fps <= 0 || fps > 1000) return null;
  const whole = Math.round(fps);
  if (Math.abs(fps - whole) < 0.01) return { fps: whole, exact: [whole, 1], source: "container" };
  for (const [n, d] of NTSC) if (Math.abs(fps - n / d) < 0.01) return { fps: n / d, exact: [n, d], source: "container" };
  return { fps: Math.round(fps * 1000) / 1000, source: "container" };
}

export function readFrameRate(bytes: Uint8Array, name = ""): FrameRate | null {
  if (bytes.length < 12) return null;
  const ebml = bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  if (ebml || /\.(webm|mkv)$/i.test(name)) return readMatroska(bytes);
  return readIsoBmff(bytes);
}

// ── ISO BMFF ────────────────────────────────────────────────────────────────────────────────────────────────────

interface Box {
  type: string;
  start: number; // payload start
  end: number;
}

function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Box[] = [];
  let p = from;
  while (p + 8 <= to) {
    let size = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
    let head = 8;
    if (size === 1) {
      if (p + 16 > to) break;
      size = Number(dv.getBigUint64(p + 8));
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || !/^[\x20-\x7e]{4}$/.test(type)) break;
    out.push({ type, start: p + head, end: Math.min(p + size, to) });
    p += size;
  }
  return out;
}

const child = (b: Uint8Array, box: Box, type: string) => boxes(b, box.start, box.end).find((x) => x.type === type);

/** Find a top-level box anywhere in `b` (the tail of a joined head+tail may not start on a box boundary). */
function findBox(b: Uint8Array, type: string): Box | undefined {
  const top = boxes(b, 0, b.length).find((x) => x.type === type);
  if (top) return top;
  const t = [...type].map((c) => c.charCodeAt(0));
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 4; i + 4 <= b.length; i++) {
    if (b[i] !== t[0] || b[i + 1] !== t[1] || b[i + 2] !== t[2] || b[i + 3] !== t[3]) continue;
    const size = dv.getUint32(i - 4);
    if (size >= 8 && i - 4 + size <= b.length) return { type, start: i + 4, end: i - 4 + size };
  }
  return undefined;
}

function readIsoBmff(b: Uint8Array): FrameRate | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const moov = findBox(b, "moov");
  if (!moov) return null;
  for (const trak of boxes(b, moov.start, moov.end).filter((x) => x.type === "trak")) {
    const mdia = child(b, trak, "mdia");
    if (!mdia) continue;
    const hdlr = child(b, mdia, "hdlr");
    if (!hdlr || String.fromCharCode(...b.subarray(hdlr.start + 8, hdlr.start + 12)) !== "vide") continue;
    const mdhd = child(b, mdia, "mdhd");
    if (!mdhd) return null;
    const v1 = b[mdhd.start] === 1;
    const timescale = dv.getUint32(mdhd.start + (v1 ? 20 : 12));
    const duration = v1 ? Number(dv.getBigUint64(mdhd.start + 24)) : dv.getUint32(mdhd.start + 16);
    if (!timescale) return null;
    const stts = (() => {
      const minf = child(b, mdia, "minf");
      const stbl = minf && child(b, minf, "stbl");
      return stbl && child(b, stbl, "stts");
    })();
    if (stts) {
      const n = dv.getUint32(stts.start + 4);
      let samples = 0, ticks = 0, best = 0, bestCount = 0;
      for (let i = 0; i < n && stts.start + 16 + i * 8 <= stts.end; i++) {
        const count = dv.getUint32(stts.start + 8 + i * 8), delta = dv.getUint32(stts.start + 12 + i * 8);
        samples += count;
        ticks += count * delta;
        if (count > bestCount) [best, bestCount] = [delta, count];
      }
      // The dominant delta when it covers most of the track; else the average over the whole track.
      if (best && bestCount >= samples * 0.9) return snapRate(timescale / best);
      if (samples > 1 && ticks) return snapRate((samples * timescale) / ticks);
      if (samples > 1 && duration) return snapRate((samples * timescale) / duration);
    }
    return fragmented(b, dv, moov, trak, timescale);
  }
  return null;
}

/** A fragmented MP4: the track's default sample duration (`trex`, or the first `tfhd` / `trun`). */
function fragmented(b: Uint8Array, dv: DataView, moov: Box, trak: Box, timescale: number): FrameRate | null {
  const tkhd = child(b, trak, "tkhd");
  if (!tkhd) return null;
  const trackId = dv.getUint32(tkhd.start + (b[tkhd.start] === 1 ? 20 : 12));
  const mvex = child(b, moov, "mvex");
  const trex = mvex && boxes(b, mvex.start, mvex.end).find((x) => x.type === "trex" && dv.getUint32(x.start + 4) === trackId);
  const fromTrex = trex ? dv.getUint32(trex.start + 12) : 0;
  const moof = findBox(b, "moof");
  if (moof)
    for (const traf of boxes(b, moof.start, moof.end).filter((x) => x.type === "traf")) {
      const tfhd = child(b, traf, "tfhd");
      if (!tfhd || dv.getUint32(tfhd.start + 4) !== trackId) continue;
      const flags = dv.getUint32(tfhd.start) & 0xffffff;
      let p = tfhd.start + 8;
      if (flags & 0x1) p += 8;
      if (flags & 0x2) p += 4;
      let dflt = flags & 0x8 ? dv.getUint32(p) : fromTrex;
      const trun = child(b, traf, "trun");
      if (trun) {
        const tf = dv.getUint32(trun.start) & 0xffffff;
        const count = dv.getUint32(trun.start + 4);
        if (tf & 0x100 && count) {
          let q = trun.start + 8 + (tf & 0x1 ? 4 : 0) + (tf & 0x4 ? 4 : 0);
          const stride = 4 * ((tf & 0x100 ? 1 : 0) + (tf & 0x200 ? 1 : 0) + (tf & 0x400 ? 1 : 0) + (tf & 0x800 ? 1 : 0));
          let total = 0, n = 0;
          for (let i = 0; i < count && q + 4 <= trun.end; i++, q += stride) (total += dv.getUint32(q)), n++;
          if (n && total) dflt = total / n;
        }
      }
      if (dflt) return snapRate(timescale / dflt);
    }
  return fromTrex ? snapRate(timescale / fromTrex) : null;
}

// ── Matroska / WebM ─────────────────────────────────────────────────────────────────────────────────────────────

const ID = {
  segment: 0x18538067,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackType: 0x83,
  defaultDuration: 0x23e383,
  cluster: 0x1f43b675,
  timecode: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
};
/** Master elements this reader walks into. */
const MASTERS = new Set([ID.segment, ID.tracks, ID.trackEntry, ID.cluster, ID.blockGroup, ID.info]);

interface El {
  id: number;
  start: number;
  end: number;
}

function vint(b: Uint8Array, p: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
  const first = b[p];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || p + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = value === (0xff >> len);
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[p + i]!;
    if (b[p + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

function* elements(b: Uint8Array, from: number, to: number): Generator<El> {
  let p = from;
  while (p < to) {
    const id = vint(b, p, true);
    if (!id) return;
    const size = vint(b, p + id.len, false);
    if (!size) return;
    const start = p + id.len + size.len;
    const end = size.unknown ? to : Math.min(start + size.value, to);
    yield { id: id.value, start, end };
    // An unknown-sized master (a live recording's segment or cluster) is walked into, not skipped.
    p = MASTERS.has(id.value) ? (size.unknown ? start : end) : end;
  }
}

const uint = (b: Uint8Array, el: El) => {
  let v = 0;
  for (let i = el.start; i < el.end; i++) v = v * 256 + b[i]!;
  return v;
};

function readMatroska(b: Uint8Array): FrameRate | null {
  let scale = 1_000_000; // ns per timestamp tick, the default TimecodeScale
  let videoTrack = 0;
  let defaultDuration = 0;
  const blockTimes: number[] = [];
  const walk = (from: number, to: number, clusterTime: number | null): void => {
    let ct = clusterTime;
    for (const el of elements(b, from, to)) {
      if (blockTimes.length >= 240) return;
      if (el.id === ID.segment || el.id === ID.info || el.id === ID.tracks || el.id === ID.blockGroup) walk(el.start, el.end, ct);
      else if (el.id === ID.cluster) walk(el.start, el.end, 0);
      else if (el.id === ID.timecodeScale) scale = uint(b, el) || scale;
      else if (el.id === ID.trackEntry) {
        let num = 0, type = 0, dd = 0;
        for (const f of elements(b, el.start, el.end)) {
          if (f.id === ID.trackNumber) num = uint(b, f);
          else if (f.id === ID.trackType) type = uint(b, f);
          else if (f.id === ID.defaultDuration) dd = uint(b, f);
        }
        if (type === 1 && !videoTrack) [videoTrack, defaultDuration] = [num, dd];
      } else if (el.id === ID.timecode && ct !== null) ct = uint(b, el);
      else if ((el.id === ID.simpleBlock || el.id === ID.block) && ct !== null && videoTrack) {
        const tn = vint(b, el.start, false);
        if (!tn || tn.value !== videoTrack || el.start + tn.len + 2 > el.end) continue;
        const rel = (b[el.start + tn.len]! << 8) | b[el.start + tn.len + 1]!;
        blockTimes.push(ct + (rel & 0x8000 ? rel - 0x10000 : rel));
      }
      // When the rate is known from the header, the clusters need not be read.
      if (defaultDuration && el.id === ID.tracks) return;
    }
  };
  walk(0, b.length, null);
  if (!videoTrack) return null;
  if (defaultDuration) return snapRate(1e9 / defaultDuration);
  // Counted from container timestamps: the dominant gap between the first frames, in presentation order.
  const times = [...new Set(blockTimes)].sort((x, y) => x - y);
  if (times.length < 3) return null;
  const gaps = new Map<number, number>();
  for (let i = 1; i < times.length; i++) {
    const g = times[i]! - times[i - 1]!;
    gaps.set(g, (gaps.get(g) ?? 0) + 1);
  }
  const [gap, count] = [...gaps].sort((x, y) => y[1] - x[1])[0]!;
  // A steady rate: the gaps are the dominant one within a tick of rounding (else a variable rate: unknown).
  const steady = [...gaps].filter(([g]) => Math.abs(g - gap) <= 1).reduce((n, [, c]) => n + c, 0);
  if (!gap || !count || steady < (times.length - 1) * 0.9) return null;
  // Each timestamp is rounded to a tick (a millisecond, by default), so the span says the rate to within one tick: a
  // standard rate inside that bound is the rate; else the measured average.
  const span = times[times.length - 1]! - times[0]!;
  const frames = times.length - 1;
  const rate = (ticks: number) => (frames * 1e9) / (ticks * scale);
  const [lo, hi] = [rate(span + 1), rate(Math.max(1, span - 1))];
  const measured = rate(span);
  const standard = [...[...new Set([Math.floor(measured), Math.ceil(measured)])], ...NTSC.map(([n, d]) => n / d)]
    .filter((r) => r >= lo - 1e-9 && r <= hi + 1e-9)
    .sort((a, b) => Math.abs(a - measured) - Math.abs(b - measured))[0];
  return snapRate(standard ?? measured);
}
