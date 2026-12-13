/**
 * A COMPANY'S GOVERNANCE, COMPLIANCE, IP AND INSURANCE (docs/company-substrate.md § governance, compliance, IP and
 * insurance; docs/formats.md § companies). The company file (`<Name>.company.tsx`) declares the small facts inline,
 * each with a ref to its document:
 *
 *   governance   { seats: [{ body, title, holder, start?, end?, appointedBy? }] }
 *   compliance   { horizon?, obligations: [{ id, name, due, every?, … }],
 *                  evidence: [{ obligation, due, done?, file?, note? }] }
 *   ip           { assets: [{ kind, stage, title, jurisdiction?, number?, filed?, registered?, owner?, file? }],
 *                  assignments: [{ person, file?, signed? }] }
 *   insurance    { policies: [{ kind, carrier, number?, start, end, limit?, currency?, file?, broker? }] }
 *
 * A vote is a `{ holder, choice, signed?, evidence? }` of a paper (./company-papers.js) of a resolution's kind (a board
 * or stockholder consent, a resolution, minutes): the paper names its `body`, `threshold` and, at a meeting, `quorum`.
 *
 * Everything else is computed on view and never written: who sits on a body on a day, a resolution's tally, the
 * compliance register (what the jurisdiction catalog, the company's business codes, its own obligations, its IP and its
 * policies make due, each with its evidence and a status), and what needs attention.
 *
 * THE HONESTY RULE. A status is `met` only when a row of the register names a file and that file is there. Without it,
 * an obligation is `open` (not due yet), `overdue` (its day passed) or `unknown` (the files do not settle whether it
 * applies or when). A resolution is `adopted` only when the votes that carry it are signed by a file that is there.
 * Nothing here is legal advice, and nothing here files, pays, signs or sends anything.
 *
 * Pure: no DOM, no storage, no network. `exists(path)` answers whether a drive path is a file; refs are resolved from
 * the company file's folder with ./company.js `resolveRef`.
 */
import { resolveRef, validDate, parseDate, ymd, addDays, deadlines } from './company.js';
import { jurisdictionChain, IP_KINDS, IP_STAGES } from './jurisdictions.js';
import { isUnknown } from './facts.js';

export const SEAT_BODIES = Object.freeze(['board', 'officers', 'members', 'stockholders', 'committee']);
/** The paper kinds a vote is recorded on (./company-papers.js `PAPER_KINDS`). */
export const RESOLUTION_PAPERS = Object.freeze(['board-consent', 'stockholder-consent', 'resolution', 'minutes']);
export const THRESHOLDS = Object.freeze(['majority-of-votes', 'majority-of-seats', 'two-thirds-of-seats', 'unanimous']);
export const CHOICES = Object.freeze(['for', 'against', 'abstain']);
export const EVERY = Object.freeze(['month', 'quarter', 'year']);
export const POLICY_KINDS = Object.freeze(['general-liability', 'professional', 'directors-and-officers', 'cyber', 'workers-compensation', 'property', 'product', 'aviation', 'auto', 'key-person', 'umbrella', 'other']);
export { IP_KINDS, IP_STAGES };
export const STATUSES = Object.freeze(['met', 'open', 'overdue', 'unknown']);

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const optional = (v, ok) => v === undefined || v === null || ok(v);
/** A principal a seat or a vote may name instead of a card: an account or an agent (agents are principals). */
const PRINCIPAL = /^(user|agent):\S+$/;

// ── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The problems with the company's governance, compliance, IP and insurance (empty: valid), as sentences. */
export function validateGovernance(c, raw = c) {
    const out = [];
    if (!plain(c)) return out;
    const dates = (o, at, keys) => { for (const k of keys) if (!optional(o[k], validDate)) out.push(`${at} ${k} must be a date (YYYY-MM-DD).`); };
    if (c.governance !== undefined) {
        const g = c.governance;
        if (!plain(g)) out.push('governance must be an object.');
        else {
            (Array.isArray(g.seats) ? g.seats : (out.push('governance.seats must be a list.'), [])).forEach((s, i) => {
                const at = `seat ${i + 1}`;
                if (!plain(s)) return void out.push(`${at} must be an object.`);
                if (!text(s.body)) out.push(`${at} must name its body (${SEAT_BODIES.join(', ')} or a committee's name).`);
                if (!text(s.title)) out.push(`${at} must have a title (director, chair, CEO …).`);
                if (!text(s.holder)) out.push(`${at} must name its holder: a card ref, user:<id> or agent:<address>.`);
                dates(s, at, ['start', 'end']);
                if (validDate(s.start) && validDate(s.end) && s.end < s.start) out.push(`${at} ends before it starts.`);
                if (!optional(s.appointedBy, text)) out.push(`${at} appointedBy must be a ref to its resolution.`);
            });
        }
    }
    if (c.compliance !== undefined) {
        const k = c.compliance;
        if (!plain(k)) out.push('compliance must be an object.');
        else {
            if ('industries' in k) out.push('compliance has no industries: the company\'s industry is its codes (codes: ["naics:541370"]).');
            if (k.horizon !== undefined && !/^\s*\d{1,3}\s+(day|week|month|year)s?\s*$/i.test(String(k.horizon))) out.push('compliance.horizon must be a term ("18 months", "2 years").');
            const seen = new Set();
            (Array.isArray(k.obligations) ? k.obligations : (out.push('compliance.obligations must be a list.'), [])).forEach((o, i) => {
                const at = `obligation ${i + 1}`;
                if (!plain(o)) return void out.push(`${at} must be an object.`);
                if (!/^[a-z0-9][a-z0-9-]*$/.test(o.id ?? '')) out.push(`${at} id must be lowercase letters, digits and hyphens.`);
                else if (seen.has(o.id)) out.push(`${at} id "${o.id}" is used twice.`);
                seen.add(o.id);
                if (!text(o.name)) out.push(`${at} must have a name.`);
                if (!validDate(o.due) && !isUnknown(raw?.compliance?.obligations?.[i]?.due)) out.push(`${at} due must be a date (YYYY-MM-DD), or unknown with why.`);
                if (!optional(o.every, v => EVERY.includes(v))) out.push(`${at} every must be one of ${EVERY.join(', ')}.`);
            });
            (Array.isArray(k.evidence) ? k.evidence : (out.push('compliance.evidence must be a list.'), [])).forEach((e, i) => {
                const at = `evidence ${i + 1}`;
                if (!plain(e)) return void out.push(`${at} must be an object.`);
                if (!text(e.obligation)) out.push(`${at} must name the obligation's key in the register.`);
                if (!validDate(e.due)) out.push(`${at} due must be the date it settles (YYYY-MM-DD).`);
                dates(e, at, ['done']);
                if (!optional(e.file, text)) out.push(`${at} file must be a ref to the evidence.`);
            });
        }
    }
    if (c.ip !== undefined) {
        const p = c.ip;
        if (!plain(p)) out.push('ip must be an object.');
        else {
            (Array.isArray(p.assets) ? p.assets : (out.push('ip.assets must be a list.'), [])).forEach((a, i) => {
                const at = `IP asset ${i + 1}`;
                if (!plain(a)) return void out.push(`${at} must be an object.`);
                if (!IP_KINDS.includes(a.kind)) out.push(`${at} kind must be one of ${IP_KINDS.join(', ')}.`);
                if (!optional(a.stage, v => IP_STAGES.includes(v))) out.push(`${at} stage must be one of ${IP_STAGES.join(', ')}.`);
                if (!text(a.title)) out.push(`${at} must have a title.`);
                if (a.claimants !== undefined && (!Array.isArray(a.claimants) || !a.claimants.every(text))) out.push(`${at} claimants must be a list of names.`);
                dates(a, at, ['filed', 'registered', 'expires']);
            });
            (Array.isArray(p.assignments) ? p.assignments : (out.push('ip.assignments must be a list.'), [])).forEach((a, i) => {
                const at = `assignment ${i + 1}`;
                if (!plain(a)) return void out.push(`${at} must be an object.`);
                if (!text(a.person)) out.push(`${at} must name the person: a ref to their card.`);
                dates(a, at, ['signed']);
            });
        }
    }
    if (c.insurance !== undefined) {
        const s = c.insurance;
        if (!plain(s)) out.push('insurance must be an object.');
        else (Array.isArray(s.policies) ? s.policies : (out.push('insurance.policies must be a list.'), [])).forEach((p, i) => {
            const at = `policy ${i + 1}`;
            if (!plain(p)) return void out.push(`${at} must be an object.`);
            if (!POLICY_KINDS.includes(p.kind)) out.push(`${at} kind must be one of ${POLICY_KINDS.join(', ')}.`);
            if (!text(p.carrier)) out.push(`${at} must name its carrier.`);
            if (!validDate(p.start) || !validDate(p.end)) out.push(`${at} start and end must be dates (YYYY-MM-DD).`);
            else if (p.end <= p.start) out.push(`${at} ends before it starts.`);
            if (!optional(p.currency, v => /^[A-Z]{3}$/.test(v))) out.push(`${at} currency must be an ISO 4217 code.`);
        });
    }
    // The votes on the company's papers (the papers themselves are ./company-papers.js's).
    (Array.isArray(c.papers) ? c.papers : []).forEach((paper, i) => {
        if (!plain(paper)) return;
        const at = `paper ${i + 1}`, votes = paper.votes ?? [];
        if (paper.threshold !== undefined && !THRESHOLDS.includes(paper.threshold)) out.push(`${at} threshold must be one of ${THRESHOLDS.join(', ')}.`);
        if (paper.quorum !== undefined && !(paper.quorum === 'majority' || paper.quorum === 'all' || /^[1-9][0-9]*$/.test(String(paper.quorum)))) out.push(`${at} quorum must be majority, all or a number of seats.`);
        if (votes.length && !RESOLUTION_PAPERS.includes(paper.kind)) out.push(`${at} is a ${paper.kind}: votes are recorded on ${RESOLUTION_PAPERS.join(', ')}.`);
        votes.forEach((v, j) => {
            const where = `vote ${j + 1} of ${at}`;
            if (!text(v?.holder)) out.push(`${where} must name its holder.`);
            if (!CHOICES.includes(v?.choice)) out.push(`${where} choice must be one of ${CHOICES.join(', ')}.`);
            if (!optional(v?.signed, validDate)) out.push(`${where} signed must be a date.`);
        });
    });
    return out;
}

