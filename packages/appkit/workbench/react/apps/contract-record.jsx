/**
 * A market contract record (`<name>.contract.tsx`, docs/formats.md § a contract record in code), read-only. The record
 * is signed: no app edits it, and the api worker is its one writer. This view reads the code through the SDK's reader
 * (`runCodeDocument`, the code sandbox) and shows
 *
 *   the lifecycle     offered and signed from the record's own signatures; delivered, accepted or disputed from the
 *                     platform's contract of the same id, when this page has a platform account that is a party to it
 *   the terms         what the parties signed, as written (the subject, the price, the rail, the licence …)
 *   the money         the price the terms state, and the escrow the platform holds for the contract
 *   the parties       each principal, its role and when it signed, and whether its signature verifies: checked here
 *                     against the principal's published public keys (`GET /principals/:id/keys`, anonymous) with the
 *                     core's `verifyContract`, so the verdict is the arbitrator's, not a claim of this page
 *   the links         the contract and its listing in the marketplace, and its thread
 *
 * "open the code" opens the file in the code editor: a person or an agent edits a record as text there, and the code
 * refuses an edit a signature covers.
 */
import { createElement as h, useEffect, useState } from 'react';
import { navigateTo } from 'next/navigation';
import { services } from '@/lib/api';
import { runCodeDocument } from '../../../../domain/document/code/documents.ts';
import { verifyContractSignatures as verifyContract } from '@commandagi/primitives/contract-verify';
import { loadPlatform } from '../platform.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { pillButtonSmall as small } from '../fields.js';

const dec = new TextDecoder();
const when = ms => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toLocaleString() : '—');

// ── signatures, checked against the published keys ──────────────────────────────────────────────────────────────

const b64url = s => {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
    return Uint8Array.from(b, c => c.charCodeAt(0));
};
/** `ed25519:<key id>:<signature, base64url>` (api-worker principal-keys.ts), or null. */
function parseSig(sig) {
    const m = /^ed25519:([^:]+):([A-Za-z0-9_-]+)$/.exec(String(sig ?? ''));
    if (!m) return null;
    try { return { keyId: m[1], signature: b64url(m[2]) }; }
    catch { return null; }
}
/**
 * A verifier for `verifyContract`: the key the signature names must be one the principal published, and the signature
 * must verify under it. `unchecked` collects the principals whose keys could not be read (no platform here): their
 * signatures are not judged, which is a different answer from "does not verify".
 */
function keyVerifier(unchecked) {
    const keys = new Map();
    const keysOf = by => {
        if (!keys.has(by))
            keys.set(by, fetch(`/platform/v1/principals/${encodeURIComponent(by)}/keys`, { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null)).then(j => (Array.isArray(j?.keys) ? j.keys : null), () => null));
        return keys.get(by);
    };
    return async (message, sig, by) => {
        const parsed = parseSig(sig);
        if (!parsed) return { ok: false };
        const published = await keysOf(by);
        if (!published) { unchecked.add(by); return { ok: false }; }
        const key = published.find(k => k.id === parsed.keyId);
        if (!key) return { ok: false };
        try {
            const pub = await crypto.subtle.importKey('raw', b64url(key.publicKey), { name: 'Ed25519' }, false, ['verify']);
            const ok = await crypto.subtle.verify({ name: 'Ed25519' }, pub, parsed.signature, new TextEncoder().encode(message));
            return ok ? { ok, custody: key.custody === 'principal' ? 'principal' : 'platform' } : { ok };
        }
        catch { return { ok: false }; }
    };
}
/** Each party's state: unsigned, attested, unchecked, bad, own (its own key) or held (a key the platform holds). */
function partyStates(doc, verdict, unchecked) {
    const bad = new Set(verdict.problems.filter(p => p.code === 'bad_signature').map(p => p.principal));
    const attested = new Map(verdict.attested.map(a => [a.principal, a]));
    return doc.parties.map(p => {
        const state = !p.sig ? 'unsigned' : attested.has(p.principal) ? 'attested' : unchecked.has(p.principal) ? 'unchecked'
            : bad.has(p.principal) ? 'bad' : verdict.custodial.includes(p.principal) ? 'held' : 'own';
        return { party: p, state, attested: attested.get(p.principal) ?? null };
    });
}
const STATE_WORDS = () => ({
    unsigned: l10n('workbench.ui.contract-sig-unsigned', 'Not signed'),
    attested: l10n('workbench.ui.contract-sig-attested', 'Attested by a panel: this party did not sign'),
    unchecked: l10n('workbench.ui.contract-sig-unchecked', 'Not checked: its public keys could not be read here'),
    bad: l10n('workbench.ui.contract-sig-bad', 'Does not verify'),
    held: l10n('workbench.ui.contract-sig-held', 'Verifies, under a key the platform holds for this party'),
    own: l10n('workbench.ui.contract-sig-own', 'Verifies, under the party\'s own key')
});
const STATE_TONE = { unsigned: 'text-muted', attested: 'text-warn', unchecked: 'text-muted', bad: 'text-bad', held: 'text-warn', own: 'text-good' };
const ROLE_WORDS = () => ({ offeror: l10n('workbench.ui.contract-role-offeror', 'Offeror'), acceptor: l10n('workbench.ui.contract-role-acceptor', 'Acceptor') });

