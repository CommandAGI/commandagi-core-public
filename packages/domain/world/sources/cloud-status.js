import { blocks, bodyOf, clip, clocked, fnv32, json, tagText } from './text.js';
import { feedDate } from './rss.js';

const NAMES = { aws: 'AWS', gcp: 'Google Cloud', azure: 'Azure', cloudflare: 'Cloudflare' };
const URLS = {
    aws: 'https://status.aws.amazon.com/rss/all.rss',
    gcp: 'https://status.cloud.google.com/incidents.json',
    azure: 'https://azure.status.microsoft/en-us/status/feed/',
    cloudflare: 'https://www.cloudflarestatus.com/api/v2/incidents.json',
};
const ACCEPT = { aws: 'application/rss+xml', azure: 'application/rss+xml', gcp: 'application/json', cloudflare: 'application/json' };

const iso = t => (t ? new Date(Date.parse(t)).toISOString() : null);
const words = s => String(s ?? '').trim().toLowerCase().replace(/_/g, ' ') || null;
const uniq = list => [...new Set(list.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()))];

function record(provider, { id, title, status, severity = null, services = [], regions = [], started = null, updated, resolved = null, text = null, url = null }) {
    return {
        key: `${provider}:${id}:${fnv32(`${status ?? ''}|${updated}`)}`,
        class: 'compute.incident',
        at: updated,
        title: clip(`${NAMES[provider]}${status ? ` ${status}` : ''}: ${title}`, 300),
        about: `cloud:${provider}`,
        data: { provider, id, title: clip(title, 300), status, severity, services: uniq(services), regions: uniq(regions), started, updated, resolved, text: clip(text, 1000), url },
    };
}

/** Google Cloud's incidents.json: one record per update of each incident it lists. */
function gcp(body) {
    if (!Array.isArray(body)) throw new Error('cloud-status: gcp answered no incident list');
    return body.flatMap(i => (i.updates ?? []).map(u => record('gcp', {
        id: i.id, title: i.external_desc ?? i.service_name ?? i.id, status: words(u.status), severity: words(i.severity),
        services: (i.affected_products ?? []).map(p => p.title),
        regions: (u.affected_locations?.length ? u.affected_locations : [...(i.currently_affected_locations ?? []), ...(i.previously_affected_locations ?? [])]).map(l => l.id),
        started: iso(i.begin), updated: iso(u.when ?? u.created), resolved: iso(i.end), text: u.text, url: i.uri ? `https://status.cloud.google.com/${i.uri}` : null,
    })));
}

/** An Atlassian Statuspage `incidents.json` (Cloudflare): one record per incident update. */
function statuspage(provider, body) {
    if (!Array.isArray(body?.incidents)) throw new Error(`cloud-status: ${provider} answered no incidents`);
    return body.incidents.flatMap(i => (i.incident_updates ?? []).map(u => record(provider, {
        id: i.id, title: i.name, status: words(u.status), severity: words(i.impact), services: (i.components ?? []).map(c => c.name),
        started: iso(i.started_at ?? i.created_at), updated: iso(u.display_at ?? u.created_at), resolved: iso(i.resolved_at), text: u.body, url: i.shortlink ?? null,
    })));
}

/**
 * An RSS status feed (AWS, Azure): each item is one update. AWS writes the status before a colon in the title
 * ("Service disruption: Increased Error Rates") and the service and its region in the guid
 * (`#multipleservices-me-central-1_1789468030`).
 */
function feed(provider, xml) {
    if (!/<rss[\s>]/.test(xml) || !/<channel[\s>]/.test(xml)) throw new Error(`cloud-status: ${provider} answered no RSS feed`);
    return blocks(xml, 'item').map(item => {
        const raw = tagText(item, 'title') ?? '';
        const guid = tagText(item, 'guid') ?? tagText(item, 'link') ?? '';
        const updated = feedDate(tagText(item, 'pubDate'));
        if (!updated) throw new Error(`cloud-status: ${provider} item without a date`);
        const colon = provider === 'aws' ? raw.indexOf(': ') : -1;
        const service = provider === 'aws' ? (/#([^_]+)_/.exec(guid)?.[1] ?? null) : null;
        const region = service ? /-((?:[a-z]{2})(?:-gov)?-[a-z]+-\d)$/.exec(service)?.[1] ?? null : null;
        return record(provider, {
            id: provider === 'aws' ? guid.replace(/^.*#/, '') : guid, title: colon > 0 ? raw.slice(colon + 2) : raw, status: colon > 0 ? words(raw.slice(0, colon)) : null,
            services: service ? [region ? service.slice(0, -(region.length + 1)) : service] : [], regions: region ? [region] : [],
            updated: iso(updated), text: tagText(item, 'description'), url: tagText(item, 'link'),
        });
    });
}

/**
 * Cloud providers' public status (docs/sources.md § cloud-status), keyless, one `provider` a script: AWS's Health
 * Dashboard RSS, Google Cloud's incidents.json, Azure's status RSS and Cloudflare's Statuspage API. One
 * `compute.incident` per update; a feed that lists nothing is an empty read (the provider says no incident is open).
 */
export default {
    id: 'cloud-status',
    describe: "Cloud providers' public status pages (AWS, Google Cloud, Azure, Cloudflare): each incident update; keyless",
    classes: ['compute.incident'],
    terms: ({ provider } = {}) => `${provider}-status`,
    needs: [],
    optional: [],
    minEvery: '5m',
    params: { provider: ['aws', 'gcp', 'azure', 'cloudflare'] },
    requests({ provider }) {
        return [{ url: URLS[provider], headers: { accept: ACCEPT[provider] } }];
    },
    parse({ provider }, responses) {
        const records = [];
        for (const response of responses) {
            if (provider === 'gcp') records.push(...gcp(json(response)));
            else if (provider === 'cloudflare') records.push(...statuspage(provider, json(response)));
            else records.push(...feed(provider, bodyOf(response)));
        }
        const seen = new Set();
        const out = clocked(records.filter(r => !seen.has(r.key) && seen.add(r.key)));
        return out.length ? out : { records: [], empty: true };
    },
};
