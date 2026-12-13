/**
 * `x-bookmarks-api`: the person's own X bookmarks through the X API v2 (`GET /2/users/:id/bookmarks`;
 * https://docs.x.com/x-api/bookmarks/introduction), with the person's own OAuth 2.0 user-context token
 * (`x.USER_ACCESS_TOKEN` with scope `bookmark.read`, a Bearer header): the account's X connection for a source that
 * names `connection="x"` (docs/scripts.md § a connected account), or a host's secret store for `via="host"`. Read
 * only: the adapter asks no write endpoint. X answers at most the 800 newest bookmarks. Unverified live: the fixture
 * follows the documented response.
 *
 * The same class and key as the browser path (`x-bookmarks`): `x-bookmark:<post id>`, so a bookmark read by both is one
 * record. `order` is the place in X's answer (newest bookmark first). The window ends as the browser path's does: at
 * the first run of `run` posts dated before `from` (or `since` less `overlapDays`). One page of 100 a round, at most
 * four pages (the read's three `more` rounds); without `userId` the first request is `GET /2/users/me`.
 */
import { isoOf, json, okAll, tokenOf } from './api-mirror.js';
import { windowEnd } from './x-bookmarks.js';

const ID = 'x-bookmarks-api';
const ME = 'https://api.x.com/2/users/me';
const FIELDS = 'max_results=100&tweet.fields=created_at,author_id,attachments,entities,note_tweet,referenced_tweets&expansions=author_id,attachments.media_keys,referenced_tweets.id&user.fields=username,name&media.fields=type,url,preview_image_url,alt_text';
const isMe = r => String(r?.url ?? '').startsWith(ME);
const auth = secrets => ({ authorization: `Bearer ${tokenOf(ID, secrets, 'x.USER_ACCESS_TOKEN')}` });
const page = (userId, secrets, next) => ({ url: `https://api.x.com/2/users/${userId}/bookmarks?${FIELDS}${next ? `&pagination_token=${encodeURIComponent(next)}` : ''}`, headers: auth(secrets) });
const USER_ID = /^\d{1,25}$/;

function windowStart(params, since) {
    if (params.from) return Date.parse(`${params.from}T00:00:00Z`);
    if (!since) return null;
    return Date.parse(since) - (params.overlapDays ?? 7) * 86400000;
}

export default {
    id: ID,
    describe: "The person's own X bookmarks through the X API v2 bookmarks lookup, with the person's OAuth 2.0 user token (scope bookmark.read); read only; unverified live",
    terms: 'x',
    classes: ['x.bookmark'],
    needs: ['x.USER_ACCESS_TOKEN'],
    optional: [],
    minEvery: '15m',
    params: { userId: 'string?', from: 'string?', overlapDays: 'number?', run: 'number?' },
    requests(params, { secrets } = {}) {
        if (params.userId !== undefined && !USER_ID.test(params.userId)) throw new Error(`${ID}: userId is X's numeric user id, not ${JSON.stringify(params.userId)}`);
        if (params.from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(params.from)) throw new Error(`${ID}: from is a day (YYYY-MM-DD)`);
        return [params.userId ? page(params.userId, secrets) : { url: ME, headers: auth(secrets) }];
    },
    more(params, responses, { secrets, since } = {}) {
        const last = responses.at(-1);
        if (last?.status !== 200) return [];
        const body = json(ID, last);
        if (isMe(last)) {
            const id = body?.data?.id;
            if (!USER_ID.test(String(id ?? ''))) throw new Error(`${ID}: /2/users/me gave no user id`);
            return [page(String(id), secrets)];
        }
        const posts = (body?.data ?? []).map(p => ({ date: isoOf(p.created_at) ?? '' }));
        const seen = responses.filter(r => !isMe(r)).flatMap(r => json(ID, r)?.data ?? []).map(p => ({ date: isoOf(p.created_at) ?? '' }));
        if (posts.length && windowEnd(seen, windowStart(params, since), params.run ?? 3) >= 0) return [];
        const next = body?.meta?.next_token;
        const userId = params.userId ?? String(json(ID, responses.find(isMe))?.data?.id ?? '');
        return typeof next === 'string' && next && USER_ID.test(userId) ? [page(userId, secrets, next)] : [];
    },
    parse(params, responses, { since } = {}) {
        okAll(ID, responses);
        const pages = responses.filter(r => !isMe(r)).map(r => json(ID, r));
        if (!pages.length) throw new Error(`${ID}: the bookmarks were not read`);
        const users = new Map(pages.flatMap(p => p?.includes?.users ?? []).map(u => [String(u.id), u]));
        const media = new Map(pages.flatMap(p => p?.includes?.media ?? []).map(m => [m.media_key, m]));
        const tweets = new Map(pages.flatMap(p => p?.includes?.tweets ?? []).map(t => [String(t.id), t]));
        const fullText = t => t?.note_tweet?.text ?? t?.text ?? '';
        const posts = [];
        for (const t of pages.flatMap(p => (Array.isArray(p?.data) ? p.data : []))) {
            const date = isoOf(t?.created_at);
            const handle = users.get(String(t?.author_id))?.username;
            if (!date || !t.id || !handle) continue;
            posts.push({
                id: String(t.id), url: `https://x.com/${handle}/status/${t.id}`, handle, name: users.get(String(t.author_id))?.name ?? '', date,
                text: fullText(t), text_truncated: false,
                quoted: (t.referenced_tweets ?? []).filter(r => r.type === 'quoted').map(r => fullText(tweets.get(String(r.id)))),
                urls: (t.entities?.urls ?? []).map(u => u.expanded_url ?? u.url).filter(u => typeof u === 'string'),
                media: (t.attachments?.media_keys ?? []).map(k => media.get(k)).filter(Boolean).map(m => ({ alt: m.alt_text ?? null, kind: m.type === 'photo' ? 'photo' : 'video', src: m.url ?? m.preview_image_url ?? null })),
                related: [],
            });
        }
        const end = windowEnd(posts, windowStart(params, since), params.run ?? 3);
        return (end < 0 ? posts : posts.slice(0, end)).map((p, order) => ({
            key: `x-bookmark:${p.id}`, class: 'x.bookmark', at: p.date,
            title: `@${p.handle}: ${p.text.replace(/\s+/g, ' ').trim().slice(0, 200) || '(no text)'}`,
            about: `x:@${p.handle.toLowerCase()}`,
            data: { order, ...p },
        }));
    },
};
