/**
 * The weekly economy brief's arithmetic (docs/statistics.md § the weekly economy brief): which rows a week appended and
 * which moves are large, by dates, counts and a z-score; never by words. What matters is the agent's judgement; this file
 * only lists the candidates and checks that every claim of the brief points at a real row. Pure: the caller reads files.
 */
import { csvObjects } from './statistics.js';
import { isoWeekOf } from './capital.js';

export const BRIEF_DIR = 'records/briefs/economy';
export const briefPathOf = (day, { visibility = 'public' } = {}) => `${BRIEF_DIR}${visibility === 'private' ? '/private' : ''}/${isoWeekOf(day)}.md`;
/** A move is large past this many standard deviations of the series' own last `HISTORY` changes. */
export const Z_LARGE = 2;
export const HISTORY = 24;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** The ISO week of `day`: its label and its Monday and Sunday. */
export function weekOf(day) {
    if (!DAY.test(day)) throw new Error(`economy brief: a day is YYYY-MM-DD, not ${JSON.stringify(day)}`);
    const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    const first = addDays(day, -dow);
    return { week: isoWeekOf(day), first, last: addDays(first, 6) };
}

const inWeek = (day, w) => DAY.test(String(day).slice(0, 10)) && String(day).slice(0, 10) >= w.first && String(day).slice(0, 10) <= w.last;
/** The day a values row reached the Drive's readers: when it was published, else when it was observed. */
const appendedDay = r => String(r.published_at || r.observed_at).slice(0, 10);
const sd = xs => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };

/**
 * One values file (a series; every subject it covers): the rows the week appended, and the large moves among them.
 * A move compares a new value with the value of the period before (the same subject and dimensions, latest vintage).
 * `z` is the change over the standard deviation of the last 24 changes before it; no move is named with fewer than 6.
 */
export function valueWeek(text, w, { z: zLarge = Z_LARGE } = {}) {
    const rows = csvObjects(text).filter(r => r.value !== '' && r.value !== undefined);
    const bySeries = new Map();
    for (const r of rows) {
        const k = `${r.subject}|${r.dimensions}`;
        bySeries.set(k, [...(bySeries.get(k) ?? []), r]);
    }
    const appended = rows.filter(r => inWeek(appendedDay(r), w));
    const moves = [];
    for (const list of bySeries.values()) {
        const latest = new Map();
        for (const r of list) { const held = latest.get(r.period); if (!held || r.vintage >= held.vintage) latest.set(r.period, r); }
        const periods = [...latest.values()].sort((a, b) => (a.valid_from || a.period).localeCompare(b.valid_from || b.period));
        const changes = periods.map((r, i) => (i ? Number(r.value) - Number(periods[i - 1].value) : NaN));
        periods.forEach((r, i) => {
            if (!i || !inWeek(appendedDay(r), w) || !Number.isFinite(changes[i])) return;
            const before = changes.slice(Math.max(1, i - HISTORY), i);
            const spread = before.length >= 6 ? sd(before) : null;
            const z = spread ? changes[i] / spread : null;
            if (z !== null && Math.abs(z) > zLarge) moves.push({ subject: r.subject, period: r.period, value: Number(r.value), previous: Number(periods[i - 1].value), previousPeriod: periods[i - 1].period, change: changes[i], z: Math.round(z * 100) / 100, unit: r.unit, source: r.source, key: { subject: r.subject, period: r.period } });
        });
    }
    return { rows: appended.length, moves };
}

/** A relations file: the edges first recorded in the week (`observed_at`) and the edges whose `valid_to` falls in it. */
export function relationWeek(text, w) {
    const rows = csvObjects(text);
    const key = r => ({ subject: r.subject, object: r.object, valid_from: r.valid_from });
    return {
        rows: rows.length,
        opened: rows.filter(r => inWeek(r.observed_at, w) && !r.valid_to).map(r => ({ ...key(r), kind: r.kind, source: r.source, key: key(r) })),
        closed: rows.filter(r => r.valid_to && inWeek(r.valid_to, w)).map(r => ({ ...key(r), valid_to: r.valid_to, kind: r.kind, source: r.source, key: key(r) })),
    };
}

/** A flows file: the rows first recorded in the week. */
export function flowWeek(text, w) {
    const rows = csvObjects(text);
    const key = r => ({ from: r.from, to: r.to, metric: r.metric, period: r.period, reporter: r.reporter });
    return { rows: rows.length, added: rows.filter(r => inWeek(r.observed_at, w)).map(r => ({ ...key(r), quantity: Number(r.quantity), unit: r.unit, source: r.source, key: key(r) })) };
}

/** A world-events day file's events whose day (`at`) is in the week; the key is the event's own. */
export function eventWeek(file, w) {
    return (file?.records ?? []).filter(e => inWeek(e.at, w)).map(e => ({ key: e.key, at: e.at, title: e.title, domain: e.data?.domain, kind: e.data?.kind, status: e.data?.status, confidence: e.data?.confidence, series: e.data?.series ?? [], source: e.sources?.[0]?.url ?? null }));
}

/** The keeper log's lines of the week, summed by job (`counts.added`): what the keepers wrote. */
export function keeperWeek(jsonl, w) {
    const jobs = {};
    for (const l of String(jsonl ?? '').split('\n').filter(Boolean)) {
        const line = JSON.parse(l);
        if (!inWeek(line.at, w)) continue;
        const j = (jobs[line.job] ??= { runs: 0, failed: 0, added: 0 });
        j.runs += 1; if (line.exit !== 0) j.failed += 1; j.added += Number(line.counts?.added ?? 0);
    }
    return jobs;
}

/**
 * A brief's citations. A claim is a bullet line; it holds a record link `[record](<file>#<key>)` and a source link
 * `[source](http…)`. A key is `field=value` pairs joined by `&` (a row of a csv with those columns), or an event's key
 * (a json day file of the world events), as written in the link. `resolve(file, key)` says whether the row exists. Returns the problems, by line.
 */
export function citationProblems(markdown, resolve) {
    const problems = [];
    String(markdown).split('\n').forEach((line, i) => {
        if (!/^\s*-\s/.test(line)) return;
        const links = [...line.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)].map(m => m[2]);
        const sources = links.filter(t => /^https?:\/\//.test(t));
        const records = links.filter(t => !/^https?:\/\//.test(t));
        const at = `line ${i + 1}`;
        if (!records.length) problems.push(`${at}: a claim cites no record`);
        if (!sources.length) problems.push(`${at}: a claim cites no source URL`);
        for (const target of records) {
            const [file, key = ''] = target.split('#');
            if (!key) problems.push(`${at}: ${file} has no key`);
            else if (!resolve(file, key)) problems.push(`${at}: no row ${key} in ${file}`);
        }
    });
    return problems;
}

/** Does a csv's text hold a row whose columns equal the `field=value&…` pairs of `key`? */
export function csvHasRow(text, key) {
    const want = [...new URLSearchParams(key)];
    if (!want.length) return false;
    return csvObjects(text).some(r => want.every(([c, v]) => String(r[c] ?? '') === v));
}
