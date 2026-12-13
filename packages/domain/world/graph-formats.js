/* Rows of the files a graph is defined over that are not tables: contacts (`.vcf`), mail (`.eml`, `.mbox`),
   hyperlinked pages (`.md`, `.html`) and a social network's exported connections (LinkedIn's `Connections.csv`, a
   source's `"format": "linkedin"`). Pure: text in, rows out (docs/formats.md § graphs).

   A graph source maps rows to nodes and edges (graphs.js). These readers give every such file the same kind of row, so
   one mapping vocabulary covers a mailbox, an address book and a folder of pages, and the resolved graph — the one
   intermediate representation — is the same shape whatever the files were:

     .vcf   one row per card:       { id, name, email, emails, phone, org, title, url, note, categories, social, related,
                                    address? (the first ADR: { pobox, ext, street, city, region, postalCode, country }) }
     .eml   one row per recipient:  { messageId, thread, subject, date, from, fromName, to, toName, cc, inReplyTo, snippet }
     .mbox  the same, for every message in the box
     .md    one row per link:       { page, title, to, text, external }   (a page with no links: one row with no `to`)
     .html  the same, from <a href> and <title>
     linkedin one row per connection: { id, first, last, name, url, email, company, position, connectedOn }

   The readers lower-case addresses, so that the same person is one node whether a card, a From header or a To header
   named them. Nothing is fetched or guessed: the readers invent no address that a header does not carry. */
import { parseDelimited } from './table.js';

/** The lines of a vCard/RFC 5322 text with folded continuation lines joined. */
const unfold = (text) => String(text).replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
const clean = (s) => String(s ?? '').trim();
const unescapeVcard = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/** Cards of a `.vcf` text: one row each. A card with neither a name nor an address is reported by the caller as no row. */
export function vcardRows(text) {
    const rows = [];
    let card = null;
    for (const raw of unfold(text).split('\n')) {
        const line = raw.trimEnd();
        if (/^BEGIN:VCARD$/i.test(line)) { card = { emails: [], phones: [], categories: [], social: [], related: [] }; continue; }
        if (/^END:VCARD$/i.test(line)) {
            if (card) {
                const email = card.emails[0];
                const name = card.fn || card.n || email;
                if (name || email) {
                    rows.push({
                        id: card.uid || email || name, name: name ?? '', ...(email ? { email } : {}), emails: card.emails,
                        ...(card.phones[0] ? { phone: card.phones[0] } : {}), ...(card.org ? { org: card.org } : {}), ...(card.title ? { title: card.title } : {}),
                        ...(card.url ? { url: card.url } : {}), ...(card.note ? { note: card.note } : {}),
                        categories: card.categories, social: card.social, related: card.related,
                        ...(card.adr && Object.keys(card.adr).length ? { address: card.adr } : {}),
                    });
                }
            }
            card = null;
            continue;
        }
        if (!card) continue;
        const at = line.indexOf(':');
        if (at < 1) continue;
        const [name, ...params] = line.slice(0, at).split(';');
        const value = unescapeVcard(line.slice(at + 1));
        const prop = name.replace(/^item\d+\./i, '').toUpperCase();
        const param = (k) => params.map((p) => p.split('=')).find(([key]) => key.toUpperCase() === k)?.[1]?.toLowerCase();
        if (prop === 'FN') card.fn = clean(value);
        else if (prop === 'N') card.n = clean(value.split(';').slice(0, 4).reverse().join(' ').replace(/\s+/g, ' '));
        else if (prop === 'EMAIL') { const e = clean(value).toLowerCase(); if (e) card.emails.push(e); }
        else if (prop === 'TEL') card.phones.push(clean(value));
        else if (prop === 'ORG') card.org = clean(value.split(';')[0]);
        else if (prop === 'TITLE') card.title = clean(value);
        else if (prop === 'URL') card.url = clean(value);
        else if (prop === 'NOTE') card.note = clean(value);
        else if (prop === 'UID') card.uid = clean(value).replace(/^urn:uuid:/i, '');
        else if (prop === 'CATEGORIES') card.categories.push(...value.split(',').map(clean).filter(Boolean));
        else if (prop === 'X-SOCIALPROFILE' || prop === 'IMPP') card.social.push({ type: param('TYPE') ?? (/^(\w+):/.exec(value)?.[1] ?? 'profile'), url: clean(value) });
        else if (prop === 'RELATED') card.related.push(clean(value));
        // The first ADR: PO box; extended; street; locality; region; postal code; country (RFC 6350 § 6.3.1).
        else if (prop === 'ADR' && !card.adr) {
            const [pobox, ext, street, city, region, postalCode, country] = line.slice(at + 1).split(/(?<!\\);/).map(s => clean(unescapeVcard(s)));
            card.adr = Object.fromEntries(Object.entries({ pobox, ext, street, city, region, postalCode, country }).filter(([, v]) => v));
        }
    }
    return rows;
}

