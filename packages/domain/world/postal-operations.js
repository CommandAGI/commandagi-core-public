/**
 * POSTAL MAIL'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell, docs/postal.md). A letter or a
 * postcard is code (`<name>.letter.tsx`, `<name>.postcard.tsx`) and the postal pane edits it live; these are the
 * pane's parameterized one-shot verbs, each a call of one route of the api worker (routes/postal.ts), with the route's
 * own field names and bounds:
 *
 *   quote        POST /postal/quote                               { source, provider? }   costs nothing
 *   send         POST /postal/pieces                              { source, provider? }   REAL MONEY
 *   forward      POST /postal/mailboxes/:id/pieces/:piece/forward { to, phone }           REAL MONEY
 *   rentMailbox  POST /postal/mailboxes                           { location, label }     REAL MONEY, a person only
 *
 * `quote` and `send` take one params object (PIECE_PARAMS): the send panel shows the quote of its values above Apply.
 * The piece (`source`) and the received piece (mailbox, piece) are the target, not params: `ctx` holds them.
 *
 *   ctx.source             the piece's path in the account's cloud files (quote, send)
 *   ctx.settled?()         resolves when the pane's edits of the piece are written (the worker reads the file)
 *   ctx.quote(body)        POST /postal/quote → the quote; throws the worker's refusal
 *   ctx.confirm(quote)     → true when the person agrees to pay this quote. `send` has no other way to its route
 *   ctx.send(body)         POST /postal/pieces → the piece with its records (also a refused or unknown piece: the
 *                          records are written either way); throws the worker's refusal with `code`
 *   ctx.forward(body)      POST …/forward → the piece's records
 *   ctx.rent(body)         POST /postal/mailboxes → { mailbox }
 *   ctx.say(key, english, values)
 *                          a refusal in the reader's language (key `workbench.postal.errors.<key>`); default: English
 *
 * The worker keeps every gate (credits, an agent's postal grant, a person only for a mailbox); nothing here replaces
 * one. An agent reaches quote, send and forward with the platform's tools `postal_quote`, `postal_send` and
 * `postal_forward`, each made from its declaration here (`POSTAL_PIECE_AGENT`, `POSTAL_MAIL_AGENT`; api-worker
 * routes/mcp/postal.ts) and run by this `run`. No tool rents a mailbox: the route takes that from a person only.
 *
 * A length is counted in characters (Unicode code points) on both sides: the patterns here, and the worker's
 * `postalAddressProblem` (packages/domain/core/src/postal.ts).
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */

export const POSTAL_ROOT = 'workbench.postal';

/** The outbound postal providers (api-worker data/postal-providers/index.ts lists the same ids). */
export const POSTAL_PROVIDERS = ['lob', 'click2mail'];
/** The fields of a postal address, in the order they are written (packages/domain/core/src/postal.ts). */
export const POSTAL_ADDRESS = ['name', 'company', 'line1', 'line2', 'city', 'region', 'postalCode', 'country'];
/** The longest text of each address field (postal.ts LIMITS). */
const LIMITS = { name: 40, company: 40, line1: 64, line2: 64, city: 40, region: 40, postalCode: 12 };

const PROVIDER = 'Who prints and posts it. Not set: automatic, the first provider of the account\'s postal.providers order that mails to the destination.';
const ADDRESS_LABELS = { name: 'Name', company: 'Company', line1: 'Street', line2: 'Street, line 2', city: 'City', region: 'State or region', postalCode: 'Postal code', country: 'Country (two letters)' };