// ── refs ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A holder or person ref as one comparable key: a principal as written, a card as its drive path. */
export function holderKey(fromFile, ref) {
    const r = String(ref ?? '').trim();
    if (PRINCIPAL.test(r)) return r;
    const at = resolveRef(fromFile, r);
    return at?.path ?? at?.address ?? r;
}
/** The display name of a holder: a card's file stem, or the principal ref. */
export const holderName = ref => PRINCIPAL.test(String(ref ?? '')) ? String(ref) : String(ref ?? '').split('/').pop().replace(/\.vcf$/i, '');

// ── seats ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The seats of `body` held on `date` (start ≤ date ≤ end; no start is "since before the files", no end "until replaced"). */
export function seatsOn(company, body, date) {
    return (company?.governance?.seats ?? []).filter(s => s.body === body && (!s.start || s.start <= date) && (!s.end || s.end >= date));
}
/** Each seat with its state on `on`: `current`, `ending` (its term ends within `soonDays`), `ended`, `future`. */
export function seatStates(company, { on, soonDays = 60 }) {
    const soon = addDays(on, soonDays);
    return (company?.governance?.seats ?? []).map((s, index) => ({
        ...s, index,
        state: s.start && s.start > on ? 'future' : s.end && s.end < on ? 'ended' : s.end && s.end <= soon ? 'ending' : 'current'
    }));
}

// ── resolutions ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The papers a body votes on: the consents, resolutions and minutes. */
export const resolutionPapers = company => (company?.papers ?? []).map((paper, index) => ({ paper, index })).filter(x => RESOLUTION_PAPERS.includes(x.paper.kind));
/** The body a paper is decided by: its `body`, else what its kind says (a board consent: the board). */
export const bodyOf = paper => paper?.body ?? ({ 'board-consent': 'board', 'stockholder-consent': 'stockholders' })[paper?.kind] ?? null;

/** Whether `n` votes for, of `cast` for-or-against, among `seats` eligible, meet `threshold`. */
function passes(threshold, { yes, no, seats }) {
    switch (threshold) {
        case 'majority-of-votes': return yes > no;
        case 'majority-of-seats': return yes * 2 > seats;
        case 'two-thirds-of-seats': return yes * 3 >= seats * 2;
        case 'unanimous': return seats > 0 && yes === seats;
        default: return null;
    }
}
function quorate(quorum, present, seats) {
    if (quorum === 'majority') return present * 2 > seats;
    if (quorum === 'all') return present === seats;
    if (/^[1-9][0-9]*$/.test(String(quorum ?? ''))) return present >= Number(quorum);
    return null;
}

