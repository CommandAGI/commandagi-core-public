// Google Takeout's Location History: where the person was, as Google's Timeline kept it.
//   Location History/Semantic Location History/<year>/<year>_<MONTH>.json   timelineObjects: placeVisit (a stay at a
//     place, with its name, address and placeId) and activitySegment (a move from one point to another)
//   Location History/Records.json   locations: every raw fix the phone sent (latitudeE7, longitudeE7, accuracy, ...)
//   Timeline.json   the phone's own Timeline export since 2024 (Settings → Location → Timeline → Export): semanticSegments
//     (a `visit` with its top candidate place, an `activity` from one point to another, or a `timelinePath` of points),
//     rawSignals (each `position` the phone recorded) and userLocationProfile (frequent places, with no time). Points are
//     strings, "48.8583701°, 2.2944813°" (some exports write "geo:48.85,2.29"); times are ISO with their offset.
// Each stay is one event of kind 'place.visit', each move one of kind 'move', each fix one of kind 'location'; their
// payload holds lat and lon in degrees, as a photo's does. Times are the export's (ISO `timestamp`, or the older
// `timestampMs`). These are machine formats read by their documented fields; nothing is guessed: a fix with no time
// or no point is left out.
import { stableId } from '../events.ts';
import { type Importer, find, has, readJson, batcher, toMs } from './common.ts';

const SEMANTIC = /(^|\/)Semantic Location History\/\d{4}\/[^/]+\.json$/i;
const RECORDS = /(^|\/)(Location History( \(Timeline\))?|Standortverlauf)\/Records\.json$/i;
const TIMELINE = /(^|\/)Timeline\.json$/i;

const e7 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v / 1e7 : undefined);
const point = (o: any): { lat: number; lon: number } | undefined => {
  const lat = e7(o?.latitudeE7), lon = e7(o?.longitudeE7);
  return lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon) ? { lat, lon } : undefined;
};
/** a Timeline.json point: "48.8583701°, 2.2944813°" or "geo:48.8583701,2.2944813" */
const latLng = (v: unknown): { lat: number; lon: number } | undefined => {
  const m = typeof v === 'string' ? /^\s*(?:geo:)?(-?\d+(?:\.\d+)?)°?\s*,\s*(-?\d+(?:\.\d+)?)°?\s*$/.exec(v) : null;
  return m ? point({ latitudeE7: Math.round(Number(m[1]) * 1e7), longitudeE7: Math.round(Number(m[2]) * 1e7) }) : undefined;
};
const when = (ts: unknown, ms: unknown) => toMs(ts ?? ms);
const span = (d: any) => ({ start: when(d?.startTimestamp, d?.startTimestampMs), end: when(d?.endTimestamp, d?.endTimestampMs) });

