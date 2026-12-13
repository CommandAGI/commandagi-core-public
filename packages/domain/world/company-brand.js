/**
 * A COMPANY'S BRANDS (docs/company-substrate.md § the brand surface; docs/formats.md § companies, "brands"). A brand
 * is its own code file, `<Name>.brand.tsx` (`.py`, `.rs`), which the company names with `<Brand file>`: the names it
 * goes by, its tagline and voice, its logos, the design system it is drawn with, its domains, its sites, its social
 * handles and the marks that protect it (the SDK's `brands.ts`). The brand REFS each of them: a logo, a brand book and
 * a site's folder stay their own files, read where they are, and a `<Mark>` names a trademark the company records as
 * an IP asset (`company.ip.assets`, docs/company-substrate.md § governance, compliance, IP and insurance).
 *
 * What this module computes, never writes:
 *
 *   validateBrand(doc)                      the problems with what a brand file declares, as sentences
 *   brandDeadlines(brand, { from, to })     each domain's renewal, in the shape of the company's deadlines, so one
 *                                           calendar holds both (a mark's filings are the IP asset's, by its
 *                                           jurisdiction's rules)
 *   checkBrand(brand, path, ctx)            what the world says about it now: each domain's DNS (DNS over HTTPS) and
 *                                           registration (RDAP), each site's newest deploy (its folder's records),
 *                                           each logo and the design system found, each mark's asset and its status
 *                                           where the office can be read
 *
 * A check reads; it never registers, renews, files, pays or sends anything. What it cannot read it says is unknown,
 * never fine. It is not legal advice.
 *
 * Its operations (the brands pane's buttons and the local host's `company_*` tools) are below: add a brand, a domain,
 * a handle, a mark, and check. They take the context of ./company-operations.js and of
 * ./company-substrate-operations.js (`saveCompany`), and these members:
 *
 *   ctx.list(ref)               → Promise<string[]>: the names of the files directly in the folder `ref` names (a
 *                                 ref from the company file's folder), as ./company-finance-operations.js reads it
 *   ctx.records(ref)            → Promise<string[] | null>: the same for a site's deploy records, or null when this
 *                                 place cannot list them (a page that does not list dot folders); absent: `list`
 *   ctx.declare(ref, text)      → Promise<doc>: what the code file at `ref` declares (it runs in the sandbox)
 *   ctx.code(ref, doc, previous)→ Promise<text>: the file's text with `doc` written into it as code, the smallest edit
 *                                 of `previous` ('' for a new file); throws, by name, when the code cannot say it
 *   ctx.fetch(url, init)        → Promise<Response>: the network, for a check; absent, every lookup is unknown
 *   ctx.secret(service, field)  → Promise<string | null>: a service account's field (docs/services.md), for a lookup
 *                                 that needs a key; absent, such a lookup is unknown
 *
 * Pure: no DOM, no network of its own (ctx.fetch is the caller's), no import of the layer.
 */
import { addDays, fileStem, parseDate, resolveRef, validDate } from './company.js';
import { known } from './facts.js';
import { codeFile } from './catalogs.js';

export const BRAND_FORMAT = 'brand';
/** A brand's code file, in any of the languages. */
export const BRAND_FILE = codeFile('\\.brand', 'i');
/** `statement-descriptor`: the name on a card statement (a Stripe statement descriptor or its suffix). */
export const ALIAS_KINDS = Object.freeze(['legal', 'short', 'trading', 'former', 'translation', 'statement-descriptor', 'other']);
/** What a mailbox is for. */
export const MAILBOX_KINDS = Object.freeze(['support', 'general', 'sales', 'billing', 'press', 'security', 'legal', 'other']);
export const LOGO_KINDS = Object.freeze(['mark', 'wordmark', 'lockup', 'icon', 'favicon', 'social', 'other']);
export const LOGO_BACKGROUNDS = Object.freeze(['light', 'dark', 'any']);
/** How soon an expiry is said: within 30 days it is bad, within 60 a warning (as a company's registrations). */
export const SOON_DAYS = 60, URGENT_DAYS = 30;

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const HOST = /^(?=.{1,253}$)(?!-)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const PLACE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3})?)$/;
const EMPTY = () => ({ aliases: [], logos: [], domains: [], sites: [], mailboxes: [], handles: [], marks: [] });
const MAILBOX = /^[^\s@]+@([^\s@]+)$/;
/** The mailboxes a brand names at a domain. */
export const mailboxesAt = (brand, name) => (brand?.mailboxes ?? []).filter(m => MAILBOX.exec(String(m?.address ?? '').toLowerCase())?.[1] === name);

/** A profile's address on each platform a handle names (`{h}`: the handle without a leading @). */
export const PLATFORMS = Object.freeze({
    x: 'https://x.com/{h}',
    github: 'https://github.com/{h}',
    linkedin: 'https://www.linkedin.com/company/{h}',
    instagram: 'https://www.instagram.com/{h}',
    facebook: 'https://www.facebook.com/{h}',
    threads: 'https://www.threads.net/@{h}',
    tiktok: 'https://www.tiktok.com/@{h}',
    youtube: 'https://www.youtube.com/@{h}',
    bluesky: 'https://bsky.app/profile/{h}',
    pinterest: 'https://www.pinterest.com/{h}',
    reddit: 'https://www.reddit.com/user/{h}',
    producthunt: 'https://www.producthunt.com/@{h}',
    hackernews: 'https://news.ycombinator.com/user?id={h}',
});

/** A handle's profile address: its own `url`, else the platform's pattern; a Mastodon handle (`user@host`) by its host. */
export function profileUrl(h) {
    if (text(h?.url)) return h.url;
    const handle = String(h?.handle ?? '').trim().replace(/^@/, '');
    if (!handle) return null;
    if (h.platform === 'mastodon') { const [user, host] = handle.split('@'); return user && host ? `https://${host}/@${user}` : null; }
    const pattern = PLATFORMS[h.platform];
    return pattern ? pattern.replace('{h}', encodeURIComponent(handle)) : null;
}

// ── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The problems with a brand (what its code declares) as sentences; empty: valid. */
export function validateBrand(raw) {
    if (!plain(raw)) return ['A brand must be an object.'];
    // An unknown fact is checked as absent, an approximate one as its value (./facts.js).
    const b = known(raw);
    const out = [];
    if (!text(b.name)) out.push('name must be text.');
    if (b.designSystem !== undefined && !text(b.designSystem)) out.push('designSystem must be a ref.');
    if (b.voice !== undefined && (!Array.isArray(b.voice) || !b.voice.every(text))) out.push('voice must be a list of words.');
    const each = (list, what, check) => {
        if (b[list] === undefined) return;
        if (!Array.isArray(b[list])) return void out.push(`${list} must be a list.`);
        b[list].forEach((r, i) => plain(r) ? check(r, `${what} ${i + 1}`) : out.push(`${what} ${i + 1} must be an object.`));
    };
    each('aliases', 'alias', (a, at) => {
        if (!text(a.name)) out.push(`${at} needs a name.`);
        if (a.kind !== undefined && !ALIAS_KINDS.includes(a.kind)) out.push(`${at} kind must be one of ${ALIAS_KINDS.join(', ')}.`);
    });
    each('logos', 'logo', (l, at) => {
        if (!text(l.file)) out.push(`${at} needs a file.`);
        if (l.kind !== undefined && !LOGO_KINDS.includes(l.kind)) out.push(`${at} kind must be one of ${LOGO_KINDS.join(', ')}.`);
        if (l.background !== undefined && !LOGO_BACKGROUNDS.includes(l.background)) out.push(`${at} background must be one of ${LOGO_BACKGROUNDS.join(', ')}.`);
    });
    each('domains', 'domain', (d, at) => {
        if (!HOST.test(String(d.name ?? ''))) out.push(`${at} name must be a host name in lower case (northwind.example).`);
        if (d.expires !== undefined && !validDate(d.expires)) out.push(`${at} expires must be a date (YYYY-MM-DD).`);
        if (d.site !== undefined && !text(d.site)) out.push(`${at} site must be a ref to a site's folder.`);
        if (d.transferLock !== undefined && !validDate(d.transferLock)) out.push(`${at} transferLock must be a date (YYYY-MM-DD).`);
    });
    each('sites', 'site', (s, at) => {
        if (s.folder === undefined && s.url === undefined && s.project === undefined) out.push(`${at} needs its folder, or the url or project of a site hosted elsewhere.`);
        if (s.folder !== undefined && !text(s.folder)) out.push(`${at} folder must be a ref.`);
        if (s.url !== undefined && !/^https?:\/\/\S+$/.test(String(s.url))) out.push(`${at} url must be an http(s) address.`);
        if (s.project !== undefined && !text(s.host)) out.push(`${at} names a project, so it names its host (cloudflare-pages, vercel, netlify …).`);
    });
    each('mailboxes', 'mailbox', (m, at) => {
        if (!MAILBOX.test(String(m.address ?? '')) || m.address !== String(m.address).toLowerCase()) out.push(`${at} address must be a mail address in lower case (support@northwind.example).`);
        if (m.kind !== undefined && !MAILBOX_KINDS.includes(m.kind)) out.push(`${at} kind must be one of ${MAILBOX_KINDS.join(', ')}.`);
    });
    const seen = new Set();
    each('handles', 'handle', (h, at) => {
        if (!text(h.platform)) out.push(`${at} needs a platform.`);
        if (!text(h.handle)) out.push(`${at} needs a handle.`);
        const key = `${h.platform}:${String(h.handle ?? '').replace(/^@/, '').toLowerCase()}`;
        if (seen.has(key)) out.push(`${at} is named twice.`);
        seen.add(key);
    });
    each('marks', 'mark', (m, at) => {
        if (!text(m.title)) out.push(`${at} needs a title.`);
        if (m.jurisdiction !== undefined && !PLACE.test(m.jurisdiction)) out.push(`${at} jurisdiction must be a code (US, GB, EU …).`);
    });
    return out;
}