/**
 * A resolution's tally, as the files count it: who could vote (the seats of its body on its `effective` date), how
 * each voted, which votes are signed (an `evidence` file that is there; minutes whose file is there stand for every
 * vote cast at the meeting), and its state:
 *
 *   draft      no vote yet
 *   adopted    the signed votes meet its threshold (and, at a meeting, its quorum)
 *   failed     a meeting whose counted votes do not carry it
 *   open       a written consent not yet carried by its signatures
 *   unknown    the files do not settle it (no body, threshold, seats or date, or votes that would carry it are unsigned)
 *
 * A paper is a meeting's when it is `minutes` or names a `quorum`; else a written consent. Refs are from the company
 * file's folder (`companyPath`). It is the files' count, not a legal opinion.
 */
export function tallyResolution(paper, company, { companyPath, exists = () => false }) {
    const r = paper ?? {}, why = [], body = bodyOf(r), meeting = r.kind === 'minutes' || r.quorum !== undefined;
    const date = r.effective ?? null;
    if (!body) why.push('the paper names no body that decides it');
    if (!date) why.push('the paper has no effective date, so who could vote is unknown');
    const seats = date && body ? seatsOn(company, body, date) : [];
    if (date && body && !seats.length) why.push(`no seat of ${body} is held on ${date}`);
    const eligible = new Map(seats.map(s => [holderKey(companyPath, s.holder), s]));
    const file = ref => { const at = resolveRef(companyPath, ref); return at?.path && exists(at.path) ? at.path : null; };
    const minutes = r.kind === 'minutes' && r.file ? file(r.file) : null;
    if (r.kind === 'minutes' && r.file && !minutes) why.push(`the minutes ${r.file} are not there`);
    const votes = [], strangers = [], seen = new Set();
    for (const v of r.votes ?? []) {
        const key = holderKey(companyPath, v.holder);
        if (!eligible.has(key) || seen.has(key)) { strangers.push(v.holder); continue; }
        seen.add(key);
        const evidence = v.evidence ? file(v.evidence) : null;
        votes.push({ ...v, key, signedBy: evidence ? 'evidence' : minutes ? 'minutes' : null });
    }
    if (strangers.length) why.push(`${strangers.length} vote(s) by someone who holds no seat of ${body} that day, or a second vote, are not counted`);
    const count = list => ({ yes: list.filter(v => v.choice === 'for').length, no: list.filter(v => v.choice === 'against').length, present: list.length, seats: eligible.size });
    const signed = count(votes.filter(v => v.signedBy)), all = count(votes);
    const out = { meeting, body, date, seats: [...eligible.values()], votes, strangers, for: all.yes, against: all.no, abstain: all.present - all.yes - all.no, absent: eligible.size - all.present, unsigned: votes.filter(v => !v.signedBy).map(v => v.holder) };
    if (!votes.length && !strangers.length) return { ...out, state: 'draft', why };
    if (!r.threshold) why.push('the paper states no threshold (its bylaws or agreement say it; the file must too)');
    if (meeting && !r.quorum) why.push('the paper states no quorum');
    if (!date || !body || !eligible.size || !r.threshold || (meeting && !r.quorum)) return { ...out, state: 'unknown', why };
    const carried = s => passes(r.threshold, s) && (!meeting || quorate(r.quorum, s.present, s.seats));
    if (carried(signed)) return { ...out, state: 'adopted', why };
    if (carried(all)) return { ...out, state: 'unknown', why: [...why, `the votes would carry it, but ${out.unsigned.length} of them are not signed by a file that is there`] };
    return { ...out, state: meeting ? 'failed' : 'open', why };
}

// ── what the register lists ───────────────────────────────────────────────────────────────────────────────────────
const monthsLater = (date, n) => { const d = parseDate(date); return ymd(d.y, d.m + n, d.d); };
const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'untitled';
/** An IP asset's key in the register: its jurisdiction and its number, or its title when it has none. */
export const ipKey = a => `ip:${a.jurisdiction ?? 'XX'}:${slug(a.number || a.title)}`;

