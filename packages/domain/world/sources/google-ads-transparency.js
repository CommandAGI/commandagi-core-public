import { bodyOf, daysBefore, fnv32, secret } from './text.js';
import { creativeOf, rangeOf } from './attention.js';

/**
 * Google's Ads Transparency Center through its BigQuery public dataset (docs/sources.md § google-ads-transparency):
 * `bigquery-public-data.google_ads_transparency_center.creative_stats`, one row per creative with its statistics per
 * region. A read is one BigQuery `jobs.query` (POST, the access token in the `authorization` header only) of the
 * creatives shown in one `region` and last shown on or after the day before `since`, newest first, at most `limit`;
 * optionally of one `advertiser`. Each row is an `attention.ad`: the times shown as Google's range (impressions, the
 * middle with `{ lo, hi }`), the first and last day shown, the format and topic.
 *
 * The dataset is not keyless: BigQuery needs a Google Cloud project to bill the query to (`project`) and an OAuth
 * access token of an account that may run jobs in it (`google.BIGQUERY_ACCESS_TOKEN`, an hour's token: refreshing it
 * is not built). The table is large, so each query is billed by the bytes it scans (docs/providers/ad-libraries.md).
 * The Transparency Center's own pages are not read. Tested on the shape of BigQuery's documented answer with rows of
 * the dataset's documented columns, not a live answer.
 */
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const REGION = /^[A-Z]{2}$/;
const ADVERTISER = /^AR\d{10,30}$/;
const COLUMNS = ['advertiser_id', 'advertiser_disclosed_name', 'advertiser_location', 'creative_id', 'creative_page_url', 'ad_format_type', 'topic',
    'region_code', 'first_shown', 'last_shown', 'times_shown_lower_bound', 'times_shown_upper_bound'];

/** The query, its values as named parameters (never pasted into the SQL). */
function queryOf({ region, advertiser, limit }, since) {
    const where = ['r.region_code = @region', 'r.last_shown >= @since', ...(advertiser ? ['c.advertiser_id = @advertiser'] : [])];
    const sql = `SELECT c.advertiser_id, c.advertiser_disclosed_name, c.advertiser_location, c.creative_id, c.creative_page_url, c.ad_format_type, c.topic, `
        + 'r.region_code, r.first_shown, r.last_shown, r.times_shown_lower_bound, r.times_shown_upper_bound '
        + 'FROM `bigquery-public-data.google_ads_transparency_center.creative_stats` AS c, UNNEST(c.region_stats) AS r '
        + `WHERE ${where.join(' AND ')} ORDER BY r.last_shown DESC, c.creative_id LIMIT @limit`;
    const p = (name, type, value) => ({ name, parameterType: { type }, parameterValue: { value: String(value) } });
    return {
        query: sql,
        useLegacySql: false,
        parameterMode: 'NAMED',
        queryParameters: [p('region', 'STRING', region), p('since', 'DATE', since), p('limit', 'INT64', limit), ...(advertiser ? [p('advertiser', 'STRING', advertiser)] : [])],
        timeoutMs: 20000,
        maxResults: limit,
    };
}

const day = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export default {
    id: 'google-ads-transparency',
    describe: "Google's Ads Transparency Center (its BigQuery public dataset): creatives shown in one region, with times shown; needs a Cloud project and token",
    terms: 'google-ads-transparency',
    classes: ['attention.ad'],
    needs: ['google.BIGQUERY_ACCESS_TOKEN'],
    optional: [],
    minEvery: '1d',
    start: '7d',
    params: { project: 'string', region: 'string', advertiser: 'string?', limit: 'number?' },
    requests({ project, region, advertiser, limit }, { secrets, since } = {}) {
        if (!PROJECT.test(project ?? '')) throw new Error(`google-ads-transparency: project is a Google Cloud project id, not ${JSON.stringify(project)}`);
        if (!REGION.test(region ?? '')) throw new Error('google-ads-transparency: region is an ISO 3166-1 alpha-2 code in capitals');
        if (advertiser != null && !ADVERTISER.test(advertiser)) throw new Error('google-ads-transparency: advertiser is an advertiser id (AR…)');
        const n = limit ?? 500;
        if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error('google-ads-transparency: limit is a whole number from 1 to 1000');
        return [{
            url: `https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`,
            method: 'POST',
            headers: { authorization: `Bearer ${secret(secrets, 'google.BIGQUERY_ACCESS_TOKEN', 'google-ads-transparency')}`, 'content-type': 'application/json' },
            body: JSON.stringify(queryOf({ region, advertiser, limit: n }, daysBefore(since, 1) ?? '2018-01-01')),
        }];
    },
    parse(_params, responses) {
        const body = JSON.parse(bodyOf(responses[0]));
        if (body?.error) throw new Error(`google-ads-transparency: ${body.error.message ?? body.error.status ?? 'an error answer'}`);
        if (body?.jobComplete === false) throw new Error('google-ads-transparency: the query did not finish within its timeout');
        const names = (body?.schema?.fields ?? []).map(f => f.name);
        if (COLUMNS.some(c => !names.includes(c))) throw new Error(`google-ads-transparency: the answer lacks columns (${COLUMNS.filter(c => !names.includes(c)).join(', ')})`);
        const records = [];
        for (const row of body.rows ?? []) {
            const r = Object.fromEntries(names.map((n, i) => [n, row.f?.[i]?.v ?? null]));
            const first = day(r.first_shown), last = day(r.last_shown);
            if (!r.creative_id || !first) continue;
            const shown = rangeOf(r.times_shown_lower_bound, r.times_shown_upper_bound);
            records.push({
                key: `google:${r.creative_id}:${r.region_code}:${fnv32([r.times_shown_lower_bound, r.times_shown_upper_bound, last].join('|'))}`,
                class: 'attention.ad',
                at: first,
                title: `Google ad ${r.creative_id} by ${r.advertiser_disclosed_name ?? r.advertiser_id} in ${r.region_code}, ${first} to ${last ?? '?'}`,
                about: `advertiser:google:${r.advertiser_id}`,
                data: {
                    library: 'google',
                    id: r.creative_id,
                    advertiser: { name: r.advertiser_disclosed_name, id: r.advertiser_id, location: r.advertiser_location },
                    spend: null,
                    currency: null,
                    impressions: shown.value,
                    reach: null,
                    regions: [r.region_code],
                    regionShares: null,
                    demographics: null,
                    activeFrom: `${first}T00:00:00.000Z`,
                    activeTo: last ? `${last}T00:00:00.000Z` : null,
                    platforms: null,
                    format: r.ad_format_type,
                    topic: r.topic,
                    creative: creativeOf({ snapshotUrl: r.creative_page_url }),
                },
                quality: { ...(shown.u ? { u: { impressions: shown.u } } : {}), clock: { sd: 43200000 } },
            });
        }
        return records;
    },
};