/** The brand files the company names (`<Brand file>`), as refs from the company file's folder, in its order. */
export function brandFiles(company) {
    return (Array.isArray(company?.brands) ? company.brands : []).map(b => resolveRef('x', b?.file)?.path).filter(p => p && BRAND_FILE.test(p));
}
/** The problems with the company's `brands` (its `<Brand file>` elements) as sentences. */
export function validateBrandRefs(company) {
    if (company?.brands === undefined) return [];
    if (!Array.isArray(company.brands)) return ['brands must be a list of { file }.'];
    const out = [], seen = new Set();
    company.brands.forEach((b, i) => {
        if (!plain(b) || !text(b.file)) return void out.push(`brand ${i + 1} must name its file.`);
        if (!BRAND_FILE.test(b.file)) out.push(`brand ${i + 1} file must be a .brand.tsx, .brand.py or .brand.rs.`);
        if (seen.has(b.file)) out.push(`brand ${i + 1} names ${b.file} a second time.`);
        seen.add(b.file);
    });
    return out;
}
/** Where a new brand's file goes: `<the company's first folder>brands/<Name>.brand.tsx`. */
export function newBrandPath(company, name) {
    const own = (company?.files ?? []).find(f => typeof f === 'string' && f.endsWith('/') && !/^[a-z]+:\/\//.test(f)) ?? '';
    return `${own.replace(/^\.\//, '')}brands/${fileStem(name)}.brand.tsx`;
}
/** A ref a brand file holds, as a ref from the company file's folder (`{ path }`) or an address (`{ address }`). */
export const brandRef = (brandPath, ref) => resolveRef(brandPath, ref);
/** The inverse: a ref from the company file's folder as the brand file at `brandPath` writes it (from its own folder). */
export function refFromBrand(brandPath, ref) {
    if (!text(ref) || /^[a-z]+:\/\//.test(ref)) return ref;
    const from = String(brandPath).split('/').slice(0, -1).filter(Boolean), to = ref.replace(/^\.\//, '').split('/');
    let i = 0;
    while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
    return '../'.repeat(from.length - i) + to.slice(i).join('/');
}

/**
 * The company's IP asset a brand's `<Mark>` names: a trademark of `company.ip.assets` by its number when both have
 * one, else by its title (in any case). Null when the company records no such mark.
 */
export function markAsset(company, mark) {
    const marks = (company?.ip?.assets ?? []).filter(a => plain(a) && a.kind === 'trademark');
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    return (mark.number ? marks.find(a => a.number && same(a.number, mark.number)) : null)
        ?? marks.find(a => same(a.title, mark.title) && (!mark.jurisdiction || !a.jurisdiction || a.jurisdiction === mark.jurisdiction)) ?? null;
}

// ── dates ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const daysBetween = (a, b) => { const p = parseDate(a), q = parseDate(b); return Math.round((Date.UTC(q.y, q.m - 1, q.d) - Date.UTC(p.y, p.m - 1, p.d)) / 86400000); };

/**
 * What falls due for a brand between `from` and `to`, in the shape of the company's deadlines
 * (./company.js `deadlines`): `{ due, unknown, problems }`. A domain falls due on its expiry: the registry's when a
 * check read it (`observed[name].expires`), else the file's; a domain with neither is unknown. An expiry more than 45
 * days past is a problem, not a deadline.
 */
export function brandDeadlines(brand, { from, to, observed = {}, path = null }) {
    const due = [], unknown = [], problems = [], who = brand?.name ?? '';
    for (const d of brand?.domains ?? []) {
        const seen = observed?.[d.name]?.expires ?? null, expires = seen ?? d.expires ?? null, tld = `.${String(d.name).split('.').pop()}`;
        const base = {
            brand: who, file: path, ref: path, source: 'brands', amount: null, applies: 'yes', kind: 'domain', key: `brand:${who}:domain:${d.name}`, id: `renew-${d.name}`, name: `renew ${d.name}`,
            jurisdiction: tld, jurisdictionName: tld, authority: d.registrar ? `${d.registrar} (the registrar)` : 'the registrar', url: `https://rdap.org/domain/${d.name}`,
            sources: [{ title: 'RDAP: the registration data', url: `https://rdap.org/domain/${d.name}`, checked: null }],
        };
        if (!validDate(expires)) { unknown.push({ ...base, date: null, applies: 'unknown', why: 'the file says no expiry and no check has read the registry' }); continue; }
        if (expires < from && daysBetween(expires, from) > 45) { problems.push(`${d.name} expired on ${expires}`); continue; }
        if (expires > to) continue;
        const note = [d.autoRenew ? 'The file says it renews automatically: that holds only while the registrar can charge its payment method.' : 'The file does not say it renews automatically.',
            seen && d.expires && seen !== d.expires ? `The file says ${d.expires}; the registry says ${seen}.` : '',
            'After the expiry, what a registrar allows (a grace, a redemption) differs by registrar and by top-level domain.'].filter(Boolean).join(' ');
        due.push({ ...base, date: expires, opens: addDays(expires, -SOON_DAYS), note, ...(expires < from ? { late: true } : {}) });
    }
    due.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    return { due, unknown, problems };
}

// ── what the network says: DNS over HTTPS and RDAP ─────────────────────────────────────────────────────────────────
export const DOH = 'https://cloudflare-dns.com/dns-query';
export const RDAP = 'https://rdap.org/domain/';
const DNS_TYPES = { A: 1, AAAA: 28, CNAME: 5, MX: 15, NS: 2, TXT: 16 };
const DNS_STATUS = { 0: 'ok', 2: 'servfail', 3: 'nxdomain', 5: 'refused' };

/** A DNS over HTTPS JSON answer (RFC 8484's JSON form, as Cloudflare and Google give it) → `{ status, answers }`. */
export function dnsAnswers(json, type) {
    if (!plain(json) || typeof json.Status !== 'number') return { status: 'unread', answers: [] };
    const code = DNS_TYPES[type];
    return { status: DNS_STATUS[json.Status] ?? `rcode-${json.Status}`, answers: (json.Answer ?? []).filter(a => a.type === code).map(a => String(a.data)) };
}

/** An RDAP domain answer (RFC 9083) → `{ name, registered, expires, changed, registrar, status, nameservers }`. */
export function rdapDomain(json) {
    if (!plain(json) || json.objectClassName !== 'domain') return null;
    const event = action => { const e = (json.events ?? []).find(x => x.eventAction === action); return e ? String(e.eventDate).slice(0, 10) : null; };
    const registrar = (json.entities ?? []).find(e => (e.roles ?? []).includes('registrar'));
    const fn = registrar?.vcardArray?.[1]?.find(p => p[0] === 'fn')?.[3] ?? null;
    return {
        name: String(json.ldhName ?? '').toLowerCase(),
        registered: event('registration'), expires: event('expiration'), changed: event('last changed'),
        registrar: fn, status: (json.status ?? []).map(String), nameservers: (json.nameservers ?? []).map(n => String(n.ldhName ?? '').toLowerCase()).filter(Boolean),
    };
}
const BAD_STATUS = ['redemption period', 'pending delete', 'client hold', 'server hold', 'inactive'];

async function getJson(ctx, url, init) {
    if (!ctx?.fetch) return { unknown: 'this place has no network for a check' };
    try {
        const r = await ctx.fetch(url, init);
        if (r.status === 404) return { missing: true };
        if (!r.ok) return { unknown: `${url} answered ${r.status}` };
        return { json: await r.json() };
    }
    catch (e) { return { unknown: `${url} could not be reached (${e?.message ?? e})` }; }
}

/** One finding of a check: `level` bad | warn | ok | unknown, a `code` (its words: BRAND_FINDINGS) and its values. */
const finding = (level, code, values = {}) => ({ level, code, values, text: BRAND_FINDINGS[code].replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? '')) });

/** A domain as the network sees it now, and what that means for what the file says. */
export async function checkDomain(d, ctx, { on, sites = [] } = {}) {
    const name = d.name, out = { name, dns: {}, rdap: null, findings: [] }, f = out.findings;
    const dns = await Promise.all(['A', 'AAAA', 'CNAME', 'MX'].map(async type => [type, await getJson(ctx, `${DOH}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' } })]));
    let reached = false, nx = false;
    for (const [type, r] of dns) {
        if (!r.json) continue;
        reached = true;
        const a = dnsAnswers(r.json, type);
        out.dns[type] = a.answers;
        if (a.status === 'nxdomain') nx = true;
    }
    if (!reached) f.push(finding('unknown', 'dnsUnknown', { name, why: dns[0][1].unknown ?? 'no answer' }));
    else if (nx) f.push(finding('bad', 'nxdomain', { name }));
    else {
        const points = [...(out.dns.A ?? []), ...(out.dns.AAAA ?? []), ...(out.dns.CNAME ?? [])];
        if (!points.length) f.push(finding(d.site ? 'bad' : 'warn', 'noAddress', { name }));
        else f.push(finding('ok', 'resolves', { name, to: points.slice(0, 3).join(', ') }));
        if (d.mail && !(out.dns.MX ?? []).length) f.push(finding('bad', 'noMx', { name }));
        else if (d.mail) f.push(finding('ok', 'mx', { name, to: out.dns.MX.map(x => x.split(' ').pop().replace(/\.$/, '')).join(', ') }));
    }
    const r = await getJson(ctx, `${RDAP}${encodeURIComponent(name)}`, { headers: { accept: 'application/rdap+json' } });
    if (r.missing) f.push(finding('bad', 'notRegistered', { name }));
    else if (!r.json) f.push(finding('unknown', 'rdapUnknown', { name, why: r.unknown }));
    else {
        const reg = out.rdap = rdapDomain(r.json);
        if (!reg) f.push(finding('unknown', 'rdapUnknown', { name, why: 'the answer is not an RDAP domain' }));
        else {
            if (reg.expires) {
                const left = daysBetween(on, reg.expires);
                f.push(left < 0 ? finding('bad', 'expired', { name, date: reg.expires }) : left <= URGENT_DAYS ? finding('bad', 'expiresSoon', { name, date: reg.expires, days: left })
                    : left <= SOON_DAYS ? finding('warn', 'expiresSoon', { name, date: reg.expires, days: left }) : finding('ok', 'expires', { name, date: reg.expires }));
                if (d.expires && d.expires !== reg.expires) f.push(finding('warn', 'expiryDiffers', { name, file: d.expires, registry: reg.expires }));
                if (!d.expires) f.push(finding('warn', 'expiryUnsaid', { name, registry: reg.expires }));
            }
            else f.push(finding('unknown', 'noExpiry', { name }));
            if (d.registrar && reg.registrar && d.registrar.toLowerCase() !== reg.registrar.toLowerCase()) f.push(finding('warn', 'registrarDiffers', { name, file: d.registrar, registry: reg.registrar }));
            const held = reg.status.filter(s => BAD_STATUS.includes(s.toLowerCase()));
            if (held.length) f.push(finding('bad', 'held', { name, status: held.join(', ') }));
        }
    }
    // The site a domain names should list it among its domains (site.json `domains`), or the platform never serves it there.
    const site = d.site ? sites.find(s => s.folder === d.site) : null;
    if (site?.manifest && !(site.manifest.domains ?? []).map(x => String(x).toLowerCase()).includes(name))
        f.push(finding('warn', 'notOnSite', { name, slug: site.manifest.slug }));
    return out;
}

/**
 * A site as its folder records it: `site.json` (docs/site-hosting.md § what a site is) and its deploys
 * (`.commandagi/deploys/<id>.json`). `deploys` null: the records could not be listed here.
 */
export function siteState({ folder, manifestText, deploys }) {
    const out = { folder, manifest: null, url: null, live: null, findings: [] }, f = out.findings;
    if (manifestText === null || manifestText === undefined) { f.push(finding('bad', 'noSiteJson', { folder })); return out; }
    try { out.manifest = JSON.parse(manifestText); }
    catch (e) { f.push(finding('bad', 'siteJsonUnread', { folder, why: e.message })); return out; }
    const slug = String(out.manifest?.slug ?? '');
    if (!slug) { f.push(finding('bad', 'noSlug', { folder })); return out; }
    out.url = `https://${slug}.commandagi.app`;
    if (out.manifest.status === 'disabled') f.push(finding('warn', 'siteDisabled', { slug }));
    if (deploys === null || deploys === undefined) { f.push(finding('unknown', 'deploysUnknown', { slug })); return out; }
    const production = deploys.filter(d => plain(d) && (d.target ?? 'production') === 'production').sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    const live = production.find(d => d.status === 'live'), newest = production[0];
    out.live = live ?? null;
    if (!newest) f.push(finding('warn', 'neverDeployed', { slug }));
    else if (newest.status === 'failed') f.push(finding('bad', 'deployFailed', { slug, why: newest.error ?? '', date: dayOfMs(newest.createdAt) }));
    else if (['queued', 'building', 'pending'].includes(newest.status)) f.push(finding('unknown', 'deploying', { slug, status: newest.status }));
    if (live) f.push(finding('ok', 'live', { slug, date: dayOfMs(live.createdAt), commit: String(live.commit ?? '').slice(0, 7) }));
    else if (newest) f.push(finding('bad', 'notLive', { slug }));
    return out;
}
const dayOfMs = ms => Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';

/**
 * A mark's live status at its office, where the office has a service this can read: the USPTO's TSDR, which needs an
 * API key (the service account field `uspto.API_KEY`). `m` is the mark with its asset's facts over the brand's
 * (`jurisdiction`, `number`). Its answer is read for the status's words and date; the reader was written from TSDR's
 * documentation and has not met a live answer here.
 */
export async function markStatus(m, ctx) {
    if (m.jurisdiction !== 'US') return { finding: finding('unknown', 'statusNoService', { mark: m.title, place: m.jurisdiction ?? '?' }) };
    if (!m.number) return { finding: finding('unknown', 'statusNoNumber', { mark: m.title }) };
    const key = ctx?.secret ? await ctx.secret('uspto', 'API_KEY').catch(() => null) : null;
    if (!key) return { finding: finding('unknown', 'statusNoKey', { mark: m.title }) };
    const r = await getJson(ctx, `https://tsdrapi.uspto.gov/ts/cd/casestatus/sn${encodeURIComponent(m.number)}/info.json`, { headers: { 'USPTO-API-KEY': key, accept: 'application/json' } });
    const s = r.json?.trademarks?.[0]?.status;
    if (!s) return { finding: finding('unknown', 'statusUnread', { mark: m.title, why: r.unknown ?? (r.missing ? 'the office has no case with that number' : 'the answer has no status') }) };
    const words = String(s.tm5StatusDesc ?? s.extStatusDesc ?? s.status ?? ''), date = String(s.statusDate ?? '').slice(0, 10);
    return { status: words, date, finding: finding(/dead|abandon|cancel|expired/i.test(words) ? 'bad' : 'ok', 'statusRead', { mark: m.title, status: words, date }) };
}

/** Colours a design system names (a brand book's `primary`, `ink` …; a tokens file's `color.*`), at most twelve. */
export function designColours(json) {
    const out = [], COLOUR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab)\([^)]*\))$/i;
    const walk = (o, at) => {
        if (out.length >= 12) return;
        if (typeof o === 'string' && COLOUR.test(o.trim())) out.push({ name: at, value: o.trim() });
        else if (plain(o)) for (const [k, v] of Object.entries(o)) walk(plain(v) && typeof v.value === 'string' ? v.value : v, at ? `${at}.${k}` : k);
    };
    walk(json, '');
    return out;
}

/**
 * The type a design system's JSON names (a brand book's `type`, `typography` or `fonts`, a token's `fontFamily`):
 * [{ name: the path of its key, value: the family }], at most 6. A family is a text, or a token's `value`.
 */
export function designType(json) {
    const out = [], FONT = /font|family|typeface|typography|^type$/i;
    const walk = (o, at, inType) => {
        if (out.length >= 6) return;
        if (typeof o === 'string' && inType && o.trim() && !/^(#|rgb|hsl|oklch|oklab)/i.test(o.trim()) && !/^\d/.test(o.trim())) out.push({ name: at, value: o.trim() });
        else if (plain(o)) for (const [k, v] of Object.entries(o)) walk(plain(v) && typeof v.value === 'string' ? v.value : v, at ? `${at}.${k}` : k, inType || FONT.test(k));
    };
    walk(json, '', false);
    return out;
}

/**
 * Everything a check reads about one brand, at `path` (a ref from the company file's folder): its sites, domains,
 * logos, design system and marks, each with findings, and its domains' renewals with the registry's dates. `ctx`:
 * company, read, list?, fetch?, secret?, today.
 */
export async function checkBrand(raw, path, ctx) {
    const brand = known(raw), on = ctx.today(), out = { brand: brand.name, path, sites: [], domains: [], logos: [], designSystem: null, marks: [], problems: validateBrand(raw) };
    const ref = r => brandRef(path, r)?.path ?? null;
    for (const s of brand.sites ?? []) {
        // A site hosted elsewhere (a Cloudflare Pages project, a URL) has no folder here to read: said, not checked.
        if (s.folder === undefined) { out.sites.push({ ...s, findings: [finding('unknown', 'hostedElsewhere', { ref: s.url ?? `${s.host} ${s.project}` })] }); continue; }
        const dir = ref(String(s.folder).replace(/\/?$/, '/'));
        if (!dir) { out.sites.push({ folder: s.folder, findings: [finding('unknown', 'elsewhere', { ref: s.folder })] }); continue; }
        const records = `${dir}.commandagi/deploys/`, lister = ctx.records ?? ctx.list;
        const listed = lister ? await lister(records).catch(() => null) : null;
        const deploys = listed === null ? null : (await Promise.all(listed.filter(n => n.endsWith('.json')).map(async n => { try { return JSON.parse(await ctx.read(`${records}${n}`) ?? 'null'); } catch { return null; } }))).filter(Boolean);
        out.sites.push({ ...siteState({ folder: s.folder, manifestText: await ctx.read(`${dir}site.json`), deploys }), folder: s.folder });
    }
    for (const d of brand.domains ?? []) out.domains.push(await checkDomain({ ...d, mail: mailboxesAt(brand, d.name).length > 0 }, ctx, { on, sites: out.sites }));
    for (const l of brand.logos ?? []) {
        const p = ref(l.file);
        out.logos.push({ file: l.file, path: p, findings: [p === null ? finding('unknown', 'elsewhere', { ref: l.file }) : await ctx.read(p) === null ? finding('bad', 'missing', { ref: l.file }) : finding('ok', 'found', { ref: l.file })] });
    }
    if (brand.designSystem) {
        const p = ref(brand.designSystem), body = p && !p.endsWith('/') ? await ctx.read(p) : null;
        let colours = [];
        try { if (body && /\.json$/i.test(p)) colours = designColours(JSON.parse(body)); } catch { /* not JSON: shown as a file */ }
        const listed = p?.endsWith('/') && ctx.list ? await ctx.list(p).catch(() => []) : null;
        const found = body !== null || !!listed?.length;
        out.designSystem = { ref: brand.designSystem, path: p, colours, findings: [p === null ? finding('unknown', 'elsewhere', { ref: brand.designSystem }) : found ? finding('ok', 'found', { ref: brand.designSystem }) : finding('bad', 'missing', { ref: brand.designSystem })] };
    }
    for (const m of brand.marks ?? []) {
        const asset = markAsset(ctx.company, m), facts = { ...m, ...(asset?.jurisdiction ? { jurisdiction: asset.jurisdiction } : {}), ...(asset?.number ? { number: asset.number } : {}) };
        const s = await markStatus(facts, ctx);
        out.marks.push({ title: m.title, asset, status: s.status ?? null, findings: [asset ? finding('ok', 'markRecorded', { mark: m.title, stage: asset.stage ?? '?' }) : finding('warn', 'markUnrecorded', { mark: m.title }), s.finding] });
    }
    const observed = Object.fromEntries(out.domains.filter(d => d.rdap?.expires).map(d => [d.name, { expires: d.rdap.expires }]));
    out.deadlines = brandDeadlines(brand, { from: on, to: addDays(on, 365), observed, path });
    return out;
}

/** The English words of each finding (the pane reads them through the resolver: `workbench.company.values.brandFindings.<code>`). */
export const BRAND_FINDINGS = {
    resolves: '{name} resolves to {to}',
    hostedElsewhere: '{ref} is hosted elsewhere: its deploys are not read here',
    noAddress: '{name} has no address record (A, AAAA or CNAME): it serves nothing',
    nxdomain: '{name} does not exist in DNS',
    dnsUnknown: 'The DNS of {name} is unknown: {why}',
    mx: '{name} receives mail at {to}',
    noMx: 'The file says {name} receives mail, and it has no MX record',
    notRegistered: 'The registry knows no registration of {name}: it may be free to register',
    rdapUnknown: 'The registration of {name} is unknown: {why}',
    expires: '{name} is registered until {date}',
    expiresSoon: '{name} expires on {date}, in {days} days',
    expired: '{name} expired on {date}',
    expiryDiffers: 'The file says {name} expires on {file}; the registry says {registry}',
    expiryUnsaid: 'The file says no expiry for {name}; the registry says {registry}',
    noExpiry: 'The registry gives no expiry for {name}',
    registrarDiffers: 'The file says {name} is with {file}; the registry says {registry}',
    held: '{name} is held: {status}',
    notOnSite: 'The site {slug} does not list {name} among its domains (its site.json)',
    noSiteJson: '{folder} has no site.json: it is not a site',
    siteJsonUnread: 'The site.json in {folder} does not read: {why}',
    noSlug: 'The site.json in {folder} names no slug',
    siteDisabled: 'The site {slug} is disabled: it serves nothing',
    deploysUnknown: 'The deploys of {slug} could not be listed here',
    neverDeployed: 'The site {slug} was never deployed to production',
    deployFailed: 'The newest production deploy of {slug} failed on {date}: {why}',
    deploying: 'A production deploy of {slug} is {status}',
    live: 'The site {slug} is live since {date} ({commit})',
    notLive: 'The site {slug} has no live deploy',
    elsewhere: '{ref} is an address elsewhere: it is shown, not read',
    missing: '{ref} is not there',
    found: '{ref} is there',
    markRecorded: 'The company records {mark} as an IP asset ({stage})',
    markUnrecorded: 'The company records no trademark {mark} among its IP assets',
    statusNoService: 'The status of {mark} at the office of {place} is not read here: open that office\'s register',
    statusNoNumber: '{mark} has no application number: its status cannot be looked up',
    statusNoKey: 'The status of {mark} is unknown: the USPTO\'s status service (TSDR) needs an API key (the service account field uspto.API_KEY)',
    statusUnread: 'The status of {mark} is unknown: {why}',
    statusRead: 'The USPTO says {mark} is "{status}" (since {date})',
};

// ── operations ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const BRAND_MESSAGES = {
    operations: {
        addBrand: {
            label: 'Add a brand',
            description: 'Add a brand to the company: a new <Name>.brand.tsx (in the company\'s brands folder unless you name the file) with the tagline, domain and site you give, and a <Brand file> in the company. The brand names its logos, design system, sites, handles and marks as refs; nothing is registered.',
            params: { name: 'Brand name', tagline: 'Tagline', file: 'File', domain: 'Domain', site: 'Site folder' },
        },
        addBrandDomain: {
            label: 'Add a domain',
            description: 'Add a domain to a brand\'s code: its name, its registrar and expiry as you know them, and the site that serves it. It registers, renews and pays nothing; a check reads what the registry says. A domain receives mail when the brand names a <Mailbox> at it.',
            params: { brand: 'Brand', name: 'Domain', registrar: 'Registrar', expires: 'Expires', autoRenew: 'Renews automatically', site: 'Site folder' },
        },
        addBrandHandle: {
            label: 'Add a social handle',
            description: 'Add a social handle to a brand\'s code: the platform, the handle, and the connected app that posts as it. It claims and posts nothing.',
            params: { brand: 'Brand', platform: 'Platform', handle: 'Handle', url: 'Profile address', connection: 'Connection' },
        },
        importBrand: {
            label: 'Import a brand from a business folder',
            description: 'Make a brand from a VibeStartup business folder (its business.json, brand/brand-book.json and brand/logo.svg): the name, tagline and voice the record says, the brand book as its design system and the logo by ref, and a <Brand file> in the company. It copies no file and changes nothing in the folder.',
            params: { businessFolder: 'Business folder', file: 'File' },
        },
        addBrandMark: {
            label: 'Add a mark',
            description: 'Name a trademark that protects a brand, in the brand\'s code: its title and, where it has them, its place and application number. The mark itself is the company\'s IP asset, recorded there; this files and pays nothing. Not legal advice.',
            params: { brand: 'Brand', title: 'Mark', jurisdiction: 'Jurisdiction', number: 'Application number' },
        },
        brandCheck: {
            label: 'Check the brands',
            description: 'Check each brand of the company (or one): each domain\'s DNS and registration (RDAP), each site\'s newest deploy, each logo and the design system, each mark\'s IP asset and its status where the office can be read, and the domains\' renewals of the next year. It reads only; what it cannot read it says is unknown.',
            params: { brand: 'Brand' },
        },
    },
    errors: {
        noBrand: 'The company has no brand {name}',
        brandExists: 'A brand {name} is there already ({path})',
        brandFileTaken: '{path} is there already',
        brandInvalid: 'The brand would not be valid: {why}',
        domainExists: 'The brand {brand} names {name} already',
        markExists: 'The brand {brand} names the mark {name} already',
        noBusiness: '{folder} has no business.json that reads: {why}',
    },
};

const BRAND_ROOT = 'workbench.company';
const say = (ctx, key, values) => ctx.say ? ctx.say(key, BRAND_MESSAGES.errors[key], values) : BRAND_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${BRAND_ROOT}.operations.${id}.label`;
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const BRAND_PARAM = { type: 'string', pattern: '\\S', 'x-pick': 'brand', description: 'The brand: its name, or its file\'s name.' };

/** Every brand the company names: `[{ path, text, doc }]`; a file that is missing or declares no brand is in `problems`. */
export async function readBrands(ctx) {
    const out = [], problems = [];
    for (const path of brandFiles(ctx.company)) {
        const text = await ctx.read(path);
        if (text === null) { problems.push(`${path}: the company names it, and it is not there`); continue; }
        if (!text.trim()) { out.push({ path, text, doc: { name: brandStem(path), ...EMPTY() } }); continue; }
        try { out.push({ path, text, doc: await ctx.declare(path, text) }); }
        catch (e) { problems.push(`${path}: ${e.message}`); }
    }
    return { brands: out, problems };
}
/** A brand file's stem: its name without `.brand.<language>` and its folders. */
export const brandStem = path => String(path).split('/').pop().replace(BRAND_FILE, '');
async function oneBrand(ctx, name) {
    const want = String(name).trim().toLowerCase(), { brands } = await readBrands(ctx);
    const b = brands.find(x => x.doc.name?.toLowerCase() === want) ?? brands.find(x => brandStem(x.path).toLowerCase() === want);
    if (!b) throw refused(ctx, 'noBrand', { name });
    return b;
}
/** Change one brand's document, check it, then write its code (a refusal writes nothing). */
async function editBrand(ctx, name, change) {
    const b = await oneBrand(ctx, name), doc = { ...EMPTY(), ...structuredClone(b.doc) };
    change(doc, b);
    const bad = validateBrand(doc);
    if (bad.length) throw refused(ctx, 'brandInvalid', { why: bad.join(' ') });
    await ctx.write(b.path, await ctx.code(b.path, doc, b.text));
    return { path: b.path, brand: doc.name };
}
const said = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

export const addBrandOperation = Object.freeze({
    id: 'addBrand',
    label: label('addBrand'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The brand\'s name; its file is named after it.' },
            tagline: { type: 'string', default: '', description: 'What the brand says it is, in a line.' },
            file: { type: 'string', pattern: '\\.brand\\.(tsx|py|rs)$', description: 'Where the brand\'s file goes, as a path from the company file\'s folder. Absent: brands/<name>.brand.tsx in the company\'s first folder.' },
            domain: { type: 'string', pattern: HOST.source, description: 'Its main domain, in lower case (northwind.example). Absent: none yet.' },
            site: { type: 'string', pattern: '\\S', description: 'The folder of the site that serves it (with its site.json), as a path from the company file\'s folder. Absent: none yet.' },
        },
        required: ['name'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const name = p.name.trim(), path = p.file ?? newBrandPath(ctx.company, name), { brands } = await readBrands(ctx);
        const named = brands.find(b => b.doc.name?.toLowerCase() === name.toLowerCase());
        if (named) throw refused(ctx, 'brandExists', { name, path: named.path });
        if (await ctx.read(path) !== null) throw refused(ctx, 'brandFileTaken', { path });
        // A ref in the brand file counts from its own folder, not from the company file's.
        const site = p.site ? refFromBrand(path, p.site.replace(/\/?$/, '/')) : undefined;
        const doc = { name, ...said({ tagline: (p.tagline ?? '').trim() }), ...EMPTY(), domains: p.domain ? [said({ name: p.domain, site })] : [], sites: site ? [{ folder: site }] : [] };
        const bad = validateBrand(doc);
        if (bad.length) throw refused(ctx, 'brandInvalid', { why: bad.join(' ') });
        await ctx.write(path, await ctx.code(path, doc, ''));
        const next = { ...ctx.company, brands: [...(ctx.company.brands ?? []), { file: path }] };
        await ctx.saveCompany(next);
        return { path, brand: name };
    },
});

export const addBrandDomainOperation = Object.freeze({
    id: 'addBrandDomain',
    label: label('addBrandDomain'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            brand: BRAND_PARAM,
            name: { type: 'string', pattern: HOST.source, description: 'The domain, in lower case (northwind.example).' },
            registrar: { type: 'string', default: '', description: 'Who it is registered with (Porkbun LLC). A check compares it with the registry.' },
            expires: { ...DATE, description: 'When its registration ends, as the registrar says (YYYY-MM-DD). Absent: a check reads it from the registry.' },
            autoRenew: { type: 'boolean', default: false, description: 'Whether the registrar renews it automatically.' },
            site: { type: 'string', pattern: '\\S', description: 'The folder of the site that serves it (with its site.json), as a path from the company file\'s folder. Absent: none.' },
        },
        required: ['brand', 'name'],
        additionalProperties: false,
    },
    run: (p, ctx) => editBrand(ctx, p.brand, (doc, b) => {
        if (doc.domains.some(d => d.name === p.name)) throw refused(ctx, 'domainExists', { brand: doc.name, name: p.name });
        doc.domains.push(said({ name: p.name, registrar: (p.registrar ?? '').trim(), expires: p.expires, autoRenew: p.autoRenew || undefined, site: p.site ? refFromBrand(b.path, p.site.replace(/\/?$/, '/')) : undefined }));
    }),
});

export const addBrandHandleOperation = Object.freeze({
    id: 'addBrandHandle',
    label: label('addBrandHandle'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            brand: BRAND_PARAM,
            platform: { type: 'string', pattern: '\\S', 'x-pick': 'platform', description: `The platform: ${[...Object.keys(PLATFORMS), 'mastodon'].join(', ')}, or another name.` },
            handle: { type: 'string', pattern: '\\S', description: 'The handle, without its @ (northwindsurvey; user@host on Mastodon).' },
            url: { type: 'string', pattern: '^https://', description: 'The profile\'s address, when the platform is not one the catalog knows.' },
            connection: { type: 'string', pattern: '\\S', description: 'The connected app that posts as it, by its name in the account\'s connections. Absent: none.' },
        },
        required: ['brand', 'platform', 'handle'],
        additionalProperties: false,
    },
    run: (p, ctx) => editBrand(ctx, p.brand, doc => { doc.handles.push(said({ platform: p.platform.trim().toLowerCase(), handle: p.handle.trim().replace(/^@/, ''), url: p.url, connection: p.connection })); }),
});

export const addBrandMarkOperation = Object.freeze({
    id: 'addBrandMark',
    label: label('addBrandMark'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            brand: BRAND_PARAM,
            title: { type: 'string', pattern: '\\S', description: 'The mark as filed (NORTHWIND): the title of the company\'s IP asset.' },
            jurisdiction: { type: 'string', pattern: PLACE.source, description: 'Where it is filed, as a code (US, GB, EU; WO for an international registration).' },
            number: { type: 'string', pattern: '\\S', description: 'Its application (serial) number.' },
        },
        required: ['brand', 'title'],
        additionalProperties: false,
    },
    run: (p, ctx) => editBrand(ctx, p.brand, doc => {
        if (doc.marks.some(m => m.title.toLowerCase() === p.title.trim().toLowerCase() && (m.number ?? null) === (p.number ?? null))) throw refused(ctx, 'markExists', { brand: doc.name, name: p.title });
        doc.marks.push(said({ title: p.title.trim(), jurisdiction: p.jurisdiction, number: p.number }));
    }),
});

/**
 * A brand from a VibeStartup business folder (`Businesses/<slug>/`, docs/company-substrate.md § what VibeStartup
 * uses): its `business.json` says the name, the tagline and, in `brand`, the voice's words; `brand/brand-book.json` is
 * the design system and `brand/logo.svg` the mark. Each is a ref; nothing is copied. The record's site is a Drive
 * folder by its path in the founder's Drive, which a brand file elsewhere cannot ref, so it is not taken.
 */
export const importBrandOperation = Object.freeze({
    id: 'importBrand',
    label: label('importBrand'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            businessFolder: { type: 'string', pattern: '\\S', description: 'The business folder (with its business.json), as a path from the company file\'s folder.' },
            file: { type: 'string', pattern: '\\.brand\\.(tsx|py|rs)$', description: 'Where the brand\'s file goes, as a path from the company file\'s folder. Absent: brands/<name>.brand.tsx in the company\'s first folder.' },
        },
        required: ['businessFolder'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const dir = p.businessFolder.replace(/^\.\//, '').replace(/\/?$/, '/'), raw = await ctx.read(`${dir}business.json`);
        let biz;
        try { biz = JSON.parse(raw ?? ''); } catch (e) { throw refused(ctx, 'noBusiness', { folder: dir, why: raw === null ? 'there is none' : e.message }); }
        if (!plain(biz) || !text(biz.name)) throw refused(ctx, 'noBusiness', { folder: dir, why: 'it names no business' });
        const name = biz.name.trim(), path = p.file ?? newBrandPath(ctx.company, name), { brands } = await readBrands(ctx);
        const named = brands.find(b => b.doc.name?.toLowerCase() === name.toLowerCase());
        if (named) throw refused(ctx, 'brandExists', { name, path: named.path });
        if (await ctx.read(path) !== null) throw refused(ctx, 'brandFileTaken', { path });
        const book = `${dir}brand/brand-book.json`, logo = `${dir}brand/logo.svg`;
        const voice = Array.isArray(biz.brand?.voice) ? biz.brand.voice.filter(text) : [];
        const doc = {
            name, ...said({ tagline: typeof biz.tagline === 'string' ? biz.tagline.trim() : '', voice }),
            ...(await ctx.read(book) !== null ? { designSystem: refFromBrand(path, book) } : {}),
            ...EMPTY(),
            logos: await ctx.read(logo) !== null ? [{ file: refFromBrand(path, logo), kind: 'mark' }] : [],
        };
        const bad = validateBrand(doc);
        if (bad.length) throw refused(ctx, 'brandInvalid', { why: bad.join(' ') });
        await ctx.write(path, await ctx.code(path, doc, ''));
        const next = { ...ctx.company, brands: [...(ctx.company.brands ?? []), { file: path }] };
        await ctx.saveCompany(next);
        return { path, brand: name };
    },
});

export const brandCheckOperation = Object.freeze({
    id: 'brandCheck',
    label: label('brandCheck'),
    icon: 'refresh',
    readOnly: true,
    params: { type: 'object', properties: { brand: { ...BRAND_PARAM, description: 'One brand to check: its name or its file\'s name. Absent: every brand.' } }, additionalProperties: false },
    async run(p, ctx) {
        const { brands, problems } = p.brand ? { brands: [await oneBrand(ctx, p.brand)], problems: [] } : await readBrands(ctx);
        const checked = [];
        for (const b of brands) checked.push(await checkBrand(b.doc, b.path, ctx));
        return { brands: checked, problems, note: 'What the registries, DNS and the sites\' records say now. It is not legal advice, and nothing was registered, renewed, filed or paid.' };
    },
});

export const BRAND_OPERATIONS = [addBrandOperation, importBrandOperation, addBrandDomainOperation, addBrandHandleOperation, addBrandMarkOperation, brandCheckOperation];
