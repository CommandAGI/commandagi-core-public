/**
 * The rules a message to a person by email keeps before it leaves (docs/outreach.md § compliance). Pure: the host
 * (packages/runtime/local-host/outreach-guard.mjs) reads the files, the DNS and the clock, and asks these functions.
 *
 * The rules, and the law each one stands for (docs/research/newswire.md § the rules; this is a guard against the
 * default failure, an agent that forgets, not legal advice):
 *   - an accurate From (a configured sending domain) and a subject that does not deceive (CAN-SPAM § 5(a)(1)–(2));
 *   - the sender's physical postal address in every message (CAN-SPAM § 5(a)(5)(A)(iii); CASL s. 6(2));
 *   - a working one-click opt-out in every message, and a suppression list that every sender honours
 *     (CAN-SPAM § 5(a)(3)–(4); GDPR Art. 21(3); CASL s. 11);
 *   - GDPR and UK GDPR: legitimate interest, the right to object stated apart from other text by the first message
 *     (Art. 21(4)), where the address came from (Art. 14), and the marketing-mail rule of the contact's country;
 *   - CASL: implied consent only for an address published conspicuously, with no statement against unsolicited
 *     messages, and a message relevant to the person's role (s. 10(9)(b));
 *   - a daily cap per sending domain that grows while the domain warms up.
 */

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const EMAIL = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** EU and EEA member states, and Switzerland: the ePrivacy rule (each country's own law) applies. */
export const EU_EEA = Object.freeze(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH']);
/** Mail providers whose addresses belong to a person, not to an organisation (an address there is never a work address). */
export const PERSONAL_MAIL = Object.freeze(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de', 'gmx.net', 'web.de', 't-online.de', 'mail.ru', 'yandex.ru', 'yandex.com', 'qq.com', '163.com', '126.com', 'zoho.com', 'fastmail.com', 'hey.com', 'tutanota.com', 'orange.fr', 'free.fr', 'laposte.net', 'libero.it', 'btinternet.com', 'sky.com']);
/**
 * Local parts of a desk address: an outlet publishes it to receive news, tips and releases. In the EU a release sent
 * to such a desk is the use the outlet published the address for; a journalist's own address needs consent in
 * several member states (Germany's UWG § 7(2), Austria's TKG § 174), so the guard sends there only to a desk.
 */
const DESK = /^(tips?|news|newsdesk|newsroom|press|pr|editor|editors|editorial|desk|submissions?|stories|story|releases?|pressreleases?|redaktion|redazione|redaccion|redaction|nieuws|info)([._+-].*)?$/i;

const COUNTRY_NAMES = { 'united states': 'US', 'united states of america': 'US', usa: 'US', 'u.s.': 'US', 'u.s.a.': 'US', canada: 'CA', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB', germany: 'DE', deutschland: 'DE', france: 'FR', spain: 'ES', italy: 'IT', netherlands: 'NL', ireland: 'IE', sweden: 'SE', switzerland: 'CH', austria: 'AT', belgium: 'BE', denmark: 'DK', finland: 'FI', norway: 'NO', poland: 'PL', portugal: 'PT', australia: 'AU', 'new zealand': 'NZ', japan: 'JP', india: 'IN', singapore: 'SG', israel: 'IL', china: 'CN' };
/** A country as an ISO 3166-1 alpha-2 code, from a code or a common name; null when it is not known. */
export function countryCode(v) {
    const s = String(v ?? '').trim();
    if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase() === 'UK' ? 'GB' : s.toUpperCase();
    return COUNTRY_NAMES[s.toLowerCase()] ?? null;
}
/** Where the contact works, from what the files say about them (a repertoire row's `country`, a card's ADR). */
export const contactCountry = data => countryCode(data?.country) ?? countryCode(data?.address?.country);
export const regionOf = code => !code ? 'unknown' : code === 'GB' ? 'uk' : EU_EEA.includes(code) ? 'eu' : code === 'CA' ? 'ca' : code === 'US' ? 'us' : 'other';

/**
 * The setting `outreach.compliance` (user level: a folder anyone may hand you never sets it):
 *   { sender: "<who sends, in words>", postalAddress: "<street, city, region, postal code, country>",
 *     contact: "<an address that answers questions>", unsubscribeUrl: "https://…/u", secretEnv: "<ENV NAME>",
 *     suppressionsUrl?: "https://…/suppressions",
 *     domains: { "<sending domain>": { dkimSelector: "<selector>", warmupStart: "YYYY-MM-DD", perDay: [10, 20, …], minIntervalSeconds?: 30 } } }
 * → the problems as sentences (empty: complete). A missing setting is one problem: nothing is sent by email without it.
 */
export function complianceProblems(c) {
    if (c === null || c === undefined) return ['outreach.compliance is not set at the user level: no email leaves without the sender, its postal address and a working opt-out'];
    if (!plain(c)) return ['outreach.compliance must be an object'];
    const out = [];
    const text = (k, what) => { if (typeof c[k] !== 'string' || !c[k].trim()) out.push(`outreach.compliance.${k} is missing: ${what}`); };
    text('sender', 'who sends, in words (CAN-SPAM: an accurate From)');
    text('postalAddress', 'the sender\'s physical postal address (CAN-SPAM § 5(a)(5); CASL s. 6(2))');
    if (typeof c.postalAddress === 'string' && c.postalAddress.trim() && !/\d/.test(c.postalAddress)) out.push('outreach.compliance.postalAddress must be a street or box address (it has no number)');
    text('contact', 'an address that answers questions (CASL s. 6(2))');
    for (const k of ['unsubscribeUrl', 'suppressionsUrl']) {
        if (c[k] === undefined && k === 'suppressionsUrl') continue;
        let u = null;
        try { u = new URL(c[k]); } catch { /* checked below */ }
        if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname)))) out.push(`outreach.compliance.${k} must be an https address`);
    }
    if (typeof c.secretEnv !== 'string' || !/^[A-Z_][A-Z0-9_]{0,63}$/.test(c.secretEnv)) out.push('outreach.compliance.secretEnv names the environment variable that holds the opt-out links\' signing key');
    if (!plain(c.domains) || !Object.keys(c.domains).length) out.push('outreach.compliance.domains names at least one sending domain with its warm-up');
    else for (const [d, p] of Object.entries(c.domains)) {
        if (!DOMAIN.test(d)) out.push(`outreach.compliance.domains: ${d} is not a domain`);
        if (!plain(p)) { out.push(`outreach.compliance.domains.${d} must be an object`); continue; }
        if (typeof p.dkimSelector !== 'string' || !/^[a-z0-9._-]{1,63}$/i.test(p.dkimSelector)) out.push(`outreach.compliance.domains.${d}.dkimSelector names the DKIM selector its mail is signed with`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(p.warmupStart ?? '')) out.push(`outreach.compliance.domains.${d}.warmupStart is the first day of sending (YYYY-MM-DD)`);
        if (!Array.isArray(p.perDay) || !p.perDay.length || !p.perDay.every(n => Number.isInteger(n) && n >= 1)) out.push(`outreach.compliance.domains.${d}.perDay is the daily cap for each day of the warm-up (the last holds after it)`);
        if (p.minIntervalSeconds !== undefined && !(Number.isInteger(p.minIntervalSeconds) && p.minIntervalSeconds >= 0)) out.push(`outreach.compliance.domains.${d}.minIntervalSeconds is a whole number of seconds`);
    }
    return out;
}
export const complianceOk = c => complianceProblems(c).length === 0;

