import { clip, clocked, json } from './text.js';

/**
 * Agentverse's agent search (fetch.ai; docs/sources.md § agentverse): `POST https://agentverse.ai/v1/search/agents` with
 * a search text, the agents it finds with what Agentverse reports of each: its address, name, handle, status, how
 * many interactions it had in all and lately, and its rating. Discovery (who lists agents near ours) and metrics (how a
 * listing of ours does) are the same read: a listing's `handle` is its agent's address or handle, and the market
 * manager takes the record that names it.
 *
 * Its reads are held (terms/marketplaces.js `agentverse`): fetch.ai's terms forbid any automatic means to access the
 * Service "for any purpose, including monitoring". The consent request is drafted, not sent (docs/next/market-manager.md).
 */
export default {
    id: 'agentverse',
    describe: 'Agentverse (fetch.ai) agents a search text finds, with their interactions and rating; keyless; reads held by its terms',
    classes: ['agentverse.agent'],
    terms: 'agentverse',
    needs: [],
    optional: [],
    minEvery: '1d',
    params: { text: 'string', limit: 'number?' },
    requests({ text, limit }) {
        const q = String(text ?? '').trim();
        if (!q || q.length > 200) throw new Error(`agentverse: text is a search text (1 to 200 characters), not ${JSON.stringify(text)}`);
        const n = limit === undefined ? 30 : limit;
        if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(`agentverse: limit is 1 to 100, not ${JSON.stringify(limit)}`);
        const body = JSON.stringify({ search_text: q, limit: n, offset: 0 });
        return [{ url: 'https://agentverse.ai/v1/search/agents', method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'CommandAGI-scripts' }, body }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status && (response.status < 200 || response.status > 299)) throw new Error(`agentverse: HTTP ${response.status}`);
            const body = json(response);
            if (!Array.isArray(body?.agents)) throw new Error(`agentverse: ${body?.detail ?? 'no agents in the answer'}`);
            for (const a of body.agents) {
                if (!a.address || !(a.last_updated ?? a.created_at)) continue;
                const n = v => (Number.isFinite(v) ? v : null);
                const counts = [n(a.total_interactions), n(a.recent_interactions), n(a.rating)];
                records.push({
                    key: `${a.address}:${counts.join(':')}:${a.status ?? ''}`, class: 'agentverse.agent', at: a.last_updated ?? a.created_at,
                    title: clip(`${a.name || a.address} on Agentverse: ${counts[0] ?? '?'} interactions${a.description ? `: ${a.description}` : ''}`, 300),
                    about: `agentverse:${a.address}`,
                    data: {
                        address: a.address, name: a.name || null, handle: a.handle || null, description: clip(a.description, 500), status: a.status ?? null,
                        type: a.type ?? null, category: a.category ?? null, interactions: counts[0], recentInteractions: counts[1], rating: counts[2],
                        created: a.created_at ?? null, updated: a.last_updated ?? null, url: `https://agentverse.ai/agents/details/${a.address}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};
