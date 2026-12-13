/* The Matrix's captured places as graph nodes (docs/formats.md § graphs, "captured places"; docs/worlds-and-runs.md
   § the Matrix's captured places). Pure: no DOM, no network, no fs. The caller lists and reads the files.

   The `captures` source of a `.graph.json`, `{ "from": "captures", "path": "<a folder of captures>" }` (relative to the
   graph file's folder), reads each `<capture>/capture.json` under that folder and gives:

     place:<id>      a place: the `place` a capture names ({ id, name }), or the capture alone when it names none. Its
                     `data` is its georeference (the first capture's ENU origin: latDeg, lonDeg, heightM) and its
                     captures' count; its `history` is one observation a capture, at the time its photos were taken
                     (`provenance.shot.from`, else the day `provenance.captured`), the capture's id and numbers its values.
     capture:<id>    a capture: its file, its provenance (source, licence, credit, devices, the photos' times) and its
                     numbers (splats a level, tiles, the georeference's residuals). `capture-of` → its place.
     matched-to      capture B → capture A, from a match run's evidence (`<B>/runs/<run>/evidence/match.json`, written by
                     scripts/workbench/matrix-match.mjs): the motion that aligned B onto A and the match cost (splats.js
                     matchSplats). The newest run of a pair is the edge.

   A capture's splats are not read here: a node's history names its capture, and a reader of its tiles (the viewer, the
   match) reads them from the capture's folder. Nothing is called observed: a capture is `derived` (trained from
   photos), and its observation says so in `source.kind`. */
import { observation, mergeHistory } from './node-history.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v) => (typeof v === 'string' && v ? v : undefined);
const prune = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** `rel` resolved against the folder `dir`, or null when it climbs above the root. */
function join(dir, rel) {
    const segs = String(dir).split('/').filter(Boolean);
    for (const s of String(rel).split('/')) {
        if (s === '..') { if (!segs.length) return null; segs.pop(); }
        else if (s && s !== '.') segs.push(s);
    }
    return segs.join('/');
}
/** A path of the drive, written from the folder `base` (`../` where it climbs). */
function relativeFrom(base) {
    const from = String(base).split('/').filter(Boolean);
    return (p) => {
        const to = String(p).split('/').filter(Boolean);
        let i = 0;
        while (i < from.length && i < to.length && from[i] === to[i]) i++;
        return [...from.slice(i).map(() => '..'), ...to.slice(i)].join('/');
    };
}

/** What a graph keeps of one capture.json: its place, when it was taken, and its numbers. Null when it is not a capture. */
export function captureSummary(c) {
    if (!isObj(c) || !text(c.id) || !isObj(c.origin) || !Array.isArray(c.tiles)) return null;
    const p = isObj(c.provenance) ? c.provenance : {}, g = isObj(c.georeference) ? c.georeference : {};
    const levels = (c.levels ?? []).map((_, l) => c.tiles.reduce((s, t) => s + (num(t.counts?.[l]) ?? 0), 0));
    const place = isObj(c.place) && text(c.place.id) ? { id: c.place.id, name: text(c.place.name) ?? c.place.id } : { id: c.id, name: text(c.name) ?? c.id };
    const shot = isObj(p.shot) && text(p.shot.from) ? { from: p.shot.from, to: text(p.shot.to) ?? p.shot.from } : null;
    return {
        id: c.id, name: text(c.name) ?? c.id, place,
        at: shot?.from ?? text(p.captured)?.split('/')[0] ?? text(p.date),
        shot,
        origin: prune({ latDeg: num(c.origin.latDeg), lonDeg: num(c.origin.lonDeg), heightM: num(c.origin.heightM) }),
        splats: levels[0] ?? 0, levels, tiles: c.tiles.length, tileM: num(c.tileM),
        provenance: prune({ kind: text(p.kind), source: text(p.source), licence: text(p.licence), attribution: text(p.attribution), devices: Array.isArray(p.devices) ? p.devices.join(', ') : undefined, photos: num(p.photos), terms: text(p.terms), imagery: text(p.imagery) }),
        georeferenceRmsM: num(g.rmsM), wallsRmsM: num(g.walls?.rmsM), run: text(c.run),
    };
}

/**
 * The `captures` source: `{ "from": "captures", "path": "…/captures" }`.
 *   io  { graphPath, read(path) → text | null, list(folder) → every file under it at any depth (drive paths) }
 * → { nodes, edges, problems }, the resolved graph shape (./graphs.js).
 */