/** `"Ada Lovelace" <ada@x.org>, bob@y.org` → [{ name, email }] (lower-cased addresses; a header with none gives []). */
export function addresses(header) {
    const out = [];
    const text = String(header ?? '');
    for (const part of text.match(/(?:"[^"]*"|[^,"])+/g) ?? []) {
        const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>\s]+@[^>\s]+)>\s*$/.exec(part) ?? /^\s*()([^\s<>,;]+@[^\s<>,;]+)\s*$/.exec(part);
        if (m) out.push({ name: clean(m[1]), email: m[2].toLowerCase() });
    }
    return out;
}

const headers = (block) => {
    const h = {};
    for (const line of unfold(block).split('\n')) {
        const at = line.indexOf(':');
        if (at < 1 || /^\s/.test(line)) continue;
        h[line.slice(0, at).toLowerCase()] ??= line.slice(at + 1).trim();
    }
    return h;
};
const ids = (v) => String(v ?? '').match(/<[^>]+>/g)?.map((s) => s.slice(1, -1)) ?? [];

/** One message (an `.eml` text): a row per recipient (To, then Cc). A message with no From or no recipient gives none. */
export function emlRows(text) {
    const src = String(text).replace(/\r\n/g, '\n');
    const cut = src.indexOf('\n\n');
    const h = headers(cut < 0 ? src : src.slice(0, cut));
    const from = addresses(h.from)[0];
    if (!from) return [];
    const body = cut < 0 ? '' : src.slice(cut + 2);
    const plain = /^content-transfer-encoding:\s*base64/im.test(src.slice(0, cut < 0 ? src.length : cut)) ? '' : body.replace(/\s+/g, ' ').trim();
    const messageId = ids(h['message-id'])[0] ?? '';
    const inReplyTo = ids(h['in-reply-to'])[0] ?? '';
    const thread = ids(h.references)[0] ?? inReplyTo ?? messageId;
    const base = { messageId, thread: thread || messageId, subject: h.subject ?? '', date: h.date ?? '', from: from.email, fromName: from.name, inReplyTo, snippet: plain.slice(0, 240) };
    const rows = [];
    for (const [cc, header] of [[false, h.to], [true, h.cc]])
        for (const a of addresses(header)) rows.push({ ...base, to: a.email, toName: a.name, cc });
    return rows;
}

/** A `.mbox` text: the rows of every message (a message starts at a line that begins `From `). */
export function mboxRows(text) {
    const rows = [];
    for (const message of String(text).replace(/\r\n/g, '\n').split(/^From [^\n]*\n/m)) if (message.trim()) rows.push(...emlRows(message));
    return rows;
}

/** A project path from `dir` and a link (`../a.md#x` → `a.md`), or null when it climbs out. */
function join(dir, rel) {
    const segs = dir.split('/').filter(Boolean);
    for (const s of rel.split('/')) {
        if (s === '..') { if (!segs.length) return null; segs.pop(); } else if (s && s !== '.') segs.push(s);
    }
    return segs.join('/');
}
const EXTERNAL = /^[a-z][a-z0-9+.-]*:/i;

