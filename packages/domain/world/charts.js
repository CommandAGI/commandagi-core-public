/**
 * Reading a table of numbers for charting (docs/formats.md "chart view"): pure folds from a plain file's rows
 * (`.csv` / `.tsv` / `.jsonl` / `.ndjson` / a `.json` array of objects) to what the chart editor draws. No DOM, no
 * storage. This module never repairs a row or invents a value: a cell that is not a number is a gap, never a zero.
 *
 *   readTable(path, text)            → { columns, rows: [{ column: value }] }   (numbers stay numbers, the rest text)
 *   readFrames(fields, bytes)        → the same, from a `frames` stream's data.bin (a simulation run's `streams/sim@<replica>/`):
 *                                      one row per recorded frame, one column per field its stream.json names
 *   numericColumns(table)            → the columns that hold numbers (at least 80% of the non-empty cells)
 *   seriesTable(table, { every })    → a statistics values file as one row a period, one column a series
 *   lines / tiles / bars / heat / parcoords / scatter   → the geometry-free model of one view
 */
import { parseDelimited, delimiterFor } from './table.js';

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
export const CHART_MODES = Object.freeze(['lines', 'tiles', 'bars', 'heat', 'parcoords', 'scatter']);
export const CHART_EXTENSIONS = Object.freeze(['.csv', '.tsv', '.jsonl', '.ndjson', '.bin']);
/** Fields of a frame too many to chart one by one (a grid's cells, a particle set's slots, a detector's bins, each neuron). */
const BULK = /^(grid|part|opt)\.|^sys\.[^.]+\.(v|spike)\.\d+$/;
export const MAX_ROWS = 200000;
const cell = v => typeof v === 'string' && NUMBER.test(v.trim()) ? Number(v) : v === '' || v === undefined ? null : v;

/** Flatten one level of nesting: { values: { loss: 1 } } → { 'values.loss': 1 }. Arrays and deeper objects are text. */
function flat(o) {
    const out = {};
    for (const [k, v] of Object.entries(o ?? {})) {
        if (v && typeof v === 'object' && !Array.isArray(v))
            for (const [k2, v2] of Object.entries(v))
                out[`${k}.${k2}`] = typeof v2 === 'object' ? JSON.stringify(v2) : v2;
        else
            out[k] = Array.isArray(v) ? JSON.stringify(v) : v;
    }
    return out;
}
/** Parse a table file by its name. Throws one sentence. Reports bad JSONL lines in `problems` and does not repair them. */
export function readTable(path, text) {
    const name = String(path).toLowerCase(), problems = [];
    let rows;
    if (/\.(csv|tsv)$/.test(name)) {
        const raw = parseDelimited(text, delimiterFor(name)).rows.filter(r => r.some(c => c !== ''));
        if (!raw.length)
            return { columns: [], rows: [], problems };
        const head = raw[0].map((c, i) => c.trim() || `column ${i + 1}`);
        rows = raw.slice(1).map(r => Object.fromEntries(head.map((c, i) => [c, cell(r[i])])));
        return finish(head, rows, problems);
    }
    if (/\.(jsonl|ndjson)$/.test(name)) {
        rows = [];
        text.split('\n').forEach((line, i) => {
            if (!line.trim())
                return;
            try {
                const v = JSON.parse(line);
                if (!v || typeof v !== 'object' || Array.isArray(v))
                    throw Error('not an object');
                rows.push(flat(v));
            }
            catch (e) {
                problems.push({ line: i + 1, message: e.message });
            }
        });
    }
    else if (name.endsWith('.json')) {
        let v;
        try {
            v = JSON.parse(text);
        }
        catch (e) {
            throw Error(`not JSON (${e.message})`);
        }
        if (!Array.isArray(v) || v.some(r => !r || typeof r !== 'object' || Array.isArray(r)))
            throw Error('a .json table is a list of objects');
        rows = v.map(flat);
    }
    else
        throw Error(`cannot chart ${path}: a table is .csv, .tsv, .jsonl or a .json list of objects`);
    const columns = [];
    for (const r of rows)
        for (const k of Object.keys(r))
            if (!columns.includes(k))
                columns.push(k);
    return finish(columns, rows, problems);
}
/**
 * A `frames` stream as a table: `fields` from its stream.json (`encoding.fields`, f64 little-endian), `bytes` its
 * data.bin. It leaves out a frame that is not yet whole at the end (the file grows while it records). NaN (a forecast
 * before the first step) is a gap. Bulk fields (grid cells, particle slots, detector bins, single neurons) are not columns.
 */
