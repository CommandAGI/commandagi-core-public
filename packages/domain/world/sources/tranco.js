import { bodyOf, clockOf, json } from './text.js';

/**
 * The Tranco list (docs/sources.md § tranco): a research top-sites ranking that Tranco makes each day from five
 * providers' lists (Chrome UX Report, Farsight, Majestic, Cloudflare Radar, Cisco Umbrella), keyless. A read asks for
 * the latest daily list's metadata, then (`more`) its top `top` domains as CSV. One `attention.ranking` record a list,
 * key `tranco:<list id>`: a new day's list is a new record, the same list read again is dropped. `at` is when Tranco
 * made the list; `day` the last day of the 30 its providers' lists cover.
 */
const API = 'https://tranco-list.eu';
const LIST_ID = /^[A-Z0-9]{3,8}$/;
const DEFAULT_TOP = 500;

const topOf = ({ top } = {}) => {
    const n = top ?? DEFAULT_TOP;
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new Error(`tranco: top is a whole number from 1 to 500, not ${JSON.stringify(top)}`);
    return n;
};

function metadata(response) {
    const meta = json(response);
    if (!LIST_ID.test(meta?.list_id ?? '')) throw new Error('tranco: the answer names no list');
    if (meta.available === false || meta.failed) throw new Error(`tranco: list ${meta.list_id} is not available`);
    return meta;
}

export default {
    id: 'tranco',
    describe: 'The Tranco top-sites list of the day (keyless): its top domains in order',
    terms: 'tranco',
    classes: ['attention.ranking'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { top: 'number?' },
    requests(params) {
        topOf(params);
        return [{ url: `${API}/api/lists/date/latest` }];
    },
    more(params, responses) {
        if (responses.length !== 1) return [];
        return [{ url: `${API}/download/${metadata(responses[0]).list_id}/${topOf(params)}` }];
    },
    parse(params, responses) {
        const meta = metadata(responses[0]);
        if (!responses[1]) throw new Error('tranco: the list was not read');
        const items = [];
        for (const line of bodyOf(responses[1]).split(/\r?\n/)) {
            if (!line.trim()) continue;
            const m = /^(\d+),([a-z0-9.-]+\.[a-z0-9-]+)$/i.exec(line.trim());
            if (!m) throw new Error(`tranco: a row is not "<rank>,<domain>": ${line.slice(0, 80)}`);
            items.push({ rank: Number(m[1]), id: m[2].toLowerCase() });
        }
        if (!items.length) throw new Error('tranco: the list is empty');
        // Tranco writes its creation time in UTC without a zone.
        const c = String(meta.created_on ?? '');
        const created = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(c) ? c : `${c}Z`);
        if (!Number.isFinite(created)) throw new Error('tranco: the list has no creation time');
        const at = new Date(created).toISOString();
        const day = /^\d{4}-\d{2}-\d{2}$/.test(meta.configuration?.endDate ?? '') ? meta.configuration.endDate : null;
        return [{
            key: `tranco:${meta.list_id}`,
            class: 'attention.ranking',
            at,
            title: `Tranco ${meta.list_id}${day ? ` (to ${day})` : ''}: ${items.slice(0, 3).map(i => i.id).join(', ')} …`,
            about: 'surface:tranco',
            data: { surface: 'tranco', list: `top-${items.length}`, query: null, market: null, project: null, vantage: null, items, count: items.length, ads: null, day },
            quality: { clock: clockOf(c) },
        }];
    },
};