/** The links of a page as rows; relative links become project paths, links with a scheme stay as written. */
function linkRows(page, title, links) {
    const dir = page.split('/').slice(0, -1).join('/');
    const rows = [];
    for (const { href, text } of links) {
        const clean0 = href.trim();
        if (!clean0 || clean0.startsWith('#') || /^(mailto|tel|javascript):/i.test(clean0)) continue;
        const external = EXTERNAL.test(clean0);
        const to = external ? clean0.replace(/#.*$/, '') : join(dir, decodeURI(clean0.replace(/[?#].*$/, '')));
        if (to) rows.push({ page, title, to, text: text.trim(), external });
    }
    return rows.length ? rows : [{ page, title }];
}

/** A markdown page's links: `[text](href)` and `[[wiki links]]` (a wiki link names a sibling `.md`). */
export function markdownRows(page, text) {
    const src = String(text);
    const title = /^#\s+(.+)$/m.exec(src)?.[1]?.trim() ?? /^title:\s*(.+)$/im.exec(src)?.[1]?.trim() ?? page.split('/').pop().replace(/\.[^.]+$/, '');
    const links = [];
    for (const m of src.matchAll(/(?<!!)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) links.push({ text: m[1], href: m[2] });
    for (const m of src.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)) links.push({ text: m[2] ?? m[1], href: `${m[1].trim()}.md` });
    return linkRows(page, title, links);
}

/** An HTML page's links (`<a href>`) and its `<title>`. */
export function htmlRows(page, text) {
    const src = String(text);
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(src)?.[1]?.trim() || /<h1[^>]*>([^<]*)<\/h1>/i.exec(src)?.[1]?.trim() || page.split('/').pop().replace(/\.[^.]+$/, '');
    const links = [];
    for (const m of src.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi)) links.push({ href: m[1] ?? m[2], text: m[3].replace(/<[^>]+>/g, '') });
    return linkRows(page, title, links);
}

/**
 * A social network's exported connections, one row each: LinkedIn's `Connections.csv` (What data do you have on me? →
 * Connections → export), with its "Notes:" preamble before the header row. The reader takes the export's own column
 * names (First Name, Last Name, URL, Email Address, Company, Position, Connected On) wherever they sit in the file; an
 * empty field gives no field, and `id` is the profile's URL, else the address, else the name. Nothing is fetched.
 */
export function linkedinRows(text) {
    const { rows } = parseDelimited(String(text ?? ''));
    const at = rows.findIndex(r => /^first name$/i.test(String(r[0] ?? '').trim()) && r.some(c => /^last name$/i.test(String(c).trim())));
    if (at < 0) throw new Error('not a LinkedIn connections export: no "First Name,Last Name" header row');
    const head = rows[at].map(h => String(h).trim().toLowerCase());
    const column = (...names) => head.findIndex(h => names.includes(h));
    const [iFirst, iLast, iUrl, iEmail, iCompany, iPosition, iWhen] = [
        column('first name'), column('last name'), column('url', 'profile url'), column('email address', 'email'), column('company'), column('position', 'title'), column('connected on'),
    ];
    const out = [];
    for (const r of rows.slice(at + 1)) {
        if (!r.some(c => String(c ?? '').trim())) continue;
        const cell = i => (i >= 0 ? String(r[i] ?? '').trim() : '');
        const name = [cell(iFirst), cell(iLast)].filter(Boolean).join(' '), address = cell(iEmail).toLowerCase();
        const id = cell(iUrl) || address || name;
        if (!id) continue;
        out.push({
            id, ...(cell(iFirst) ? { first: cell(iFirst) } : {}), ...(cell(iLast) ? { last: cell(iLast) } : {}), ...(name ? { name } : {}),
            ...(cell(iUrl) ? { url: cell(iUrl) } : {}), ...(address ? { email: address } : {}),
            ...(cell(iCompany) ? { company: cell(iCompany) } : {}), ...(cell(iPosition) ? { position: cell(iPosition) } : {}),
            ...(cell(iWhen) ? { connectedOn: cell(iWhen) } : {}),
        });
    }
    return out;
}

/** The formats a source names with `format` instead of by the file's extension: `(path, text) → rows`. */
export const NAMED_FORMATS = {
    linkedin: (_p, t) => linkedinRows(t),
};

/** The formats above by extension, each `(path, text) → rows`. */
export const TEXT_FORMATS = {
    '.vcf': (_p, t) => vcardRows(t),
    '.eml': (_p, t) => emlRows(t),
    '.mbox': (_p, t) => mboxRows(t),
    '.md': markdownRows,
    '.markdown': markdownRows,
    '.html': htmlRows,
    '.htm': htmlRows,
};
