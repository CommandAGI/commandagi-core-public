/**
 * A site's custom domain at its owner's DNS provider (docs/site-hosting.md § custom domains). Pure: the api worker
 * plans and writes the records with it, the sites app and `commandagi sites` show its steps, and
 * scripts/workbench/dns-steps-docs.mjs writes the same steps into the docs. One source for the directions a customer
 * follows and the ones we follow ourselves.
 *
 * Three ways to put the records in, offered in this order (`setupPath`):
 *   one-click    Domain Connect (domainconnect.org): the domain's provider advertises it in `_domainconnect` and has
 *                accepted CommandAGI's template. The customer approves the change on the provider's own page.
 *   cloudflare   the customer's Cloudflare API token (Zone:Read + DNS:Edit), a connection of theirs: CommandAGI
 *                writes the records with it.
 *   manual       the records, each with a copy button, typed into the provider by hand.
 *
 * What a connect changes, and only that: at the hostname, its A, AAAA and CNAME records become one CNAME to the
 * platform's target (at a zone's root Cloudflare flattens it); at `_cf-custom-hostname.<hostname>`, the TXT records
 * become the one ownership TXT. MX records, the hostname's other TXT records (SPF, DMARC, site verifications) and every
 * other name are never read for change.
 */

/** The record types at the hostname that a connect replaces. */
export const ADDRESS_TYPES = Object.freeze(['A', 'AAAA', 'CNAME']);

/** Where Cloudflare for SaaS looks for a hostname's ownership TXT. */
export const ownershipName = (hostname) => `_cf-custom-hostname.${String(hostname).toLowerCase()}`;

const lower = (s) => String(s ?? '').toLowerCase().replace(/\.$/, '');

/** The zone (of `zones`, each `{ name }`) a hostname is in: the longest zone name it ends with, or null. */
export function zoneOf(hostname, zones) {
    const h = lower(hostname);
    let best = null;
    for (const z of zones) {
        const n = lower(z.name);
        if ((h === n || h.endsWith(`.${n}`)) && (!best || n.length > lower(best.name).length))
            best = z;
    }
    return best;
}

/** `www.example.com` in zone `example.com` → `{ domain: 'example.com', host: 'www' }`; the root → host ''. */
export function splitHost(hostname, zoneName) {
    const h = lower(hostname), z = lower(zoneName);
    if (h === z)
        return { domain: z, host: '' };
    if (!h.endsWith(`.${z}`))
        throw Error(`${hostname} is not in ${zoneName}`);
    return { domain: z, host: h.slice(0, -z.length - 1) };
}

/**
 * The changes that make `existing` (the zone's records, each `{ id, type, name, content }`) serve `hostname` from
 * `target` and carry `ownership` (`{ name, value }` or null). Each change is
 *   { op: 'delete', before } | { op: 'create', after } | { op: 'update', before, after }
 * in the order to apply them: deletes first, because a provider refuses a CNAME beside an A at the same name. An
 * empty list means the records are already right. Only records at the hostname of the address types, and TXT records
 * at the ownership name, are ever in a change.
 */
export function planDnsChanges({ hostname, target, ownership, existing }) {
    const name = lower(hostname);
    const want = lower(target);
    const at = existing.filter((r) => lower(r.name) === name && ADDRESS_TYPES.includes(String(r.type).toUpperCase()));
    const deletes = [], writes = [];
    const cname = { type: 'CNAME', name, content: want };
    const keep = at.find((r) => String(r.type).toUpperCase() === 'CNAME');
    if (keep) {
        if (lower(keep.content) !== want)
            writes.push({ op: 'update', before: keep, after: { ...cname } });
        for (const r of at)
            if (r !== keep)
                deletes.push({ op: 'delete', before: r });
    }
    else {
        for (const r of at)
            deletes.push({ op: 'delete', before: r });
        writes.push({ op: 'create', after: { ...cname } });
    }
    if (ownership) {
        const txtName = lower(ownership.name);
        const txts = existing.filter((r) => lower(r.name) === txtName && String(r.type).toUpperCase() === 'TXT');
        const right = txts.find((r) => txtValue(r.content) === ownership.value);
        const after = { type: 'TXT', name: txtName, content: ownership.value };
        if (right) {
            for (const r of txts)
                if (r !== right)
                    deletes.push({ op: 'delete', before: r });
        }
        else if (txts.length) {
            writes.push({ op: 'update', before: txts[0], after });
            for (const r of txts.slice(1))
                deletes.push({ op: 'delete', before: r });
        }
        else
            writes.push({ op: 'create', after });
    }
    return [...deletes, ...writes];
}