/** The dates in [from, to] that an IP rule falls due for `asset`, or { unknown }. */
function ipDates(rule, asset, from, to) {
    const base = rule.from === 'filed' ? asset.filed : asset.registered;
    if (!validDate(base)) return { unknown: `the ${rule.from === 'filed' ? 'filing' : 'registration or grant'} date is not recorded` };
    const out = [];
    for (let n = rule.monthsAfter, i = 0; i < 20; n += rule.everyMonths ?? Infinity, i++) {
        if (!Number.isFinite(n)) break;
        const date = monthsLater(base, n);
        // A deadline still in its grace period is listed, so a lapse is never silent.
        const graceEnd = rule.graceMonths ? monthsLater(date, rule.graceMonths) : date;
        if (graceEnd >= from && date <= to) out.push({ date, ...(rule.opensMonthsBefore ? { opens: monthsLater(date, -rule.opensMonthsBefore) } : {}), ...(rule.graceMonths ? { graceUntil: graceEnd } : {}) });
        if (date > to || !rule.everyMonths) break;
    }
    return out;
}
/** The occurrences of a company's own obligation in [from, to]: its `due`, then every `every` after it. */
function ownDates(o, from, to) {
    const step = { month: 1, quarter: 3, year: 12 }[o.every] ?? 0, out = [];
    for (let date = o.due, i = 0; date <= to && i < 400; i++, date = monthsLater(o.due, step * i)) {
        if (date >= from) out.push({ date });
        if (!step) break;
    }
    return out;
}

/**
 * The compliance register: every obligation that falls due in [from, to] (default: a year back to a year ahead of
 * `on`), from the jurisdiction catalog (with the company's business codes, ./company.js `deadlines`), the company's own
 * obligations, the IP rules of each asset's jurisdiction, each policy's renewal, and each engaged person's inventions
 * assignment. Each entry: `{ key, source, name, date, status, why?, evidence?, … }`, sorted by date; the undated last.
 *
 * The evidence is the company's `<Evidence>` elements; `exists(path)` whether a drive path is a file; `catalog` the
 * jurisdiction files by code; `people` what ./company.js `readPeople` read (for the assignments and the conditions).
 */