/** The sending domain of a From address, lower-cased. */
export const domainOf = address => (EMAIL.exec(String(address ?? '').trim().toLowerCase()) ?? [])[1] ?? null;
const local = address => String(address ?? '').split('@')[0];
export const isDesk = address => DESK.test(local(address));
export const isPersonalMail = address => PERSONAL_MAIL.includes(domainOf(address) ?? '');

/** Today's cap for a sending domain (UTC days since its warm-up started; the last step holds after the warm-up). */
export function warmupCap(domain, now) {
    const day = Math.floor((now - Date.parse(`${domain.warmupStart}T00:00:00Z`)) / 86400000);
    if (day < 0) return 0;
    return domain.perDay[Math.min(day, domain.perDay.length - 1)];
}

/**
 * What the DNS says about a sending domain → the problems (empty: SPF, DKIM and DMARC records are published).
 * `txt(name)` → the TXT records at that name as strings ([] when none). DNS shows that the records exist; that the
 * transport signs with this domain is checked on a message the domain sent (docs/outreach.md § compliance).
 */
export function dnsProblems(domain, selector, { spf, dkim, dmarc }) {
    const out = [];
    if (!spf.some(r => /^v=spf1\b/i.test(r))) out.push(`${domain} publishes no SPF record`);
    if (!dkim.some(r => /\bp=[A-Za-z0-9+/=]{20,}/.test(r))) out.push(`${domain} publishes no DKIM key at ${selector}._domainkey`);
    const d = dmarc.find(r => /^v=DMARC1\b/i.test(r));
    if (!d) out.push(`${domain} publishes no DMARC record`);
    return out;
}