/** The changes that put back what `changes` (as applied, newest last) replaced: each one reversed, newest first. */
/**
 * A TXT record's value as one string. Cloudflare answers it quoted, and a value longer than 255 bytes as several quoted
 * character-strings (`"v=DKIM1; … p=MIIB…" "…AQAB"`), which DNS joins with nothing between them (RFC 7208 §3.3).
 */
export function txtValue(content) {
    const s = String(content ?? '').trim();
    const parts = s.match(/"((?:[^"\\]|\\.)*)"/g);
    if (!parts || parts.join(' ') !== s.replace(/"\s+"/g, '" "'))
        return s;
    return parts.map(q => q.slice(1, -1).replace(/\\(.)/g, '$1')).join('');
}

export function undoChanges(changes) {
    return [...changes].reverse().map((c) => c.op === 'create' ? { op: 'delete', before: c.after }
        : c.op === 'delete' ? { op: 'create', after: c.before }
            : { op: 'update', before: c.after, after: c.before });
}

// ── Cloudflare: the token the customer makes ─────────────────────────────────────────────────────────────────────

/** The permission groups of the token (Cloudflare's token template keys): read the zones, edit their DNS. */
export const CLOUDFLARE_TOKEN_PERMISSIONS = Object.freeze([{ key: 'zone', type: 'read' }, { key: 'dns', type: 'edit' }]);
export const CLOUDFLARE_TOKEN_NAME = 'CommandAGI Sites DNS';
/**
 * Cloudflare's token page with the token filled in (developers.cloudflare.com/fundamentals/api/how-to/
 * account-owned-token-template: a user token takes `permissionGroupKeys`, `accountId=*`, `zoneId=all`, `name`).
 * The link cannot name the person's account (their account id is not ours to know), so the zone resources it fills in
 * are All zones and the steps tell the person to narrow them to one account.
 */
export function cloudflareTokenUrl(name = CLOUDFLARE_TOKEN_NAME) {
    const q = [
        `permissionGroupKeys=${encodeURIComponent(JSON.stringify(CLOUDFLARE_TOKEN_PERMISSIONS))}`,
        'accountId=%2A',
        'zoneId=all',
        `name=${encodeURIComponent(name)}`,
    ];
    return `https://dash.cloudflare.com/profile/api-tokens?${q.join('&')}`;
}

/** Where the customer pastes the token, in the sites app. */
export const CONNECT_PAGE = 'Sites → your site → Custom domains → Connect DNS provider';

/**
 * The directions for connecting Cloudflare, step by step: what to open, what to click, what to paste back, and what
 * CommandAGI checks before it writes. Each step is `{ id, text, link? }`; `text` is one or two short sentences.
 * `inApp`: the person is already in the Connect DNS provider dialog, so the paste step says "below", not the path.
 */
export function cloudflareSteps({ target = 'cname.commandagi.app', inApp = false } = {}) {
    return [
        { id: 'open', text: 'Open Cloudflare\'s token page with the permissions filled in, and sign in. The link cannot choose an account for you: you choose it in the next step.', link: cloudflareTokenUrl() },
        { id: 'check', text: 'Check the permissions: Zone → Zone → Read and Zone → DNS → Edit. Under Zone Resources choose Include → All zones from an account → the one account that holds your domains, or choose Include → Specific zone and pick the zones to connect. Do not keep All zones if you are a member of more than one Cloudflare account: the token would reach every zone of every account.' },
        { id: 'create', text: 'Press Continue to summary, then Create Token. Copy the token: Cloudflare shows it once.' },
        { id: 'paste', text: inApp ? 'Paste it below.' : `Paste the token in ${CONNECT_PAGE} → Cloudflare, or run \`commandagi sites dns connect cloudflare\` and paste it at the prompt.` },
        { id: 'verify', text: 'CommandAGI checks the token with Cloudflare before it writes anything: the token must be active and must edit DNS in each zone it shows. A token that cannot is refused, with the zones it lacks.' },
        { id: 'map', text: `Choose the hostnames to map to the site (a root domain and its www are two hostnames) and press Apply. For each one CommandAGI writes a CNAME to ${target} (Cloudflare flattens it at a root) and the ownership TXT at _cf-custom-hostname.<hostname>.` },
        { id: 'never', text: 'It replaces only that hostname\'s A, AAAA and CNAME records and the ownership TXT. It never changes MX records, mail TXT records (SPF, DKIM, DMARC) or other subdomains.' },
        { id: 'wait', text: 'Wait until each hostname shows active: Cloudflare issues the certificate in a few minutes. Undo puts back the records that were there before.' },
    ];
}