export const POSTAL_MESSAGES = {
    operations: {
        quote: {
            label: 'Quote',
            description: 'What sending this letter or postcard would cost and how it would go. It costs nothing and writes nothing.',
            params: { provider: 'Provider' },
            values: { provider: { lob: 'Lob', click2mail: 'Click2Mail' } },
        },
        send: {
            label: 'Send',
            description: 'Print and mail this letter or postcard: the provider prints it and posts it. The price is charged to the account\'s credits before it is sent, and a printed piece cannot be taken back.',
            params: { provider: 'Provider' },
            values: { provider: { lob: 'Lob', click2mail: 'Click2Mail' } },
        },
        forward: {
            label: 'Forward',
            description: 'Ask the mailbox\'s provider to mail this received piece on to another address. The carrier\'s cost is charged to the account\'s credits.',
            params: { ...ADDRESS_LABELS, phone: 'Phone for the carrier' },
        },
        rentMailbox: {
            label: 'Rent a mailbox',
            description: 'Rent a real street address at a mail-scanning company. It scans the envelope of each piece that arrives. It costs a monthly fee from the account\'s credits, charged before each month, and the US Postal Service needs a signed Form 1583 that proves who you are.',
            params: { location: 'Location code', label: 'Mailbox name' },
        },
    },
    errors: {
        notConfirmed: 'The price was not confirmed. Nothing was sent.',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, POSTAL_MESSAGES.errors[key], values) : POSTAL_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const label = id => `${POSTAL_ROOT}.operations.${id}.label`;

/**
 * A call that spends money or mails paper, with its outcome kept honest: the worker's refusal (it has a `code`) is
 * thrown, since nothing was done. No answer, or an answer that is not the route's, says nothing about what happened:
 * that is returned as `state: 'unknown'`, never thrown as a failure (AGENTS.md § autonomy: preserve unknown states).
 */
async function answered(call) {
    try {
        return await call();
    } catch (e) {
        if (e?.code && e.code !== 'provider_outcome_unknown')
            throw e;
        return { state: 'unknown', error: e?.code ?? 'no_answer', reason: e?.message ?? String(e) };
    }
}

/** The params of quote and of send: the route's body less `source` (the target). One object for both. */
export const PIECE_PARAMS = Object.freeze({
    type: 'object',
    properties: { provider: { type: 'string', enum: POSTAL_PROVIDERS, description: PROVIDER } },
    required: [],
    additionalProperties: false,
});
const pieceBody = (p, ctx) => ({ source: ctx.source, ...(p.provider !== undefined ? { provider: p.provider } : {}) });

export const quoteOperation = Object.freeze({
    id: 'quote',
    label: label('quote'),
    icon: 'mail',
    readOnly: true,
    params: PIECE_PARAMS,
    async run(p, ctx) {
        await ctx.settled?.();
        return ctx.quote(pieceBody(p, ctx));
    },
});

export const sendOperation = Object.freeze({
    id: 'send',
    label: label('send'),
    icon: 'mail',
    params: PIECE_PARAMS,
    async run(p, ctx) {
        // The price the person agrees to is asked for now, for these values and the piece as it is written now.
        const quote = await quoteOperation.run(p, ctx);
        if (!(await ctx.confirm(quote)))
            throw Object.assign(Error(say(ctx, 'notConfirmed')), { human: true });
        // Sent once. An unknown outcome is never sent again here: the person reads the piece first.
        return answered(() => ctx.send(pieceBody(p, ctx)));
    },
});

const text = (field, need) => `^${need ? '(?=.*\\S)' : ''}[^\\x00-\\x1f]{${need ? 1 : 0},${LIMITS[field]}}$`;

export const forwardOperation = Object.freeze({
    id: 'forward',
    label: label('forward'),
    icon: 'mail',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: text('name', true), description: 'Who receives it.' },
            company: { type: 'string', pattern: text('company'), default: '', description: 'A company or an organisation at that address.' },
            line1: { type: 'string', pattern: text('line1', true), description: 'The street address.' },
            line2: { type: 'string', pattern: text('line2'), default: '', description: 'A second line of the street address (a suite, a floor).' },
            city: { type: 'string', pattern: text('city', true), description: 'The city or town.' },
            region: { type: 'string', pattern: text('region'), default: '', description: 'A state, province or county. Needed for US, CA and AU.' },
            postalCode: { type: 'string', pattern: text('postalCode'), default: '', description: 'Needed for every country that has postal codes. US: a ZIP code (12345 or 12345-6789).' },
            country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'A two-letter ISO code in capitals (US, GB, DE).' },
            phone: { type: 'string', pattern: '^\\+[1-9]\\d{6,14}$', 'x-widget': 'tel', description: 'The E.164 number the carrier may call about the delivery (+15125550111).' },
        },
        required: ['name', 'line1', 'city', 'country', 'phone'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return answered(() => ctx.forward({ to: forwardAddress(p), phone: p.phone }));
    },
});