export function complianceRegister(company, catalog, { on, from = addDays(on, -365), to = addDays(on, 365), companyPath, exists = () => false, people = null }) {
    const entries = [], problems = [];
    const ev = { rows: (company?.compliance?.evidence ?? []).map((e, i) => ({ ...e, index: i })) };
    const used = new Set();
    const fileOf = ref => { const at = resolveRef(companyPath, ref); return at?.path ?? null; };
    /** The status of one dated occurrence from the register's rows: met only with a file that is there. */
    const settle = (e, { applies = 'yes', why = null } = {}) => {
        const row = e.date ? ev.rows.find(r => r.obligation === e.key && (r.due === e.date || r.due === e.movedFrom)) : null;
        if (row) {
            used.add(row);
            const path = row.file ? fileOf(row.file) : null;
            const evidence = { ...row, path, there: !!(path && exists(path)) };
            if (evidence.there) return { ...e, status: 'met', evidence };
            return { ...e, status: 'unknown', evidence, why: row.file ? `the evidence ${row.file} is not there` : 'the evidence names no file' };
        }
        // A filing paper of the occurrence (./company-formation.js: `rule` the obligation, `due` its date) settles it
        // once the authority accepted it and the paper's file is there; submitted is not yet known to be done.
        const filing = e.date ? (company?.papers ?? []).find(f => f?.kind === 'filing' && `${f.jurisdiction}:${f.rule}` === e.key && (f.due === e.date || f.due === e.movedFrom)) : null;
        if (filing && ['submitted', 'accepted'].includes(filing.status)) {
            const path = fileOf(filing.file), evidence = { file: filing.file, path, there: !!(path && exists(path)), by: 'filing', confirmation: filing.confirmation ?? null };
            if (filing.status === 'accepted' && evidence.there) return { ...e, status: 'met', evidence };
            return { ...e, status: 'unknown', evidence, why: filing.status === 'submitted' ? `submitted on ${filing.submitted}; the authority's acceptance is not recorded` : `the filing ${filing.file} is not there` };
        }
        if (applies !== 'yes' || !e.date) return { ...e, status: 'unknown', why: why ?? 'the files do not settle it' };
        // In a grace period a deadline is overdue but not yet lapsed: graceUntil says until when.
        return { ...e, status: e.date < on ? 'overdue' : 'open', ...(why ? { why } : {}) };
    };

    // The catalog's obligations of each jurisdiction, and the industry ones.
    if (company?.entity) {
        const d = deadlines(company, catalog, { from, to, people });
        problems.push(...d.problems);
        for (const x of d.due) entries.push(settle({ key: x.key, source: 'catalog', name: x.name, jurisdiction: x.jurisdiction, authority: x.authority, url: x.url, date: x.date, ...(x.movedFrom ? { movedFrom: x.movedFrom } : {}), note: x.note, sources: x.sources }, { applies: x.applies, why: x.why }));
        for (const x of d.unknown) entries.push({ key: x.key, source: 'catalog', name: x.name, jurisdiction: x.jurisdiction, authority: x.authority ?? null, url: x.url ?? null, date: null, status: 'unknown', why: x.why, sources: x.sources ?? [] });
    }
    else problems.push('the company names no entity: no jurisdiction, so the catalog says nothing is due');

    // The company's own obligations (a certification, a contract's report).
    for (const o of company?.compliance?.obligations ?? [])
        if (!validDate(o.due)) entries.push({ key: `own:${o.id}`, source: 'own', name: o.name, authority: o.authority ?? null, url: o.url ?? null, note: o.note ?? null, date: null, status: 'unknown', why: 'its due date is unknown' });
        else for (const d of ownDates(o, from, to)) entries.push(settle({ key: `own:${o.id}`, source: 'own', name: o.name, authority: o.authority ?? null, url: o.url ?? null, note: o.note ?? null, date: d.date }));

    // Each IP asset's deadlines, from its jurisdiction's rules.
    for (const a of company?.ip?.assets ?? []) {
        if (['lapsed', 'abandoned'].includes(a.stage)) continue;
        let chain = [];
        try { chain = jurisdictionChain(a.jurisdiction, c => catalog[c]); }
        catch { entries.push({ key: `${ipKey(a)}:catalog`, source: 'ip', asset: a.title, name: `the deadlines of ${a.title}`, date: null, status: 'unknown', why: a.jurisdiction ? `the catalog has no file for ${a.jurisdiction}` : 'the asset names no jurisdiction' }); continue; }
        const rules = chain.flatMap(j => (j.ipDeadlines ?? []).map(r => ({ ...r, jurisdiction: j.code }))).filter(r => r.kind === a.kind);
        if (!a.stage) { if (rules.length) entries.push({ key: `${ipKey(a)}:stage`, source: 'ip', asset: a.title, name: `the deadlines of ${a.title}`, date: null, status: 'unknown', why: 'the asset names no stage (provisional, pending, granted, registered)' }); continue; }
        for (const rule of rules.filter(r => r.stages.includes(a.stage))) {
            const dates = ipDates(rule, a, from, to), base = { key: `${ipKey(a)}:${rule.id}`, source: 'ip', asset: a.title, owner: a.owner ?? null, name: `${rule.name}: ${a.title}`, jurisdiction: rule.jurisdiction, authority: rule.authority, url: rule.url, note: rule.note ?? null, sources: rule.sources };
            if (!Array.isArray(dates)) entries.push({ ...base, date: null, status: 'unknown', why: dates.unknown });
            else for (const d of dates) entries.push(settle({ ...base, ...d }));
        }
    }

    // Each policy's renewal: met when another policy of its kind starts by its end (and has its file), else open or overdue.
    const policies = company?.insurance?.policies ?? [];
    for (const p of policies) {
        if (p.end < from || p.end > to) continue;
        const next = policies.find(q => q !== p && q.kind === p.kind && q.start <= p.end && q.end > p.end);
        const key = `insurance:${p.kind}:${slug(p.number || p.carrier)}`, base = { key, source: 'insurance', name: `renew ${p.kind} (${p.carrier})`, date: p.end };
        if (next) {
            const path = next.file ? fileOf(next.file) : null;
            entries.push(path && exists(path) ? { ...base, status: 'met', evidence: { file: next.file, path, there: true, by: 'the next policy' } } : { ...base, status: 'unknown', why: next.file ? `the next policy's document ${next.file} is not there` : 'the next policy names no document' });
        }
        else entries.push(settle(base));
    }

    // Inventions assignments: everyone engaged as an employee or contractor, now, has one with its signed file.
    const assignments = company?.ip?.assignments;
    if (assignments && people)
        for (const person of people.people ?? []) {
            if (!person.active || !person.engagements.some(e => !e.end && ['employee', 'contractor', 'officer'].includes(e.kind))) continue;
            const card = `${String(company.standard?.people ?? '').replace(/\/?$/, '/')}${person.path}`, mine = holderKey(companyPath, card);
            const a = assignments.find(x => holderKey(companyPath, x.person) === mine);
            const base = { key: `assignment:${slug(person.path)}`, source: 'assignment', name: `inventions assignment: ${person.name || person.path}`, date: a?.signed ?? null };
            const path = a?.file ? fileOf(a.file) : null;
            entries.push(!a ? { ...base, status: 'unknown', why: 'no inventions assignment is recorded for this person' }
                : path && exists(path) ? { ...base, status: 'met', evidence: { file: a.file, path, there: true } }
                    : { ...base, status: 'unknown', why: a.file ? `the signed assignment ${a.file} is not there` : 'the assignment names no signed file' });
        }

    for (const r of ev.rows) if (!used.has(r)) problems.push(`evidence ${r.index + 1} names ${r.obligation} due ${r.due}, which the register does not list`);
    entries.sort((a, b) => (a.date ?? '9999') < (b.date ?? '9999') ? -1 : (a.date ?? '9999') > (b.date ?? '9999') ? 1 : a.key.localeCompare(b.key));
    const counts = Object.fromEntries(STATUSES.map(s => [s, entries.filter(e => e.status === s).length]));
    return { entries, counts, problems };
}