/** The steps as Markdown, a numbered list (the docs' copy, written by scripts/workbench/dns-steps-docs.mjs). */
export function stepsMarkdown(steps = cloudflareSteps()) {
    return steps.map((s, i) => `${i + 1}. ${s.text}${s.link ? `\n   ${s.link}` : ''}`).join('\n');
}

/** The steps as plain text for a terminal (`commandagi sites dns connect`); a link on its own line. */
export function stepsText(steps = cloudflareSteps()) {
    return steps.map((s, i) => `${i + 1}. ${s.text}${s.link ? `\n\n   ${s.link}\n` : ''}`).join('\n');
}

// ── Domain Connect: one-click setup (domainconnect.org, the spec's synchronous flow) ───────────────────────────────

/** CommandAGI as a Domain Connect service provider: our id, the key host and the domain that publishes the key. */
export const DOMAIN_CONNECT = Object.freeze({
    providerId: 'commandagi.com',
    providerName: 'CommandAGI',
    serviceId: 'site',
    apexServiceId: 'site-apex',
    mailServiceId: 'mail',
    /** The MX the mail template names: Postmark's inbound host. */
    mailInbound: 'inbound.postmarkapp.com',
    /** The Return-Path label and the host its CNAME names (Postmark's bounce host). */
    mailReturnPath: 'pm-bounces',
    mailReturnPathTarget: 'pm.mtasv.net',
    keyHost: '_dck1',
    pubKeyDomain: 'commandagi.com',
    redirectDomains: ['commandagi.com', 'commandagi.app'],
});

/**
 * The templates to submit to github.com/Domain-Connect/Templates (`<providerId>.<serviceId>.json`). `site` points a
 * subdomain (host required) at the target; `site-apex` does the same at a zone's root with APEXCNAME, which only a
 * provider that flattens supports. Both carry the ownership TXT as a variable, so every apply is signed
 * (`syncPubKeyDomain`). `mail` gives a domain (a zone's root, or a name under it as `host`) its mail with CommandAGI
 * (docs/mail-domains.md): the ownership TXT, Postmark's MX, the Return-Path CNAME and the DKIM TXT, whose selector and
 * key Postmark issues per domain.
 */
export function domainConnectTemplates({ target = 'cname.commandagi.app' } = {}) {
    const common = {
        providerId: DOMAIN_CONNECT.providerId,
        providerName: DOMAIN_CONNECT.providerName,
        version: 1,
        logoUrl: 'https://commandagi.com/apple-touch-icon.png',
        variableDescription: 'ownership: the value of the _cf-custom-hostname TXT record that Cloudflare issues for the hostname',
        syncPubKeyDomain: DOMAIN_CONNECT.pubKeyDomain,
        syncRedirectDomain: DOMAIN_CONNECT.redirectDomains.join(','),
    };
    const txt = { type: 'TXT', host: '_cf-custom-hostname', data: '%ownership%', ttl: 3600, txtConflictMatchingMode: 'All' };
    return [
        {
            ...common, serviceId: DOMAIN_CONNECT.serviceId, serviceName: 'CommandAGI Sites',
            description: 'Points a subdomain at a site hosted by CommandAGI and adds its ownership TXT record.',
            hostRequired: true,
            records: [{ type: 'CNAME', host: '@', pointsTo: target, ttl: 3600 }, txt],
        },
        {
            ...common, serviceId: DOMAIN_CONNECT.apexServiceId, serviceName: 'CommandAGI Sites (root domain)',
            description: 'Points a root domain at a site hosted by CommandAGI (APEXCNAME) and adds its ownership TXT record.',
            records: [{ type: 'APEXCNAME', host: '@', pointsTo: target, ttl: 3600 }, txt],
        },
        {
            ...common, serviceId: DOMAIN_CONNECT.mailServiceId, serviceName: 'CommandAGI Mail',
            description: 'Receives and sends the mail of a domain with CommandAGI (through Postmark): an ownership TXT record, the MX record, the Return-Path CNAME record and the DKIM TXT record.',
            // Version 2: the records moved from Amazon SES (version 1, Domain-Connect/Templates#2970) to Postmark.
            version: 2,
            variableDescription: 'verification: the domain\'s ownership token at CommandAGI; dkimselector: the selector of the DKIM key Postmark issues for the domain; dkimkey: that RSA public key, base64 (the p= value of the DKIM record)',
            records: [
                { type: 'TXT', host: '@', data: 'commandagi-verification=%verification%', ttl: 3600, txtConflictMatchingMode: 'Prefix', txtConflictMatchingPrefix: 'commandagi-verification=' },
                { type: 'MX', host: '@', pointsTo: DOMAIN_CONNECT.mailInbound, priority: 10, ttl: 3600 },
                { type: 'CNAME', host: DOMAIN_CONNECT.mailReturnPath, pointsTo: DOMAIN_CONNECT.mailReturnPathTarget, ttl: 3600 },
                { type: 'TXT', host: '%dkimselector%._domainkey', data: 'k=rsa;p=%dkimkey%', ttl: 3600, txtConflictMatchingMode: 'None' },
            ],
        },
    ];
}

