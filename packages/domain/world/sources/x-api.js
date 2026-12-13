import { bodyOf, secret } from './text.js';

/**
 * One X account's posts through the X API v2 (docs/sources.md § x-api): the user lookup by username, then (a `more`
 * round) the user's posts timeline, newest first, at most 100, without reposts and replies. Needs an app's bearer token
 * (`x.BEARER_TOKEN`); the platform does not hold one, so a script that names this adapter records `source_blocked {
 * needs: "x.BEARER_TOKEN" }`. X's terms allow reading through its published interfaces under the Developer Agreement
 * (`packages/domain/world/terms/x.js`). Tested on X's documented response examples, not a live answer.
 *
 * Key `x:<post id>`, the same as `x-profile`, so a post read by both paths is one record. With `since`, the timeline
 * asks only for posts after it (`start_time`).
 */
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const API = 'https://api.x.com/2';
const headers = secrets => ({ authorization: `Bearer ${secret(secrets, 'x.BEARER_TOKEN', 'x-api')}` });

/** An answer's JSON, or a thrown error with X's own words (`errors[0]`, `detail`), never the token. */
function answer(response) {
    const text = bodyOf(response);
    const body = JSON.parse(text);
    if (!body?.data && (body?.errors?.length || body?.detail)) throw new Error(`x-api: ${body.errors?.[0]?.detail ?? body.errors?.[0]?.message ?? body.detail}`);
    return body;
}

export default {
    id: 'x-api',
    describe: "An X account's posts through the X API v2 (user lookup, then the user's posts); needs an X bearer token",
    terms: 'x',
    classes: ['x.post'],
    needs: ['x.BEARER_TOKEN'],
    optional: [],
    minEvery: '15m',
    params: { handle: 'string' },
    requests({ handle }, { secrets } = {}) {
        if (!HANDLE.test(handle ?? '')) throw new Error(`x-api: handle is ${HANDLE}, not ${JSON.stringify(handle)}`);
        return [{ url: `${API}/users/by/username/${handle}`, headers: headers(secrets) }];
    },
    more({ handle }, responses, { secrets, since } = {}) {
        if (responses.length !== 1) return [];
        const id = answer(responses[0]).data?.id;
        if (!/^\d{1,25}$/.test(id ?? '')) throw new Error(`x-api: no user id for @${handle}`);
        const q = new URLSearchParams({ max_results: '100', exclude: 'retweets,replies', 'tweet.fields': 'created_at,lang,public_metrics' });
        if (since) q.set('start_time', new Date(Date.parse(since) + 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
        return [{ url: `${API}/users/${id}/tweets?${q}`, headers: headers(secrets) }];
    },
    parse({ handle }, responses) {
        const user = answer(responses[0]).data;
        if (!responses[1]) throw new Error('x-api: the timeline was not read');
        const timeline = answer(responses[1]);
        const name = (user?.username ?? handle).toLowerCase();
        return (timeline.data ?? []).map(p => {
            const m = p.public_metrics ?? {};
            const created = p.created_at ? new Date(Date.parse(p.created_at)).toISOString() : null;
            if (!created) throw new Error(`x-api: post ${p.id} has no created_at`);
            return {
                key: `x:${p.id}`, class: 'x.post', at: created,
                title: `@${name}: ${String(p.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || '(no text)'}`,
                about: `x:@${name}`,
                data: { handle: name, id: p.id, text: p.text ?? '', url: `https://x.com/${name}/status/${p.id}`, created, lang: p.lang ?? null, replies: m.reply_count ?? null, reposts: m.retweet_count ?? null, likes: m.like_count ?? null },
            };
        });
    },
};