/** A subject that does not deceive: not empty, and no "Re:" or "Fwd:" on a first message (CAN-SPAM § 5(a)(2)). */
export function subjectProblem(subject, { first = true } = {}) {
    const s = String(subject ?? '').trim();
    if (!s) return 'the subject is empty';
    if (first && /^(re|fwd?|aw|sv|antw)\s*:/i.test(s)) return `"${s}" pretends to answer or forward a message that was never sent`;
    return null;
}

/**
 * Whether the contact's jurisdiction lets this message go: → { region, country, ok, reason }.
 * `data` is what the files say about the contact (a repertoire row or a card): `email`, `email_page` (where the
 * address was published), `country`, `beat`/`note`/`title` (the role), `outlet`/`org`, `way` (how it was read).
 */
export function jurisdictionRule(address, data = {}, { consent = null } = {}) {
    const country = contactCountry(data), region = regionOf(country);
    const page = typeof data.email_page === 'string' && /^https?:\/\//.test(data.email_page) ? data.email_page : null;
    const role = [data.beat, data.note, data.title].some(x => typeof x === 'string' && x.trim());
    const outlet = [data.outlet, data.org].find(x => typeof x === 'string' && x.trim()) ?? '';
    const no = reason => ({ region, country, ok: false, reason });
    if (region === 'unknown') return no(`the country where ${address} works is not known, so the EU, UK and Canadian rules cannot be checked; record it (the repertoire's country, a card's ADR)`);
    if (region === 'eu' || region === 'uk') {
        // The person's own consent is the basis the ePrivacy laws and PECR ask for; it holds until they object.
        if (consent) return { region, country, ok: true, consent: true, reason: `consent: ${address} asked for news on ${String(consent.t).slice(0, 10)} (${consent.evidence?.ref ?? `seq ${consent.evidence?.seq}`} in ${consent.run}); GDPR Art. 6(1)(a), the right to object stated (Art. 21(4))` };
        if (isPersonalMail(address)) return no(`${address} is a personal mailbox; in the ${region === 'eu' ? 'EU' : 'UK'} only a work address is written to`);
        if (!page) return no(`${address} has no page where it was published for professional contact (email_page)`);
        if (region === 'uk' && (!outlet || /freelance|independent|self-employed/i.test(outlet))) return no(`${address} belongs to a freelancer: under PECR reg. 22 an individual subscriber needs consent first`);
        if (region === 'eu' && !isDesk(address)) return no(`${address} is a person's address in ${country}: several member states require consent for marketing mail even to a business address; send to the outlet's published desk, or record the journalist's consent`);
        return { region, country, ok: true, reason: `a work address published at ${page}; legitimate interest (GDPR Art. 6(1)(f)), the right to object stated (Art. 21(4)), the source named (Art. 14)` };
    }
    if (region === 'ca') {
        if (!page) return no(`${address} has no page where it was published (CASL s. 10(9)(b) needs a conspicuous publication)`);
        if (!/no statement against unsolicited/i.test(String(data.way ?? ''))) return no(`for ${address} nobody recorded that the page carries no statement against unsolicited messages (CASL s. 10(9)(b)); read the page and record it in the repertoire's way`);
        if (!role) return no(`${address} has no recorded beat or role, so the message cannot be shown to be relevant to it (CASL s. 10(9)(b))`);
        return { region, country, ok: true, reason: `implied consent: published at ${page} with no statement against unsolicited messages, and the message fits the recorded role (CASL s. 10(9)(b))` };
    }
    return { region, country, ok: true, reason: region === 'us' ? 'CAN-SPAM: an opt-out, the postal address and an accurate header and subject' : `${country}: the CAN-SPAM lines and the opt-out are kept; no further rule is checked for this country` };
}