/**
 * The mail template's DKIM variables from the key Postmark issued: its record's name `<selector>._domainkey.<domain>`
 * gives the selector (the template writes `<selector>._domainkey` under the host it applies to), and the `p=` of its
 * value the key. The template fixes `k=rsa;p=`, so a variable never sets a whole record (the Templates repository's
 * quality rule); a value of another form is refused, never applied as something else.
 */
export function dkimVars(domain, dkimHost, dkimValue) {
    const suffix = `._domainkey.${String(domain).toLowerCase()}`;
    const name = String(dkimHost).toLowerCase();
    if (!name.endsWith(suffix))
        throw new Error(`not a DKIM name of ${domain}: ${dkimHost}`);
    const key = /^k=rsa;\s*p=([A-Za-z0-9+/=]+)$/.exec(String(dkimValue).trim())?.[1];
    if (!key)
        throw new Error(`not an RSA DKIM record (k=rsa;p=…): ${String(dkimValue).slice(0, 40)}`);
    return { dkimselector: name.slice(0, -suffix.length), dkimkey: key };
}

/** Cloudflare's Domain Connect provider id (`GET {urlAPI}/v2/{domain}/settings`). */
export const CLOUDFLARE_DC_PROVIDER = 'cloudflare.com';

/**
 * The template a hostname applies. A subdomain takes `site`. A zone's root takes `site-apex` (APEXCNAME), except at
 * Cloudflare: it refuses a template with APEXCNAME and ignores `hostRequired`, so `site` there writes a CNAME at the
 * root, which it flattens (developers.cloudflare.com/dns/reference/domain-connect).
 */
export const serviceIdFor = (host, providerId) => host || providerId === CLOUDFLARE_DC_PROVIDER ? DOMAIN_CONNECT.serviceId : DOMAIN_CONNECT.apexServiceId;

/**
 * The page the provider sends the person back to, with our signed `state` in its own query. Cloudflare ignores the
 * spec's `state` parameter (it returns to `redirect_uri` as signed, and adds nothing of ours), so the state travels
 * inside `redirect_uri`, which the signature covers. A page reads it as `state`, from any provider.
 */
export function returnWithState(redirectUri, state) {
    const u = new URL(redirectUri);
    u.searchParams.set('state', state);
    return u.toString();
}

