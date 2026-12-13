import { json, secret, clockOf, fnv32 } from './text.js';

/**
 * A US state legislature's bills through the Open States API v3 (`/bills`), newest update first, with a free key
 * (`openstates.API_KEY`, sent in the `X-API-KEY` header). One record per bill and latest action, so a bill that moves is
 * a new record. `include=actions` adds each bill's actions to the same request (no request more): a record keeps every
 * action that Open States classifies, as its day, its chamber and its classification list (Open States' closed
 * vocabulary: `passage`, `failure`, `executive-signature`, `executive-veto`, `became-law` …), and not the clerk's words.
 * The world-event mapper reads those (docs/world-events.md § the mappers).
 */
export default {
    id: 'openstates',
    describe: "A US state legislature's bills by their latest action (Open States API v3); needs a free Open States key",
    classes: ['legislature.bill'],
    terms: 'openstates',
    needs: ['openstates.API_KEY'],
    optional: [],
    minEvery: '1h',
    // The free key's tier (open-states api-v3 auth.py, read 2026-10-13): 10 a minute, 250 a day.
    rate: { by: 'openstates', limits: [{ per: '1m', max: 10 }, { per: '1d', max: 250 }] },
    params: { jurisdiction: 'string' },
    requests({ jurisdiction }, { secrets } = {}) {
        const key = secret(secrets, 'openstates.API_KEY', 'openstates');
        const query = new URLSearchParams({ jurisdiction: jurisdiction.toLowerCase(), sort: 'updated_desc', per_page: '20', include: 'actions' });
        return [{ url: `https://v3.openstates.org/bills?${query}`, headers: { accept: 'application/json', 'x-api-key': key } }];
    },
    parse({ jurisdiction }, responses) {
        const state = jurisdiction.toUpperCase();
        const out = [];
        for (const response of responses) {
            for (const b of json(response).results ?? []) {
                const day = b.latest_action_date ? String(b.latest_action_date).slice(0, 10) : null;
                const at = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
                if (!b.id || !at) continue;
                const action = b.latest_action_description ?? null;
                const actions = (Array.isArray(b.actions) ? b.actions : [])
                    .map(a => ({ date: String(a?.date ?? '').slice(0, 10), chamber: a?.organization?.classification ?? null, body: a?.organization?.name ?? null, classification: (a?.classification ?? []).filter(c => typeof c === 'string') }))
                    .filter(a => /^\d{4}-\d{2}-\d{2}$/.test(a.date) && a.classification.length);
                out.push({
                    key: `${b.id}:${at}:${fnv32(action ?? '')}`,
                    class: 'legislature.bill',
                    at,
                    title: `${state} ${b.identifier}: ${b.title}${action ? ` (${action}, ${at})` : ''}`.slice(0, 400),
                    about: `legislature:US-${state}`,
                    data: {
                        legislature: `US-${state}`,
                        id: b.id,
                        number: b.identifier ?? null,
                        title: b.title,
                        state: b.jurisdiction?.name ?? null,
                        kinds: Array.isArray(b.classification) ? b.classification : [],
                        house: b.from_organization?.classification ?? null,
                        stage: action,
                        status: b.latest_passage_date ? 'passed a chamber' : 'in progress',
                        session: b.session ?? null,
                        updated: /^\d{4}-\d{2}-\d{2}T/.test(b.updated_at ?? '') ? new Date(b.updated_at).toISOString() : null,
                        url: b.openstates_url ?? null,
                        actions,
                    },
                    quality: { clock: clockOf(at) },
                });
            }
        }
        return out;
    },
};