export const location: Importer = {
  id: 'google-location',
  name: 'Google Location History',
  hint: 'takeout.google.com: pick Location History (Timeline); the zip holds Semantic Location History and Records.json. Since 2024, on the phone: Settings, Location, Timeline, Export Timeline data (Timeline.json).',
  detect: (entries) => (has(entries, SEMANTIC) || has(entries, RECORDS) || has(entries, TIMELINE) ? 0.9 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const months = find(E, SEMANTIC);
    for (const [i, f] of months.entries()) {
      const j = await readJson(ctx.archive, f.path).catch(() => null);
      for (const o of j?.timelineObjects ?? []) {
        const v = o?.placeVisit, s = o?.activitySegment;
        if (v) {
          const p = point(v.location) ?? point({ latitudeE7: v.centerLatE7, longitudeE7: v.centerLngE7 });
          const { start, end } = span(v.duration);
          if (!p || !Number.isFinite(start)) continue;
          const loc = v.location ?? {};
          b.add({
            id: stableId('google', 'visit', loc.placeId ?? `${p.lat},${p.lon}`, start), type: 'import.item', source: 'google', kind: 'place.visit',
            time: start, actor: 'me', title: loc.name || loc.address || undefined, text: [loc.name, loc.address].filter(Boolean).join('\n') || undefined,
            payload: { lat: p.lat, lon: p.lon, end: Number.isFinite(end) ? end : undefined, placeId: loc.placeId, address: loc.address, semanticType: loc.semanticType, confidence: v.placeConfidence },
          });
        } else if (s) {
          const from = point(s.startLocation), to = point(s.endLocation);
          const { start, end } = span(s.duration);
          if (!from || !Number.isFinite(start)) continue;
          b.add({
            id: stableId('google', 'move', start, end), type: 'import.item', source: 'google', kind: 'move', time: start, actor: 'me',
            title: s.activityType ? String(s.activityType).toLowerCase().replace(/_/g, ' ') : undefined,
            payload: { lat: from.lat, lon: from.lon, toLat: to?.lat, toLon: to?.lon, end: Number.isFinite(end) ? end : undefined, distance: typeof s.distance === 'number' ? s.distance : undefined, mode: s.activityType, confidence: s.confidence },
          });
        }
      }
      ctx.progress({ stage: 'timeline months', done: i + 1, total: months.length });
    }
    for (const f of find(E, RECORDS)) {
      const j = await readJson(ctx.archive, f.path);
      const fixes: any[] = j?.locations ?? [];
      fixes.forEach((l, i) => {
        const p = point(l), t = when(l?.timestamp, l?.timestampMs);
        if (!p || !Number.isFinite(t)) return;
        b.add({
          id: stableId('google', 'fix', t, l.latitudeE7, l.longitudeE7), type: 'import.item', source: 'google', kind: 'location', time: t, actor: 'me',
          payload: { lat: p.lat, lon: p.lon, accuracy: l.accuracy, altitude: l.altitude, source: l.source },
        });
        if (i % 20000 === 0) ctx.progress({ stage: 'location fixes', done: i, total: fixes.length });
      });
    }
    for (const f of find(E, TIMELINE)) {
      const j = await readJson(ctx.archive, f.path).catch(() => null);
      const segments: any[] = Array.isArray(j?.semanticSegments) ? j.semanticSegments : [];
      for (const [i, g] of segments.entries()) {
        const start = toMs(g?.startTime), end = toMs(g?.endTime);
        if (g?.visit) {
          const c = g.visit.topCandidate ?? {}, p = latLng(c.placeLocation?.latLng ?? c.placeLocation);
          if (!p || !Number.isFinite(start)) continue;
          b.add({
            id: stableId('google', 'visit', c.placeId ?? `${p.lat},${p.lon}`, start), type: 'import.item', source: 'google', kind: 'place.visit', time: start, actor: 'me',
            payload: { lat: p.lat, lon: p.lon, end: Number.isFinite(end) ? end : undefined, placeId: c.placeId, semanticType: c.semanticType, probability: typeof c.probability === 'number' ? c.probability : undefined },
          });
        } else if (g?.activity) {
          const a = g.activity, from = latLng(a.start?.latLng ?? a.start), to = latLng(a.end?.latLng ?? a.end), mode = a.topCandidate?.type;
          if (!from || !Number.isFinite(start)) continue;
          b.add({
            id: stableId('google', 'move', start, end), type: 'import.item', source: 'google', kind: 'move', time: start, actor: 'me',
            title: mode ? String(mode).toLowerCase().replace(/_/g, ' ') : undefined,
            payload: { lat: from.lat, lon: from.lon, toLat: to?.lat, toLon: to?.lon, end: Number.isFinite(end) ? end : undefined, distance: typeof a.distanceMeters === 'number' ? a.distanceMeters : undefined, mode, probability: typeof a.probability === 'number' ? a.probability : undefined },
          });
        } else if (Array.isArray(g?.timelinePath)) {
          for (const q of g.timelinePath) {
            const p = latLng(q?.point), t = toMs(q?.time);
            if (!p || !Number.isFinite(t)) continue;
            b.add({ id: stableId('google', 'fix', t, Math.round(p.lat * 1e7), Math.round(p.lon * 1e7)), type: 'import.item', source: 'google', kind: 'location', time: t, actor: 'me', payload: { lat: p.lat, lon: p.lon, source: 'timelinePath' } });
          }
        }
        if (i % 5000 === 0) ctx.progress({ stage: 'timeline segments', done: i, total: segments.length });
      }
      // A raw signal is a position, a Wi-Fi scan or an activity guess; only a position says where the phone was.
      for (const s of Array.isArray(j?.rawSignals) ? j.rawSignals : []) {
        const pos = s?.position, p = latLng(pos?.LatLng ?? pos?.latLng), t = toMs(pos?.timestamp);
        if (!p || !Number.isFinite(t)) continue;
        b.add({
          id: stableId('google', 'fix', t, Math.round(p.lat * 1e7), Math.round(p.lon * 1e7)), type: 'import.item', source: 'google', kind: 'location', time: t, actor: 'me',
          payload: { lat: p.lat, lon: p.lon, accuracy: pos.accuracyMeters, altitude: pos.altitudeMeters, source: pos.source },
        });
      }
      // userLocationProfile's frequent places carry no time, so they are no event: nothing is guessed.
    }
    return b.done();
  },
};