export function readFrames(fields, data) {
    if (!Array.isArray(fields) || !fields.length)
        throw Error('a frames stream names its fields (stream.json encoding.fields)');
    const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
    const keep = fields.map((f, i) => [f, i]).filter(([f]) => !BULK.test(f)), size = fields.length * 8, count = Math.floor(bytes.byteLength / size);
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * size), rows = [];
    for (let r = Math.max(0, count - MAX_ROWS); r < count; r++) {
        const row = {};
        for (const [f, i] of keep) {
            const v = view.getFloat64(r * size + i * 8, true);
            row[f] = Number.isFinite(v) ? v : null;
        }
        rows.push(row);
    }
    return { columns: keep.map(([f]) => f), rows, problems: [] };
}
function finish(columns, rows, problems) {
    if (rows.length > MAX_ROWS)
        rows = rows.slice(-MAX_ROWS);
    return { columns, rows, problems };
}
const finite = v => typeof v === 'number' && Number.isFinite(v);
export function numericColumns(table) {
    return table.columns.filter(c => {
        let nums = 0, other = 0;
        for (const r of table.rows) {
            const v = r[c];
            if (v === null || v === undefined || v === '')
                continue;
            if (finite(v))
                nums++;
            else
                other++;
        }
        return nums > 0 && nums >= 4 * other;
    });
}
const X_NAMES = ['step', 'steps', 'iter', 'iteration', 'epoch', 't', 'time', 'timestamp', 'x', 'day', 'hour', 'n'];
/** The column a line chart runs along unless told: a step/time column when there is one, else the first number column. */
export function defaultX(table) {
    const nums = numericColumns(table);
    return namedX(table) ?? nums[0] ?? null;
}
/** A step or time column by its name (`step`, `t`, `epoch` …), else null: only such a column is an axis, not a value. */
export function namedX(table) {
    const nums = numericColumns(table);
    return X_NAMES.map(n => nums.find(c => c.toLowerCase() === n)).find(Boolean) ?? null;
}
/** The name column of a table (the first column that is not numeric), or null. */
export function labelColumn(table) {
    const nums = new Set(numericColumns(table));
    return table.columns.find(c => !nums.has(c)) ?? null;
}
/** Keep at most `max` points, always the first and last, evenly between (min/max envelope per bucket, so a spike survives). */
export function downsample(points, max = 1200) {
    if (points.length <= max)
        return points;
    const size = Math.ceil(points.length / (max / 2)), out = [points[0]];
    for (let i = 1; i < points.length - 1; i += size) {
        const chunk = points.slice(i, Math.min(i + size, points.length - 1));
        if (!chunk.length)
            break;
        let lo = chunk[0], hi = chunk[0];
        for (const p of chunk) {
            if (p[1] < lo[1])
                lo = p;
            if (p[1] > hi[1])
                hi = p;
        }
        out.push(...(lo[0] <= hi[0] ? [lo, hi] : [hi, lo]).filter((p, j, a) => j === 0 || p !== a[0]));
    }
    out.push(points.at(-1));
    return out;
}
/** Moving average over `window` points (window 1 = as is). A gap ends the average; the average never bridges a gap. */
export function smooth(points, window) {
    if (!(window > 1))
        return points;
    return points.map(([x], i) => { const from = Math.max(0, i - window + 1), s = points.slice(from, i + 1); return [x, s.reduce((a, p) => a + p[1], 0) / s.length]; });
}
/**
 * Lines: one series per y column over the x column. → { x, series: [{ label, axis: 1 | 2, points: [[x, y]] }],
 * skipped: [names] }. `y` defaults to every other number column; `y2` names columns read against a second (right)
 * axis. At most 6 series. Rows where x or y is not a number are gaps (left out). `range: [lo, hi]` keeps the x between
 * them (a zoom) and the point just outside each end, so a line reaches the edge; it is applied before the points are
 * thinned to `max`, so a zoom shows the detail the whole range thins out.
 */