// ── policies and assets on a day ──────────────────────────────────────────────────────────────────────────────────
/** Each policy's state on `on`: `in-force`, `expiring` (within `soonDays`, no next policy), `expired`, `future`; `documented` when its file is there. */
export function policyStates(company, { on, soonDays = 60, companyPath, exists = () => false }) {
    const soon = addDays(on, soonDays), all = company?.insurance?.policies ?? [];
    return all.map((p, index) => {
        const renewed = all.some(q => q !== p && q.kind === p.kind && q.start <= p.end && q.end > p.end);
        const path = p.file ? resolveRef(companyPath, p.file)?.path ?? null : null;
        return { ...p, index, renewed, documented: !!(path && exists(path)), state: p.start > on ? 'future' : p.end < on ? 'expired' : p.end <= soon && !renewed ? 'expiring' : 'in-force' };
    });
}

/** What needs a person's attention, as `{ text, open? }` items, from what loadGovernance read. */
export function governanceAttention(view) {
    const out = [];
    for (const e of view?.register?.entries ?? []) if (e.status === 'overdue') out.push({ kind: 'overdue', name: e.name, date: e.date });
    for (const s of view?.seats ?? []) if (s.state === 'ending') out.push({ kind: 'seat-ending', name: `${s.title} (${holderName(s.holder)})`, date: s.end });
    for (const p of view?.policies ?? []) if (p.state === 'expiring' || (p.state === 'expired' && !p.renewed)) out.push({ kind: p.state === 'expiring' ? 'policy-expiring' : 'policy-expired', name: `${p.kind} (${p.carrier})`, date: p.end });
    for (const r of view?.resolutions ?? []) if (['unknown', 'open'].includes(r.tally.state)) out.push({ kind: 'resolution-' + r.tally.state, name: r.paper.title ?? r.paper.file, open: r.paper.file });
    return out;
}


/**
 * The dated deadlines this area adds to the company's, in the shape `deadlines()` gives (docs/company-substrate.md
 * § how an area joins): its own obligations, each IP asset's office deadlines and each policy's end, in [from, to].
 */
export function governanceDeadlines(company, catalog, { from, to, companyPath = '' }) {
    const { entries } = complianceRegister({ ...company, entity: null }, catalog, { on: from, from, to, companyPath });
    return entries.filter(e => e.date && ['own', 'ip', 'insurance'].includes(e.source)).map(e => ({
        key: e.key, date: e.date, name: e.name, jurisdiction: e.jurisdiction ?? null, authority: e.authority ?? null, url: e.url ?? null,
        applies: 'yes', note: e.note ?? null, sources: e.sources ?? [], ref: null, source: 'governance',
        ...(e.opens ? { opens: e.opens } : {}), ...(e.graceUntil ? { graceUntil: e.graceUntil } : {})
    }));
}