// ── the lifecycle ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * offered → signed → delivered → accepted (or disputed). The record settles the first two; the platform's contract
 * settles the rest. `null` for a step this page cannot know.
 */
function lifecycle(doc, platform) {
    const signed = role => doc.parties.some(p => p.role === role && p.sig);
    const status = platform?.status ?? null;
    const known = !!platform;
    const after = (...s) => (known ? s.includes(status) : null);
    const steps = [
        { id: 'offered', done: signed('offeror') },
        { id: 'signed', done: signed('acceptor') },
        { id: 'delivered', done: known ? !!platform.deliveredAt || after('delivered', 'accepted', 'settled') : null },
        status === 'disputed' ? { id: 'disputed', done: true } : { id: 'accepted', done: after('accepted', 'settled') }
    ];
    return { steps, status };
}
const STEP_WORDS = () => ({
    offered: l10n('workbench.ui.contract-step-offered', 'Offered'),
    signed: l10n('workbench.ui.contract-step-signed', 'Signed'),
    delivered: l10n('workbench.ui.contract-step-delivered', 'Delivered'),
    accepted: l10n('workbench.ui.contract-step-accepted', 'Accepted'),
    disputed: l10n('workbench.ui.contract-step-disputed', 'Disputed')
});

// ── the terms, as written ───────────────────────────────────────────────────────────────────────────────────────