export function lines(table, { x = null, y = null, y2 = null, last = null, smoothing = 1, max = 1200, range = null } = {}) {
    const nums = numericColumns(table), xc = x ?? defaultX(table);
    const right = (y2 ?? []).filter(c => table.columns.includes(c) && c !== xc);
    const cols = [...(y ?? nums.filter(c => c !== xc)).filter(c => table.columns.includes(c) && !right.includes(c)).map(label => ({ label, axis: 1 })), ...right.map(label => ({ label, axis: 2 }))];
    const rows = last ? table.rows.slice(-last) : table.rows;
    const [lo, hi] = Array.isArray(range) && finite(range[0]) && finite(range[1]) ? [Math.min(range[0], range[1]), Math.max(range[0], range[1])] : [-Infinity, Infinity];
    const within = points => points.filter((p, i) => (p[0] >= lo && p[0] <= hi) || points[i + 1]?.[0] >= lo && p[0] < lo || points[i - 1]?.[0] <= hi && p[0] > hi);
    const series = cols.slice(0, 6).map(({ label, axis }) => ({ label, axis, points: downsample(within(smooth(rows.map((r, i) => [xc ? r[xc] : i, r[label]]).filter(p => finite(p[0]) && finite(p[1])), smoothing)), max) }));
    return { x: xc, series: series.filter(s => s.points.length), skipped: cols.slice(6).map(c => c.label) };
}
/**
 * Tiles: the latest value of each number column, the change from the row before, and a sparkline of the last 60 rows.
 * `x` names the sparkline's x column (null: the row's number); `sparkX` is each spark value's x.
 */
export function tiles(table, { y = null, spark = 60 } = {}) {
    const cols = (y ?? numericColumns(table)).filter(c => table.columns.includes(c)), xc = namedX(table);
    return cols.filter(c => c !== xc || y).map(label => {
        const at = table.rows.flatMap((r, i) => finite(r[label]) ? [i] : []), seen = at.map(i => table.rows[i]);
        const now = seen.at(-1)?.[label] ?? null, before = seen.at(-2)?.[label] ?? null;
        const last = seen.slice(-spark), lastAt = at.slice(-spark);
        return { label, x: xc, value: now, previous: before, change: now !== null && before !== null ? now - before : null, spark: last.map(r => r[label]), sparkX: last.map((r, j) => xc && finite(r[xc]) ? r[xc] : lastAt[j] + 1) };
    });
}
/** Bars: the last row's value of each number column, or (with `by`) the mean per group of a text column. */
export function bars(table, { y = null, by = null } = {}) {
    const nums = numericColumns(table), cols = (y ?? nums).filter(c => table.columns.includes(c));
    if (by && table.columns.includes(by)) {
        const groups = new Map();
        for (const r of table.rows)
            (groups.get(String(r[by])) ?? groups.set(String(r[by]), []).get(String(r[by]))).push(r);
        const c = cols[0];
        return { label: c, bars: [...groups].map(([name, rs]) => { const v = rs.map(r => r[c]).filter(finite); return { name, value: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }; }) };
    }
    const row = table.rows.at(-1) ?? {};
    return { label: 'latest', bars: cols.map(name => ({ name, value: finite(row[name]) ? row[name] : null })) };
}
/** Heat: rows named by the label column, columns the number columns; cells are the values, with the range for colour. */
export function heat(table, { y = null, label = null } = {}) {
    const lc = label ?? labelColumn(table), cols = (y ?? numericColumns(table)).filter(c => table.columns.includes(c) && c !== lc);
    const cells = table.rows.map(r => cols.map(c => finite(r[c]) ? r[c] : null)), all = cells.flat().filter(v => v !== null);
    return { rowLabels: table.rows.map((r, i) => lc ? String(r[lc] ?? '') : String(i + 1)), colLabels: cols, cells, min: all.length ? Math.min(...all) : 0, max: all.length ? Math.max(...all) : 1 };
}
/**
 * Parallel coordinates: one line per row across the number columns, each axis scaled to its own range; `color` names
 * the column that decides the best row (highest, or lowest with `lower`). → { axes, rows: [{ at: [0..1|null], raw, best }] }.
 */
