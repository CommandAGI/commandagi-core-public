/**
 * Play (docs/matrix/together.md § the game): the pure rules of exploring the real world as a game. Nothing here reads a
 * file, a socket or a clock; the data comes in as rows of published tables, each row with its source.
 *
 *   wonders(rows, rule)               the wonders a published rule chooses from a table: its top `top` rows by one
 *                                     column (parks by their visits, universities by their R&D), each with its rank
 *   inArea(at, geometry)              whether a place is inside a GeoJSON Polygon or MultiPolygon
 *   foundAt(at, wonders)              the wonders a walker stands at now: inside its area, or within its reach of its point
 *   questProgress(quest, found)       how far a quest is: its steps done, and whether it is complete
 *   seasonOf(events, opts)            a season's challenges from the world's events: the most salient events with a
 *                                     place, each a challenge to stand where it happened
 *   levelOf(xp), xpOf(found)          a profile's level and its points
 *   leaderboard(rows)                 ranks by points, ties sharing a rank
 *
 * Fun first, honest data always: a wonder is only what its rule chose from its table, a discovery only a walker
 * standing inside the real boundary (or within the stated reach of a stated point), and every wonder carries its
 * source, so a player can check it.
 */

import { parseDelimited } from './table.js';

const fin = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const num = v => fin(typeof v === 'string' ? Number(v.replace(/,/g, '')) : v);

/**
 * The wonders a rule chooses: `rule` { id, title, by (the column ranked, larger first), top, kind, reach? } over
 * `rows` (objects, every value as its table gives it). Rows without a number in `by` are left out. Ties keep the
 * table's order. → [{ id: `<rule>:<row id>`, rule, rank, value, row }].
 */
export function wonders(rows, rule) {
    const ranked = rows.map((row, i) => ({ row, i, value: num(row[rule.by]) })).filter(r => r.value !== null);
    ranked.sort((a, b) => b.value - a.value || a.i - b.i);
    return ranked.slice(0, rule.top).map((r, k) => ({ id: `${rule.id}:${r.row.id}`, rule: rule.id, kind: rule.kind, rank: k + 1, value: r.value, row: r.row }));
}