/** The `to` of a forward's body from its params: each field trimmed, an empty one left out. */
export function forwardAddress(p) {
    return Object.fromEntries(POSTAL_ADDRESS.map(k => [k, (p[k] ?? '').trim()]).filter(([, v]) => v));
}

export const rentMailboxOperation = Object.freeze({
    id: 'rentMailbox',
    label: label('rentMailbox'),
    icon: 'mail',
    params: {
        type: 'object',
        properties: {
            // The route puts the code in capitals before it checks it.
            location: { type: 'string', pattern: '^[A-Za-z0-9]{2,8}$', description: 'The provider\'s location code (SFO1, ATL3 …).' },
            label: { type: 'string', default: '', description: 'The account\'s own name for the mailbox.' },
        },
        required: ['location'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return answered(() => ctx.rent({ location: p.location, label: p.label?.trim() || null }));
    },
});

export const POSTAL_OPERATIONS = [quoteOperation, sendOperation, forwardOperation, rentMailboxOperation];

// ── what the postal pane shows (docs/postal.md § the postal pane) ─────────────────────────────────────────────────

/** The mailbox's folders, in the order the left dock lists them. */
export const POSTAL_FOLDERS = ['inbox', 'drafts', 'sent', 'returned'];
/** Where new letters and postcards start, in the account's drive (beside postal/outbound/ and postal/inbox/). */
export const POSTAL_DRAFTS = 'postal/drafts';
/** The steps a sent piece passes, in order (docs/postal.md § states of a piece). */
export const TRACK_STEPS = ['queued', 'submitted', 'in_transit', 'out_for_delivery', 'delivered'];
/** States that end a piece before or instead of delivery. */
export const TRACK_ENDS = ['returned', 'refused', 'canceled', 'unknown'];
/** The folder a sent piece is listed in. */
export const folderOfPiece = state => state === 'returned' ? 'returned' : 'sent';

/**
 * A piece's tracking as the pane draws it: each step of TRACK_STEPS with the time a record first gave it (null: not
 * reached), and `end` when the piece stopped elsewhere. A step is `done` when the piece reached it or a later step:
 * providers skip steps (standard mail has no delivery scan), so a later state proves the earlier ones.
 */
export function trackingSteps(records, state) {
    const at = {};
    for (const r of records ?? []) {
        const s = r.state ?? (r.kind === 'piece' ? 'queued' : null);
        if (s && !(s in at)) at[s] = r.at;
    }
    const reached = Math.max(-1, ...TRACK_STEPS.map((s, i) => s in at || s === state ? i : -1));
    return {
        steps: TRACK_STEPS.map((s, i) => ({ state: s, at: at[s] ?? null, done: i <= reached, current: s === state })),
        end: TRACK_ENDS.includes(state) ? { state, at: at[state] ?? null } : null,
    };
}

const US_ZIP = /^\d{5}(-\d{4})?$/;
const REGION_NEEDED = ['US', 'CA', 'AU'];
/**
 * What the postal pane says about an address while it is typed: { field: code }, empty when it looks right. Codes:
 * `required`, `tooLong`, `control`, `country` (two capitals), `region` (US, CA, AU), `zip` (a US ZIP code). A guide,
 * not the rule: it never refuses what the worker's `postalAddressProblem` takes (tests/workbench/postal-operations),
 * and the worker refuses what it misses (a postal code in a country that has them) with its own words.
 */
export function addressIssues(a = {}) {
    const issues = {}, v = k => String(a[k] ?? '');
    for (const [k, max] of Object.entries(LIMITS)) {
        if ([...v(k)].length > max) issues[k] = 'tooLong';
        else if (/[\u0000-\u001f]/.test(v(k))) issues[k] = 'control';
    }
    for (const k of ['name', 'line1', 'city'])
        if (!issues[k] && !v(k).trim()) issues[k] = 'required';
    const country = v('country');
    if (!country.trim()) issues.country = 'required';
    else if (!/^[A-Z]{2}$/.test(country)) issues.country = 'country';
    if (REGION_NEEDED.includes(country) && !issues.region && !v('region').trim()) issues.region = 'region';
    if (country === 'US' && !issues.postalCode && !US_ZIP.test(v('postalCode'))) issues.postalCode = 'zip';
    return issues;
}

const COUNTRY_NAMES = { USA: 'US', 'UNITED STATES': 'US', 'UNITED STATES OF AMERICA': 'US', UK: 'GB', 'UNITED KINGDOM': 'GB', 'GREAT BRITAIN': 'GB', ENGLAND: 'GB', CANADA: 'CA', GERMANY: 'DE', DEUTSCHLAND: 'DE', FRANCE: 'FR', AUSTRALIA: 'AU', JAPAN: 'JP', SPAIN: 'ES', ITALY: 'IT', MEXICO: 'MX' };
/**
 * A postal address from an address-book card (graph-formats.js `vcardRows`: `name`, `org` and the card's ADR as
 * `address`). A country written as a name becomes its two-letter code when it is a common one; any other stays as
 * written, so `addressIssues` says what to fix. → null when the card has no street address.
 */
export function addressFromCard(row) {
    const adr = row?.address;
    if (!adr || !(adr.street || adr.city)) return null;
    const [line1, ...rest] = String(adr.street ?? '').split('\n').map(s => s.trim()).filter(Boolean);
    const country = String(adr.country ?? '').trim();
    const code = /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : COUNTRY_NAMES[country.toUpperCase()] ?? country;
    const out = { name: row.name ?? '', company: row.org ?? '', line1: line1 ?? '', line2: [adr.ext, ...rest, adr.pobox].filter(Boolean).join(', '), city: adr.city ?? '', region: adr.region ?? '', postalCode: adr.postalCode ?? '', country: code };
    return Object.fromEntries(Object.entries(out).filter(([, x]) => x));
}

const OWNER = { type: 'string', pattern: '\\S', description: 'An organisation id, to act for that organisation. Absent: your own account.' };

/**
 * How an agent quotes and sends a piece: the platform's `postal_quote` and `postal_send` take the piece (`source`) and
 * the account beside the params.
 */
export const POSTAL_PIECE_AGENT = {
    prefix: 'postal', root: POSTAL_ROOT, messages: POSTAL_MESSAGES,
    target: {
        properties: {
            source: { type: 'string', pattern: '\\S', description: 'Path of the piece in the account\'s files: a <name>.letter.tsx — export default () => (<letter><to name line1 city region postalCode country /><from … /><paragraph text="…" /></letter>) — or a 4x6 <name>.postcard.tsx — export default () => (<postcard><to … /><from … /><front image="Photo.jpg" /><paragraph text="the message" /></postcard>), the front image a JPEG or RGB PNG relative to the postcard\'s folder.' },
            ownerId: OWNER,
        },
        required: ['source'],
    },
    note: 'The price is in micro-USD (1 USD = 1,000,000). An agent sends only under a postal grant its account made (perDay, dailySpendMicros, countries); a refusal names what is missing. A piece is recorded in postal/outbound/<piece>/ before the provider is asked and is never sent a second time: an answer with state "unknown" means it may have been mailed, so read its status (postal_status) before you send again.',
};

/** How an agent forwards a received piece: the platform's `postal_forward` takes the mailbox and the piece beside the address. */
export const POSTAL_MAIL_AGENT = {
    prefix: 'postal', root: POSTAL_ROOT, messages: POSTAL_MESSAGES,
    target: {
        properties: {
            mailbox: { type: 'string', pattern: '\\S', description: 'The mailbox that received the piece: its id (postal_inbox gives it).' },
            piece: { type: 'string', pattern: '\\S', description: 'The received piece: its id (postal_inbox with the mailbox gives it).' },
        },
        required: ['mailbox', 'piece'],
    },
    note: 'Recorded first. Needs a postal grant. A provider that cannot forward answers provider_cannot. An answer with state "unknown" means the request may have reached the provider: read the mailbox before you ask again.',
};

/**
 * This module as the shell's index lists it (./declared.js). The three agent tools are the platform's (no `host`);
 * renting a mailbox has none.
 */
export const POSTAL = {
    root: POSTAL_ROOT, messages: POSTAL_MESSAGES, operations: POSTAL_OPERATIONS,
    agents: [{ op: quoteOperation, agent: POSTAL_PIECE_AGENT }, { op: sendOperation, agent: POSTAL_PIECE_AGENT }, { op: forwardOperation, agent: POSTAL_MAIL_AGENT }],
};