const show = v => (v === null ? 'null' : v === '' ? '""' : typeof v === 'object' ? JSON.stringify(v) : String(v));
function priceWords(price, currency) {
    if (!price || typeof price !== 'object') return show(price);
    if (price.type === 'metered' && price.rate !== undefined)
        return l10n('workbench.ui.contract-price-metered', '{rate} {currency} a {unit}', { rate: price.rate, currency: currency ?? '', unit: price.unit ?? '' });
    if (price.amount !== undefined)
        return l10n('workbench.ui.contract-price-fixed', '{amount} {currency}', { amount: price.amount, currency: currency ?? '' });
    // A flat price is credits, one credit a cent (core/marketplace.ts FlatPrice), so in USD it is the price over 100.
    if (price.type === 'flat' && Number.isFinite(price.price))
        return String(currency ?? '').toLowerCase() === 'usd'
            ? new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(price.price / 100)
            : l10n('workbench.ui.contract-price-credits', '{credits} credits', { credits: price.price.toLocaleString() });
    return show(price);
}
/** `{ startsAt, endsAt }` (ms) as the two dates. */
function scheduleWords(s) {
    if (!s || typeof s !== 'object' || !Number.isFinite(s.startsAt)) return show(s);
    const day = t => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    return Number.isFinite(s.endsAt) ? l10n('workbench.ui.contract-schedule-span', '{from} to {to}', { from: day(s.startsAt), to: day(s.endsAt) }) : l10n('workbench.ui.contract-schedule-from', 'From {from}', { from: day(s.startsAt) });
}
function subjectWords(s) {
    if (!s || typeof s !== 'object') return show(s);
    return [s.kind, s.resourceType && s.resourceId ? `${s.resourceType} ${s.resourceId}` : s.resourceId].filter(Boolean).join(' · ');
}
/** The terms a person reads first, then every other one as written. */
function termRows(terms) {
    const first = {
        title: [l10n('workbench.ui.contract-term-title', 'Title'), show(terms.title)],
        subject: [l10n('workbench.ui.contract-term-subject', 'Subject'), subjectWords(terms.subject)],
        description: [l10n('workbench.ui.contract-term-description', 'Description'), show(terms.description)],
        price: [l10n('workbench.ui.contract-term-price', 'Price'), priceWords(terms.price, terms.currency)],
        currency: [l10n('workbench.ui.contract-term-currency', 'Currency'), show(terms.currency)],
        takeRateBps: [l10n('workbench.ui.contract-term-take-rate', 'Platform take'), typeof terms.takeRateBps === 'number' ? `${terms.takeRateBps / 100}%` : show(terms.takeRateBps)],
        settlementRail: [l10n('workbench.ui.contract-term-rail', 'Settlement rail'), show(terms.settlementRail)],
        capacity: [l10n('workbench.ui.contract-term-capacity', 'Capacity'), show(terms.capacity)],
        license: [l10n('workbench.ui.contract-term-license', 'Licence'), show(terms.license)],
        schedule: [l10n('workbench.ui.contract-term-schedule', 'Schedule'), scheduleWords(terms.schedule)],
        predicate: [l10n('workbench.ui.contract-term-predicate', 'Settles when'), terms.predicate && typeof terms.predicate === 'object' ? [terms.predicate.formalism, terms.predicate.specHash].filter(Boolean).join(' · ') : show(terms.predicate)]
    };
    const rows = Object.entries(first).filter(([key]) => terms[key] !== undefined && terms[key] !== null).map(([key, [label, value]]) => ({ key, label, value }));
    for (const [key, value] of Object.entries(terms))
        if (!(key in first)) rows.push({ key, label: key, value: Array.isArray(value) && value.every(v => typeof v === 'string') ? value.join(', ') : show(value) });
    return rows;
}

// ── the view ─────────────────────────────────────────────────────────────────────────────────────────────────────

const Section = ({ title, id, children }) => h('section', { className: 'border-line border-t py-3', 'data-contract-section': id },
    h('h3', { className: 'text-text-soft pb-2 text-xs font-medium' }, title), children);
const Row = ({ label, children, ...rest }) => h('div', { className: 'grid grid-cols-[minmax(7rem,30%)_1fr] gap-3 py-0.5 text-sm', ...rest },
    h('span', { className: 'text-muted' }, label), h('span', { className: 'text-text min-w-0 break-words' }, children));