/** The opt-out link for one address: the address and its signature, which only the sender's key makes. */
export function unsubscribeLink(base, address, signature) {
    const u = new URL(base);
    u.searchParams.set('a', String(address).toLowerCase());
    u.searchParams.set('s', signature);
    return u.toString();
}

/**
 * The lines every message by email carries, after its body, apart from it (Art. 21(4) asks for the right to object
 * "clearly and separately"). The sender names who wrote it; an agent's message says so.
 */
export function complianceFooter({ policy, link, source, writtenBy, consent }) {
    return [
        '--',
        `${policy.sender} sent this message${writtenBy ? `. ${writtenBy}` : ''}.`,
        ...(consent ? [`You asked us on ${String(consent.t).slice(0, 10)} to send you news. You may withdraw that at any time.`]
            : source ? [`We found your address at ${source}, where it is published for press and professional contact. We use it on the basis of legitimate interest, only to send news that fits your work.`] : []),
        `You may object at any time, and we will not write to you again: ${link} (one click), or reply "unsubscribe".`,
        `${policy.postalAddress}`,
        `Questions: ${policy.contact}`,
    ].join('\n');
}

/** The footer is in the body as composed (whitespace aside): what the guard checks after it composed the message. */
export function hasFooter(body, footer) {
    const flat = s => String(s).replace(/\s+/g, ' ').trim();
    return flat(body).endsWith(flat(footer));
}

/** A suppression record: one line of a suppression list. */
export function suppressionRecord({ t, address, way, by, note }) {
    const a = String(address ?? '').trim().toLowerCase();
    if (!EMAIL.test(a) && !/^[A-Za-z0-9:@._-]{2,200}$/.test(a)) throw Error(`${address} is not an address`);
    return { t, address: a, way: String(way ?? 'recorded'), ...(by ? { by } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) };
}
/** The suppressed addresses of a list of records (a list only grows: nothing removes an objection). */
export const suppressedSet = records => new Set(records.map(r => String(r.address ?? '').toLowerCase()).filter(Boolean));

/** A reply that objects: unsubscribe, stop, remove me, do not contact (the words, not a model's guess). */
export const objects = text => /\b(unsubscribe|opt[ -]?out|remove me|take me off|do not (contact|email|write)|don'?t (contact|email|write)|stop (emailing|sending|writing)|^\s*stop\s*$)/im.test(String(text ?? ''));

/**
 * A person's consent to news by email: one line of the consent list (`~/.commandagi/outreach/consents.jsonl`). Its
 * evidence is a message the person wrote, recorded in a thread run (`run`, and the message's `ref` or `seq`); the
 * principal who read it as consent is `by`. An objection afterwards wins: the suppression list is checked first.
 */
export function consentRecord({ t, address, by, campaign, run, evidence, note }) {
    const a = String(address ?? '').trim().toLowerCase();
    if (!EMAIL.test(a)) throw Error(`${address} is not a mail address`);
    if (!by) throw Error('a consent names who recorded it');
    if (!isObjEvidence(evidence)) throw Error('a consent names its evidence: the message the person wrote ({ ref } or { seq })');
    return { t, address: a, by, campaign, run, evidence, scope: 'news by email', ...(note ? { note: String(note).slice(0, 300) } : {}) };
}
const isObjEvidence = (e) => plain(e) && ((typeof e.ref === 'string' && e.ref.length > 0) || Number.isInteger(e.seq));
/** The latest consent of each address in a consent list. */
export const consentsOf = records => new Map(records.filter(r => r?.address).map(r => [String(r.address).toLowerCase(), r]));
