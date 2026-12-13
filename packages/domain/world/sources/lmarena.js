import { clip, clocked, json } from './text.js';

const ARENA = /^[a-z][a-z0-9_]{1,40}$/;

/**
 * LMArena's leaderboard dataset on the Hugging Face Hub (`lmarena-ai/leaderboard-dataset`, CC BY 4.0; docs/sources.md
 * § lmarena), read through the Hub's dataset viewer (`datasets-server.huggingface.co/rows`), keyless: one arena's
 * newest board (`config` = the arena, split `latest`), its first `top` rows (at most 100), which are the `overall`
 * category by rank. Not the lmarena.ai site: its terms forbid automated reads. One record per model and publication
 * day; `quality.u.rating` is the board's own standard error (the square root of its `variance`, which matches its
 * 95 % interval). An arena that scores another way (`agent`: a score and sessions, not a rating) is refused by name.
 */
export default {
    id: 'lmarena',
    describe: "LMArena's leaderboard dataset (Hugging Face): each model's rating, interval, votes and rank on an arena's newest board; keyless",
    classes: ['benchmark.rating'],
    terms: 'lmarena',
    needs: [],
    optional: [],
    minEvery: '6h',
    // The Hub's datasets server is read under the Hub's keyless window (docs/sources.md § declared rates).
    rate: { by: 'huggingface', limits: [{ per: '1m', max: 100 }] },
    params: { arena: 'string', top: 'number?' },
    requests({ arena, top = 50 }) {
        if (!ARENA.test(arena)) throw new Error(`lmarena: arena is a config of the dataset (text, webdev, vision …), not ${JSON.stringify(arena)}`);
        if (!Number.isInteger(top) || top < 1 || top > 100) throw new Error('lmarena: top is 1–100');
        const query = new URLSearchParams({ dataset: 'lmarena-ai/leaderboard-dataset', config: arena, split: 'latest', offset: '0', length: String(top) });
        return [{ url: `https://datasets-server.huggingface.co/rows?${query}`, headers: { accept: 'application/json' } }];
    },
    parse({ arena }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.rows)) throw new Error(`lmarena: ${body.error ?? 'not a page of rows'}`);
            for (const { row: r } of body.rows) {
                if (!r || r.category !== 'overall') continue;
                if (typeof r.rating !== 'number') throw new Error(`lmarena: the ${arena} arena gives no rating (it scores another way)`);
                const published = r.leaderboard_publish_date;
                if (!r.model_name || !/^\d{4}-\d{2}-\d{2}$/.test(published ?? '') || ![r.vote_count, r.rank, r.rating_lower, r.rating_upper].every(Number.isFinite)) continue;
                const u = Number.isFinite(r.variance) && r.variance >= 0 ? { rating: { sd: Math.sqrt(r.variance) } } : null;
                records.push({
                    key: `lmarena:${arena}:overall:${r.model_name}:${published}`,
                    class: 'benchmark.rating',
                    at: published,
                    title: clip(`LMArena ${arena}: #${r.rank} ${r.model_name} ${Math.round(r.rating)} (${Math.round(r.rating_lower)}–${Math.round(r.rating_upper)}, ${r.vote_count} votes)`, 300),
                    about: `benchmark:lmarena:${arena}`,
                    data: {
                        board: 'lmarena', arena, category: 'overall', model: r.model_name, organization: r.organization ?? null, license: r.license ?? null,
                        rating: r.rating, ratingLower: r.rating_lower, ratingUpper: r.rating_upper, votes: Math.round(r.vote_count), rank: Math.round(r.rank), published,
                    },
                    // A rating ranks models among the arena's voters and prompts, a part of unknown size of all uses.
                    quality: { ...(u ? { u } : {}), coverage: { share: null, of: "the arena's voters and prompts" } },
                });
            }
        }
        return clocked(records);
    },
};