export function parcoords(table, { y = null, color = null, lower = false } = {}) {
    const cols = (y ?? numericColumns(table)).filter(c => table.columns.includes(c)), axes = cols.map(name => {
        const v = table.rows.map(r => r[name]).filter(finite);
        return { name, min: v.length ? Math.min(...v) : 0, max: v.length ? Math.max(...v) : 1 };
    });
    const rows = table.rows.map(r => ({ raw: cols.map(c => r[c]), at: axes.map(a => finite(r[a.name]) ? (a.max === a.min ? .5 : (r[a.name] - a.min) / (a.max - a.min)) : null), best: false }));
    const c = color && cols.includes(color) ? cols.indexOf(color) : -1;
    if (c >= 0) {
        const ok = rows.filter(r => finite(r.raw[c]));
        const best = ok.reduce((b, r) => !b || (lower ? r.raw[c] < b.raw[c] : r.raw[c] > b.raw[c]) ? r : b, null);
        if (best)
            best.best = true;
    }
    return { axes, rows, color: c >= 0 ? cols[c] : null };
}
/** Scatter: x against y, optionally coloured by a number column (`c` normalised 0..1, `value` the column's own number). */
export function scatter(table, { x = null, y = null, color = null } = {}) {
    const nums = numericColumns(table), xc = x ?? nums[0] ?? null, yc = y ?? nums.find(c => c !== xc) ?? null;
    const pts = table.rows.map(r => ({ x: r[xc], y: r[yc], c: color ? r[color] : null })).filter(p => finite(p.x) && finite(p.y));
    const cs = pts.map(p => p.c).filter(finite), lo = cs.length ? Math.min(...cs) : 0, hi = cs.length ? Math.max(...cs) : 1;
    return { x: xc, y: yc, color, points: pts.map(p => ({ x: p.x, y: p.y, c: finite(p.c) ? (hi === lo ? .5 : (p.c - lo) / (hi - lo)) : null, value: finite(p.c) ? p.c : null })) };
}
/** Whether a table is a statistics values file (docs/statistics.md § the values file): it names a series, a subject, a period and a value. */
export const isValuesTable = table => ['series', 'subject', 'valid_from', 'value'].every(c => table.columns.includes(c));
/**
 * A statistics values file, or several of one shape read as one table, as a table of its periods (docs/formats.md §
 * chart view, `series`): one row a period (`every` `day`, the row's `valid_from`, or `month`, its first seven
 * characters), its first column `period` (text, so the heat and the bars name a row by it), then one column a series.
 * When the table holds more than one subject, a column is `<series> · <subject>`, so two subjects are never added up.
 * A revision is a later row for the same series, subject and day: the last row in the file wins, as the file only
 * grows. A month is the sum of its days' values (a flow or a count; a level is read by day). A value that is not a
 * number is a gap. `ratios` adds `{ <column>: [a, b] }`, a ÷ b in each period, a gap where either is a gap or b is 0.
 * → { columns, rows, problems }, the shape readTable gives.
 */
export function seriesTable(table, { every = 'day', ratios = {} } = {}) {
    if (!isValuesTable(table))
        throw Error('a series view reads a statistics values file: its columns are series, subject, valid_from and value');
    const latest = new Map();
    for (const r of table.rows) {
        const day = String(r.valid_from ?? '');
        if (!/^\d{4}-\d{2}-\d{2}/.test(day))
            continue;
        latest.set(`${r.series}\u0000${r.subject}\u0000${day.slice(0, 10)}`, r);
    }
    const subjects = new Set([...latest.values()].map(r => String(r.subject)));
    const name = r => subjects.size > 1 ? `${r.series} · ${r.subject}` : String(r.series);
    const periods = new Map(), names = [];
    for (const r of latest.values()) {
        const period = every === 'month' ? String(r.valid_from).slice(0, 7) : String(r.valid_from).slice(0, 10), col = name(r);
        if (!names.includes(col))
            names.push(col);
        const row = periods.get(period) ?? periods.set(period, { period }).get(period);
        if (finite(r.value))
            row[col] = (finite(row[col]) ? row[col] : 0) + r.value;
        else if (!(col in row))
            row[col] = null;
    }
    const rows = [...periods.values()].sort((a, b) => a.period < b.period ? -1 : 1);
    for (const [col, [a, b]] of Object.entries(ratios ?? {})) {
        names.push(col);
        for (const r of rows)
            r[col] = finite(r[a]) && finite(r[b]) && r[b] !== 0 ? r[a] / r[b] : null;
    }
    for (const r of rows)
        for (const c of names)
            if (!(c in r))
                r[c] = null;
    return { columns: ['period', ...names], rows, problems: table.problems ?? [] };
}
/** A number for a label: three significant digits, no exponent for ordinary sizes. */
export function fmt(v) {
    if (!finite(v))
        return '–';
    const a = Math.abs(v);
    if (a === 0)
        return '0';
    if (a >= 1e6 || a < 1e-3)
        return v.toExponential(2).replace('e+', 'e');
    if (a >= 1000)
        return String(Math.round(v));
    if (a >= 100)
        return v.toFixed(1).replace(/\.0$/, '');
    if (a >= 10)
        return v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}
