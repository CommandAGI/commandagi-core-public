/**
 * The attention family (docs/mirrors.md § 5): what a surface serves. Three classes:
 *
 * - `attention.exposure`: one item a surface served to one vantage at one time (an ad on a result page, a headline on a
 *   front page, a billboard on a street). It is our observation, not the surface's statement. `creativeId` is the
 *   creative's identity (a hash of its publisher, copy and landing address), the same from every vantage, so
 *   `consolidate` groups the exposures of one creative into one event (a campaign as seen), and the event says how
 *   many vantages saw it.
 * - `attention.ranking`: an ordered list as a surface served it (a chart, a trending list, a result page, a top list).
 * - `attention.ad`: one ad as an ad transparency library publishes it. Spend and impressions are ranges: the value is
 *   the range's middle and `quality.u` holds `{ lo, hi }` (an open top is `unknown`).
 *
 * A sample measures what was served to a vantage, not what a population believes (docs/mirrors.md § 5).
 */

const surface = { type: 'string', u: 'exact', semantic: 'code', describe: 'the surface: <adapter>[:<what>] (duckduckgo:serp, site-front:tagesschau.de, app-store:top-free)' };
const market = { type: 'string?', u: 'exact', semantic: 'code', codes: 'iso-3166-1', describe: 'ISO 3166-1 alpha-2 of the market the surface served (the vantage\'s country, or the country a source names); null when the source names none' };
const vantage = { type: 'string?', u: 'exact', semantic: 'id', describe: 'the vantage\'s name (infra/vantages/<name>, docs/mirrors.md § 2); null when the read named none. The record\'s provenance holds its Drive path' };
const creative = {
    type: 'object',
    u: 'exact',
    describe: 'what was shown: headline?, body?, imageHash? (sha-256:<hex> of the image bytes), landingUrl? (the address it leads to, tracking parameters removed where the surface wraps them); absent parts left out',
};
const advertiser = { type: 'object?', u: 'exact', describe: 'who paid: name, and id? in the surface\'s own scheme (a domain for a search ad, a page id for Meta); null for an editorial or organic item' };
const range = describe => ({ type: 'number?', u: 'none-given', describe: `${describe}: the middle of the published range; quality.u holds { lo, hi }, or unknown for an open top` });

export default {
    'attention.exposure': {
        describe: 'One item a surface served to one vantage: its place, its rank, its creative and who paid for it',
        subject: '`surface:<surface>` (and `advertiser:<scheme>:<id>` for an ad); docs/records.md § 2.3',
        at: 'when the surface served it: the answer\'s Date for a page read, the capture month for a Street View panorama',
        key: '<surface>@<vantage>:<at>:<placement>:<rank>',
        identity: [['creativeId']],
        fields: {
            surface,
            kind: { type: ['ad', 'editorial', 'organic', 'promo', 'billboard'], u: 'exact', semantic: 'code', describe: 'ad: paid and marked so; editorial: the publisher\'s own headline; organic: an unpaid result; promo: the publisher\'s own offer; billboard: outdoor advertising seen in imagery' },
            placement: { type: 'string', u: 'exact', semantic: 'code', describe: 'where on the surface (top, bottom, front, street)' },
            rank: { type: 'integer?', u: 'exact', semantic: 'count', describe: '1-based order within the placement, as served; null when the surface has no order' },
            query: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the query the surface answered (a search); null for a page' },
            creative,
            creativeId: { type: 'string', u: 'exact', semantic: 'id', describe: 'fnv:<8 hex> of publisher, headline, body, image hash and landing address: the same creative from every vantage' },
            advertiser,
            publisher: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the domain of the surface that showed it' },
            market,
            vantage,
        },
    },
    'attention.ranking': {
        describe: 'An ordered list as a surface served it: a chart, a trending list, a result page, a top list',
        subject: '`surface:<surface>`',
        at: 'the source\'s own time of the list (a chart\'s update, a day, the newest trend); else the answer\'s Date',
        key: '<surface>[@<vantage>]:<market or project>:<at>',
        fields: {
            surface,
            list: { type: 'string', u: 'exact', semantic: 'code', describe: 'which list of the surface (top-free, daily, serp, top-1000)' },
            query: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the query it answered (a search)' },
            market,
            project: { type: 'string?', u: 'exact', semantic: 'code', describe: 'a Wikimedia project (de.wikipedia)' },
            vantage,
            items: { type: 'object[]', u: 'exact', describe: 'in order: rank, id, name, url?, value? (views, traffic as published, a lower bound), by? (an app\'s developer), wikidata? (a Wikipedia article\'s Wikidata item, Q…, from its wikibase_item page property)' },
            count: { type: 'integer', u: 'exact', semantic: 'count', describe: 'how many items the list has here' },
            ads: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'how many ads the surface served with the list (a result page); null where the surface serves none or does not show them' },
            day: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the day the list is for, when it is a day\'s list' },
        },
        quality: { assertion: 'reported' },
    },
    'attention.ad': {
        describe: 'One ad as an ad transparency library publishes it: advertiser, reach and spend ranges, where and to whom it ran, and its creative',
        subject: '`advertiser:<library>:<advertiser id>`',
        at: 'when the ad started to run (its first delivery or first shown day)',
        key: '<library>:<ad id>:<hash of the published ranges and dates>: a changed range or end is a new record',
        fields: {
            library: { type: ['meta', 'google', 'tiktok'], u: 'exact', semantic: 'code' },
            id: { type: 'string', u: 'exact', semantic: 'id', describe: 'the library\'s ad (or creative) id' },
            advertiser: { type: 'object', u: 'exact', describe: 'name, id (the library\'s: a page id, an advertiser id, a business id), paidBy? (a disclaimer or byline)' },
            spend: { ...range('what the advertiser spent'), unit: 'money', semantic: 'money' },
            currency: { type: 'string?', u: 'exact', semantic: 'currency', describe: 'ISO 4217 of spend' },
            impressions: { ...range('impressions'), semantic: 'count' },
            reach: { ...range('unique accounts or users reached (TikTok\'s unique_users_seen, Meta\'s eu_total_reach as a point)'), semantic: 'count' },
            regions: { type: 'string[]?', u: 'exact', semantic: 'code', describe: 'ISO 3166-1 alpha-2 (or ISO 3166-2) of where it ran, as the library lists them' },
            regionShares: { type: 'object[]?', u: 'published', describe: 'region, share (0–1) of its impressions, where the library publishes it' },
            demographics: { type: 'object[]?', u: 'published', describe: 'age, gender, share (0–1) of its impressions, where the library publishes it' },
            activeFrom: { type: 'time?', u: 'exact', semantic: 'time' },
            activeTo: { type: 'time?', u: 'exact', semantic: 'time', describe: 'null while it runs' },
            platforms: { type: 'string[]?', u: 'exact', semantic: 'code', describe: 'where it ran (facebook, instagram, youtube, search …)' },
            format: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the library\'s format word (TEXT, IMAGE, VIDEO)' },
            topic: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the library\'s topic or ad type, where it gives one' },
            creative: { ...creative, describe: `${creative.describe}; snapshotUrl? (the library's page of the ad)` },
        },
        quality: { assertion: 'reported' },
    },
};