export default function ContractRecordApp(props) {
    const [state, setState] = useState(null);
    const [tick, setTick] = useState(0);
    // A change to the file from elsewhere (the api worker's countersignature, a text edit) is read again.
    useEffect(() => props.watchFile?.(() => setTick(n => n + 1)), [props.watchFile]);
    useEffect(() => {
        let alive = true;
        void (async () => {
            const text = dec.decode(await props.source.read());
            let doc;
            try { doc = (await runCodeDocument(props.fileName, text)).doc; }
            catch (e) { return alive && setState({ error: e.message }); }
            if (!doc || !Array.isArray(doc.parties) || !doc.terms)
                return alive && setState({ error: l10n('workbench.ui.contract-not-a-record', 'The code does not declare a contract record') });
            if (alive) setState({ doc, verdict: null, platform: undefined });
            const unchecked = new Set();
            const verdict = await verifyContract(doc, keyVerifier(unchecked)).catch(() => null);
            // The platform's contract of the same id: its delivery, acceptance, dispute and escrow. Only a party sees it.
            const link = await loadPlatform();
            const platform = link.state === 'linked' && doc.id
                ? await services.contract(link.account.id, doc.id).then(r => r?.contract ?? null, () => null) : null;
            if (alive) setState({ doc, verdict, unchecked, platform, linked: link.state === 'linked' });
        })();
        return () => { alive = false; };
    }, [props.source, props.fileName, tick]);

    const openCode = () => props.onOpenPart?.(props.fileName, 'code');
    // The header's one tool: a glyph, its words its name and its tooltip (docs/regions.md § toolbars are icons).
    const codeLabel = l10n('workbench.ui.open-the-code', 'Open the code');
    const codeButton = h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 shrink-0 place-items-center rounded', onClick: openCode, 'aria-label': codeLabel, title: codeLabel, 'data-open-code': '' }, h(Icons.Code, { className: 'h-4 w-4' }));
    if (state === null) return h('p', { className: 'text-muted p-4 text-sm' }, l10n('workbench.ui.reading', 'Reading…'));
    if (state.error) return h('div', { className: 'p-4' },
        h('p', { role: 'alert', className: 'text-bad pb-2 text-sm' }, l10n('workbench.ui.contract-does-not-read', 'This contract record does not read: {message}', { message: state.error })), codeButton);

    const { doc, verdict, unchecked, platform } = state;
    const terms = doc.terms;
    const steps = STEP_WORDS(), roles = ROLE_WORDS(), sigs = STATE_WORDS();
    const life = lifecycle(doc, platform);
    const parties = verdict ? partyStates(doc, verdict, unchecked) : doc.parties.map(p => ({ party: p, state: null }));
    const problems = verdict?.problems.filter(p => !['unsigned', 'bad_signature'].includes(p.code)) ?? [];
    const listingId = platform?.listingId ?? (doc.parties.every(p => p.role === 'offeror') ? doc.id : null);
    const thread = platform ? platform.coordinationThreadId ?? (platform.role === 'provider' ? platform.providerThreadId : platform.customerThreadId) : null;
    const go = path => navigateTo(path, { beside: true });
    const escrow = !platform ? null
        : ['signed', 'active', 'delivered', 'disputed'].includes(platform.status) ? l10n('workbench.ui.contract-escrow-held', '{amount} credits held in escrow', { amount: platform.amountCents })
            : ['accepted', 'settled'].includes(platform.status) ? l10n('workbench.ui.contract-escrow-released', '{amount} credits released to the provider', { amount: platform.amountCents })
                : platform.status === 'cancelled' ? l10n('workbench.ui.contract-escrow-returned', 'Nothing held: the contract was cancelled')
                    : l10n('workbench.ui.contract-escrow-none', 'Nothing held until both parties sign');

    return h('div', { className: 'h-full overflow-auto', 'data-contract-record': doc.id ?? '' },
        h('div', { className: 'mx-auto max-w-3xl px-4 py-4' },
            h('header', { className: 'flex items-start gap-3 pb-3' },
                h('div', { className: 'min-w-0 flex-1' },
                    h('h2', { className: 'text-text-strong truncate text-lg font-medium' }, terms.title || doc.id),
                    h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.contract-made-at', 'Contract {id} · made {at}', { id: doc.id ?? '—', at: when(doc.createdAt) }))),
                codeButton),
            h('p', { className: 'text-muted pb-3 text-xs', 'data-read-only': '' }, l10n('workbench.ui.contract-read-only', 'A signed record: no app edits it. Its signatures cover the terms, so a changed term would no longer verify; a new bargain is a new contract.')),

            h(Section, { id: 'lifecycle', title: l10n('workbench.ui.contract-lifecycle', 'Lifecycle') },
                h('ol', { className: 'flex flex-wrap items-center gap-1.5 text-xs' }, life.steps.map((s, i) => h('li', {
                    key: s.id, 'data-step': s.id, 'data-state': s.done === null ? 'unknown' : s.done ? 'done' : 'pending',
                    className: `rounded-full border px-2 py-0.5 ${s.done ? (s.id === 'disputed' ? 'border-bad text-bad' : 'border-good text-good') : 'border-line text-muted'}`
                }, `${i + 1}. ${steps[s.id]}`))),
                h('p', { className: 'text-muted pt-1.5 text-xs' }, platform ? l10n('workbench.ui.contract-platform-status', 'The platform says: {status}', { status: platform.status })
                    : state.linked ? l10n('workbench.ui.contract-platform-none', 'Delivery and acceptance are kept by the platform, and it has no contract {id} that your account is a party to', { id: doc.id ?? '' })
                        : l10n('workbench.ui.contract-platform-off', 'Delivery and acceptance are kept by the platform; this page has no platform account to ask'))),

            h(Section, { id: 'terms', title: l10n('workbench.ui.contract-terms', 'Terms') },
                termRows(terms).map(r => h(Row, { key: r.key, label: r.label, 'data-term': r.key }, r.value))),

            h(Section, { id: 'money', title: l10n('workbench.ui.contract-money', 'Amounts and escrow') },
                h(Row, { label: l10n('workbench.ui.contract-term-price', 'Price'), 'data-money': 'price' }, priceWords(terms.price, terms.currency)),
                h(Row, { label: l10n('workbench.ui.contract-escrow', 'Escrow'), 'data-money': 'escrow' }, escrow ?? l10n('workbench.ui.contract-escrow-unknown', 'Kept by the platform; not read here'))),

            h(Section, { id: 'parties', title: l10n('workbench.ui.contract-parties', 'Parties and signatures') },
                h('ul', { className: 'flex flex-col gap-2' }, parties.map(({ party: p, state: s, attested }, i) => h('li', {
                    key: `${p.principal}-${i}`, 'data-party': p.principal, 'data-role': p.role, 'data-verified': s ?? 'checking', className: 'border-line rounded border px-3 py-2'
                },
                    h('div', { className: 'flex flex-wrap items-baseline gap-x-2 text-sm' },
                        h('span', { className: 'text-text-strong font-medium' }, p.principal),
                        h('span', { className: 'text-muted text-xs' }, roles[p.role] ?? p.role),
                        h('span', { className: `ml-auto text-xs ${s ? STATE_TONE[s] : 'text-muted'}` }, s ? sigs[s] : l10n('workbench.ui.contract-sig-checking', 'Checking the signature…'))),
                    p.actedBy ? h(Row, { label: l10n('workbench.ui.contract-acted-by', 'Acted by') }, p.actedBy) : null,
                    p.agent ? h(Row, { label: l10n('workbench.ui.contract-agent', 'Agent') }, p.agent) : null,
                    attested ? h(Row, { label: l10n('workbench.ui.contract-attested-by', 'Attested by') }, `${attested.attestedBy} · ${attested.attestationRef}`) : null,
                    h(Row, { label: l10n('workbench.ui.contract-signed-at', 'Signed') }, p.sig ? when(p.signedAt) : '—'),
                    p.sig ? h(Row, { label: l10n('workbench.ui.contract-signature', 'Signature') }, h('code', { className: 'text-xs', title: p.sig }, p.sig.length > 48 ? `${p.sig.slice(0, 48)}…` : p.sig)) : null))),
                problems.length ? h('ul', { className: 'text-warn list-disc pl-4 pt-2 text-xs', 'data-contract-problems': '' }, problems.map((p, i) => h('li', { key: i }, [p.code, p.principal].filter(Boolean).join(': ')))) : null),

            h(Section, { id: 'links', title: l10n('workbench.ui.contract-related', 'Related') },
                h('div', { className: 'flex flex-wrap gap-1.5' },
                    doc.id ? h('button', { type: 'button', className: small, onClick: () => go(`/app/marketplace/contracts/${encodeURIComponent(doc.id)}`) }, l10n('workbench.ui.contract-in-marketplace', 'The contract in the marketplace')) : null,
                    listingId ? h('button', { type: 'button', className: small, onClick: () => go(`/app/marketplace/services/${encodeURIComponent(listingId)}`) }, l10n('workbench.ui.contract-listing', 'Its listing')) : null,
                    thread ? h('button', { type: 'button', className: small, onClick: () => go(`/run/${encodeURIComponent(thread)}`) }, l10n('workbench.ui.contract-thread', 'Its thread')) : null))));
}