/** The `_domainconnect` TXT value is the provider's API host (sometimes with a path); answers it, or null. */
export function domainConnectHost(txts) {
    for (const t of txts ?? []) {
        const v = txtValue(String(t).trim()).replace(/^https?:\/\//, '').replace(/\/+$/, '');
        if (v && /^[a-z0-9.-]+(\/[\w./-]*)?$/i.test(v))
            return v;
    }
    return null;
}

/**
 * The query an apply URL carries, before its signature: `domain`, `host`, the template's variables (`vars`, in their
 * order), `redirect_uri` and `state`, each value URL-encoded. The spec signs exactly this string ("the full query
 * string only, excluding the sig and key parameters").
 */
export function applyQuery({ domain, host, vars, redirectUri, state }) {
    const pairs = [['domain', domain]];
    if (host)
        pairs.push(['host', host]);
    for (const [k, v] of Object.entries(vars))
        pairs.push([k, v]);
    if (redirectUri)
        pairs.push(['redirect_uri', redirectUri]);
    if (state)
        pairs.push(['state', state]);
    return pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/** Where a return from a provider's page may land: our own pages only (and a local workbench). */
export function returnAllowed(uri) {
    try {
        const u = new URL(uri);
        const h = u.hostname;
        if (h === 'localhost' || h === '127.0.0.1')
            return true;
        return u.protocol === 'https:' && DOMAIN_CONNECT.redirectDomains.some((d) => h === d || h.endsWith(`.${d}`));
    }
    catch {
        return false;
    }
}

/**
 * The synchronous apply URL: `{urlSyncUX}/v2/domainTemplates/providers/{providerId}/services/{serviceId}/apply?…`.
 * `key` comes before `sig`: Cloudflare requires the signature to be the last query parameter.
 */
export function applyUrl({ urlSyncUX, serviceId, query, sig, key = DOMAIN_CONNECT.keyHost }) {
    const base = String(urlSyncUX).replace(/\/+$/, '');
    const signed = sig ? `&key=${encodeURIComponent(key)}&sig=${encodeURIComponent(sig)}` : '';
    return `${base}/v2/domainTemplates/providers/${DOMAIN_CONNECT.providerId}/services/${serviceId}/apply?${query}${signed}`;
}

/** A base64 public key as the spec publishes it: TXT records `p=<n>,a=RS256,d=<chunk>`, each under 255 bytes. */
export function publicKeyRecords(spkiBase64, size = 200) {
    const out = [];
    for (let i = 0; i < spkiBase64.length; i += size)
        out.push(`p=${out.length + 1},a=RS256,d=${spkiBase64.slice(i, i + size)}`);
    return out;
}

/** The base64 public key the TXT records at `<key>.<syncPubKeyDomain>` carry, joined in `p` order. */
export function publicKeyFromRecords(txts) {
    const parts = [];
    for (const t of txts) {
        const fields = Object.fromEntries(txtValue(String(t)).split(',').map((kv) => {
            const i = kv.indexOf('=');
            return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
        }));
        if (fields.d)
            parts.push([Number(fields.p ?? 1), fields.d]);
    }
    return parts.sort((a, b) => a[0] - b[0]).map((p) => p[1]).join('');
}

/**
 * Which way to offer for one hostname, in the order that asks least of the customer:
 *   'one-click'   the provider advertises Domain Connect with a synchronous page and has our template;
 *   'cloudflare'  a connected Cloudflare token can edit the hostname's zone;
 *   'manual'      the records to type, each with a copy button.
 */
export function setupPath({ domainConnect, cloudflareZone }) {
    if (domainConnect?.urlSyncUX && domainConnect?.templateSupported)
        return 'one-click';
    if (cloudflareZone?.canEdit)
        return 'cloudflare';
    return 'manual';
}

/**
 * The Cloudflare accounts a token's zones are in: `[{ id, name, zones: [name…] }]` for zones that carry `account`.
 * More than one means the token reaches the zones of several accounts, which the app warns about.
 */
export function zoneAccounts(zones) {
    const by = new Map();
    for (const z of zones ?? []) {
        if (!z.account?.id)
            continue;
        const a = by.get(z.account.id) ?? { id: z.account.id, name: z.account.name ?? z.account.id, zones: [] };
        a.zones.push(z.name);
        by.set(a.id, a);
    }
    return [...by.values()];
}

/**
 * What the Connect DNS provider dialog ticks when it opens: the hostnames the site already lists (`listed`, its custom
 * domains) that a token's editable zone holds. A zone's root and its `www` are boxes (`boxes`); any other listed
 * hostname in an editable zone goes to the other-hostnames field (`others`). A hostname in no zone, or in one the token
 * may not edit, is left out: the dialog cannot map it.
 */
export function listedPicks(zones, listed) {
    const boxes = [], others = [];
    for (const raw of listed ?? []) {
        const h = lower(raw), z = zoneOf(h, zones ?? []);
        if (!z?.canEdit)
            continue;
        const n = lower(z.name);
        (h === n || h === `www.${n}` ? boxes : others).push(h);
    }
    return { boxes: [...new Set(boxes)], others: [...new Set(others)] };
}