export async function capturesSource(spec = {}, { graphPath = '', read, list } = {}) {
    const base = String(graphPath).split('/').slice(0, -1).join('/');
    const at = typeof spec.path === 'string' ? join(base, spec.path.replace(/\/+$/, '')) : null;
    if (at === null) throw new Error('a captures source names a folder of captures inside the graph\'s drive: { "from": "captures", "path": "…/captures" }');
    const prefix = at ? `${at}/` : '';
    const files = (await list(at)).filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
    const captureFiles = files.filter((f) => /^[^/]+\/capture\.json$/.test(f)).sort();
    const matchFiles = files.filter((f) => /^[^/]+\/runs\/[^/]+\/evidence\/match\.json$/.test(f)).sort();
    const rel = relativeFrom(base), g = { nodes: [], edges: [], problems: [] };
    const places = new Map(), captures = new Map();
    for (const f of captureFiles) {
        let c;
        try { c = captureSummary(JSON.parse((await read(`${prefix}${f}`)) ?? 'null')); } catch (e) { g.problems.push({ path: rel(`${prefix}${f}`), error: e?.message ?? String(e) }); continue; }
        if (!c) { g.problems.push({ path: rel(`${prefix}${f}`), error: 'not a capture: it needs id, origin and tiles' }); continue; }
        captures.set(c.id, { ...c, file: `${prefix}${f}` });
        const p = places.get(c.place.id) ?? places.set(c.place.id, { ...c.place, captures: [] }).get(c.place.id);
        p.captures.push(c);
    }
    // A match: the newest run of each pair of captures (run ids sort by their start time).
    const matches = new Map();
    for (const f of matchFiles) {
        let m;
        try { m = JSON.parse((await read(`${prefix}${f}`)) ?? 'null'); } catch (e) { g.problems.push({ path: rel(`${prefix}${f}`), error: e?.message ?? String(e) }); continue; }
        if (!isObj(m) || !text(m.from) || !text(m.to)) { g.problems.push({ path: rel(`${prefix}${f}`), error: 'a match names the capture it moved (from) and the one it was matched to (to)' }); continue; }
        matches.set(`${m.from}\u0001${m.to}`, { m, file: `${prefix}${f}` });
    }
    for (const [id, p] of places) {
        const first = [...p.captures].sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
        const history = mergeHistory(p.captures.map((c) => {
            const match = [...matches.values()].find((x) => x.m.from === c.id && captures.has(x.m.to))?.m;
            return observation({
                at: c.at,
                values: prune({ capture: c.id, splats: c.splats, tiles: c.tiles, photos: c.provenance.photos, georeferenceRmsM: c.georeferenceRmsM, wallsRmsM: c.wallsRmsM,
                    matchedTo: text(match?.to), matchMedianM: num(match?.after?.medianM), matchedShare: num(match?.after?.matchedShare) }),
                source: prune({ kind: c.provenance.kind, source: c.provenance.source, licence: c.provenance.licence, attribution: c.provenance.attribution, devices: c.provenance.devices }),
                ref: rel(c.file),
            });
        }).filter(Boolean));
        g.nodes.push({ id: `place:${id}`, kind: 'place', label: p.name, data: { ...first.origin, captures: p.captures.length, first: history[0]?.at, last: history.at(-1)?.at }, history });
    }
    for (const c of captures.values()) {
        g.nodes.push({ id: `capture:${c.id}`, kind: 'capture', label: c.name, path: rel(c.file),
            data: prune({ place: c.place.id, at: c.at, shotFrom: c.shot?.from, shotTo: c.shot?.to, ...c.origin, splats: c.splats, levels: c.levels.join(' '), tiles: c.tiles, tileM: c.tileM, georeferenceRmsM: c.georeferenceRmsM, wallsRmsM: c.wallsRmsM, run: c.run, ...c.provenance }) });
        g.edges.push({ from: `capture:${c.id}`, to: `place:${c.place.id}`, kind: 'capture-of', data: { file: rel(c.file) } });
    }
    for (const { m, file } of matches.values()) {
        if (!captures.has(m.from) || !captures.has(m.to)) { g.problems.push({ path: rel(file), error: `a match of ${m.from} to ${m.to}: a capture it names is not in ${rel(at) || '.'}` }); continue; }
        g.edges.push({ from: `capture:${m.from}`, to: `capture:${m.to}`, kind: 'matched-to', label: `${num(m.after?.medianM) ?? '?'} m median`,
            data: prune({ file: rel(file), level: num(m.level), taken: typeof m.taken === "boolean" ? m.taken : undefined, dxM: num(m.motion?.dxM), dyM: num(m.motion?.dyM), dzM: num(m.motion?.dzM), yawDeg: num(m.motion?.yawDeg),
                beforeMedianM: num(m.before?.medianM), afterMedianM: num(m.after?.medianM), afterP90M: num(m.after?.p90M), matchedShare: num(m.after?.matchedShare), mutualShare: num(m.after?.mutualShare), colourDelta: num(m.after?.colourDelta), overlapCells: num(m.overlap?.cells) }) });
    }
    return g;
}