/** Whether [lat, lon] is inside a ring of [lon, lat] (ray casting; a point on an edge may fall either way). */
function inRing(lat, lon, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Whether [lat, lon] is inside a GeoJSON Polygon or MultiPolygon: in an outer ring and in none of its holes. */
export function inArea(at, geometry) {
    if (!geometry) return false;
    const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    return polys.some(([outer, ...holes]) => outer && inRing(at[0], at[1], outer) && !holes.some(h => inRing(at[0], at[1], h)));
}

const R = 6371008.8;
function metres(a, b) {
    const p1 = a[0] * Math.PI / 180, p2 = b[0] * Math.PI / 180, dl = (b[1] - a[1]) * Math.PI / 180;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The wonders found at a place [lat, lon]: each wonder has an `area` (GeoJSON geometry) or a `point` [lat, lon] and a
 * `reach` (m). → their ids.
 */
export function foundAt(at, list) {
    const out = [];
    for (const w of list) {
        if (w.area ? inArea(at, w.area) : w.point && metres(at, w.point) <= (w.reach ?? 0)) out.push(w.id);
    }
    return out;
}

/**
 * A quest: { id, title, steps: [{ wonder } | { any: [wonder ids], count }] }. `found`: the set of wonder ids the
 * player has found. → { done: steps done, of: steps, complete }.
 */
export function questProgress(quest, found) {
    const has = id => found.has(id);
    let done = 0;
    for (const s of quest.steps) {
        if (s.wonder ? has(s.wonder) : (s.any ?? []).filter(has).length >= (s.count ?? 1)) done++;
    }
    return { done, of: quest.steps.length, complete: done === quest.steps.length };
}

/**
 * A season's challenges from world events (docs/world-events.md: { key, title, salience, places: [{ label, at? }] }):
 * the `top` most salient events with a placed place, each a wonder to stand within `reach` m of the place's label point
 * (a country's or a region's point, not the event's own site: the challenge says so).
 */
export function seasonOf(events, { id, top = 12, reach = 25000 } = {}) {
    const placed = events.map(e => ({ e, p: (e.places ?? []).find(p => Array.isArray(p.at) && fin(p.at[0]) !== null && fin(p.at[1]) !== null) })).filter(x => x.p);
    placed.sort((a, b) => (b.e.salience ?? 0) - (a.e.salience ?? 0));
    return placed.slice(0, top).map(({ e, p }, k) => ({ id: `${id}:${e.key}`, rule: id, kind: 'event', rank: k + 1, top, title: e.title, place: p.label, point: [p.at[0], p.at[1]], reach, sources: (e.sources ?? []).map(s => s.url ?? s).filter(s => typeof s === 'string').slice(0, 3) }));
}

/** Points for what was found: a wonder of rank r in its rule is worth 10 + (top − r + 1) × 5, so the first is worth most. */
export function xpOf(foundWonders) {
    let xp = 0;
    for (const w of foundWonders) xp += 10 + Math.max(0, (w.top ?? w.rank) - w.rank + 1) * 5;
    return xp;
}

/** A level from points: level n needs 50·n·(n−1) points (0, 100, 300, 600 …). → { level, xp, next }. */
export function levelOf(xp) {
    let level = 1;
    while (50 * (level + 1) * level <= xp) level++;
    return { level, xp, next: 50 * (level + 1) * level };
}

/** Ranks by points (larger first); equal points share a rank and the next rank skips (1, 2, 2, 4). */
export function leaderboard(rows) {
    const sorted = [...rows].sort((a, b) => b.xp - a.xp || String(a.name).localeCompare(String(b.name)));
    let rank = 0, last = null;
    return sorted.map((r, i) => {
        if (r.xp !== last) { rank = i + 1; last = r.xp; }
        return { ...r, rank };
    });
}

/** A CSV's rows as objects (the header names the fields). */
export function csvRows(text) {
    const [head, ...body] = (text ? parseDelimited(text, ',').rows : []).filter(r => r.some(c => c !== ''));
    return head ? body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) : [];
}

/**
 * A quest's steps from its row (`steps`: `|` between steps; a step is a wonder id `<rule>:<row id>`, or
 * `any:<count>:<rule>:*`, any `count` wonders of the rule). Unknown wonders are problems, never dropped silently.
 */
export function questOf(row, known) {
    const steps = [], problems = [];
    for (const s of String(row.steps ?? '').split('|').map(x => x.trim()).filter(Boolean)) {
        const any = /^any:(\d+):([\w-]+):\*$/.exec(s);
        if (any) {
            const of = [...known].filter(id => id.startsWith(`${any[2]}:`));
            if (of.length < +any[1]) problems.push(`${row.id}: ${s} asks more than the rule has`);
            steps.push({ any: of, count: +any[1] });
        } else if (known.has(s)) steps.push({ wonder: s });
        else problems.push(`${row.id}: no wonder ${s}`);
    }
    return { quest: { id: row.id, title: row.title, says: row.says, steps }, problems };
}

/**
 * The whole catalog of a play folder (cloud://home/user-commandagi/global/matrix/play/): `read(name)` → the file's
 * text. Each rule's table ranked by its column; a park's area from the boundaries file by its unit id, a university's
 * point from its row. → { rules, wonders, quests, problems }.
 */
export async function playCatalog(read) {
    const rules = csvRows(await read('rules.csv')).map(r => ({ id: r.id, title: r.title, table: r.table, by: r.by, top: +r.top, kind: r.kind, where: r.where, reach: r.reach_m ? +r.reach_m : null, says: r.says }));
    const all = [], problems = [];
    for (const rule of rules) {
        const rows = csvRows(await read(rule.table));
        const areas = rule.where && rule.where !== 'point' ? new Map(JSON.parse(await read(rule.where)).features.map(f => [f.properties.unit, f.geometry])) : null;
        for (const w of wonders(rows, rule)) {
            const area = areas?.get(w.row.id) ?? null;
            const point = !areas && fin(+w.row.lat) !== null && fin(+w.row.lon) !== null ? [+w.row.lat, +w.row.lon] : null;
            if (!area && !point) { problems.push(`${w.id}: no boundary or point`); continue; }
            all.push({ id: w.id, rule: rule.id, kind: rule.kind, rank: w.rank, top: rule.top, value: w.value, by: rule.by, name: w.row.name, year: w.row.year, source: w.row.source, ...(area ? { area } : { point, reach: rule.reach }) });
        }
    }
    const known = new Set(all.map(w => w.id)), quests = [];
    for (const row of csvRows(await read('quests.csv'))) {
        const q = questOf(row, known);
        quests.push(q.quest);
        problems.push(...q.problems);
    }
    return { rules, wonders: all, quests, problems };
}
