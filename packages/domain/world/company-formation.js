/**
 * FORMING, RUNNING AND ENDING A LEGAL ENTITY (docs/company-substrate.md § formation and filings). A company's code
 * records each filing it made or drafted as a typed document (`<Paper kind="filing" file jurisdiction rule status
 * submitted accepted confirmation …/>`, ./company-papers.js) and its registered agent in each place
 * (`<RegisteredAgent jurisdiction name address since/>`); the jurisdiction catalog's `formation` section says
 * what each place asks: the words a name must hold, whether a registered agent is required, and each filing (forming,
 * a tax id, an election, a publication, qualifying as a foreign entity, dissolving, withdrawing) with its authority,
 * fee, fields and sources.
 *
 * From the two this module computes, on view and never written back: the plan (each step, in order, with its state from
 * the files), the foreign qualifications that `operatesIn` calls for, the dissolution steps once `entity.dissolved` is
 * set, and a DRAFT of any filing: a Markdown file whose fields are filled from the company's own files and marked
 * "to fill" where the files do not say.
 *
 * A draft is never submitted, filed or paid by this code or by an agent: the submit step is the owner's, at the
 * authority's own door. Nothing here is legal advice. No secret is written: a draft names where a person enters a tax
 * id of a person (an SSN, an ITIN) on the authority's own form, and never holds one.
 *
 * Pure: no DOM, no storage, no network.
 */
import { validDate, addDays, ymd, parseDate, fileStem, formatQuantity, amountText } from './company.js';
import { jurisdictionChain } from './jurisdictions.js';

export const FILING_KINDS = Object.freeze(['name-reservation', 'formation', 'tax-id', 'election', 'publication', 'annual-report', 'foreign-qualification', 'amendment', 'dissolution', 'withdrawal', 'other']);
/** A filing paper's statuses, in order: a person records `submitted`, then the authority's answer. */
export const FILING_STATUSES = Object.freeze(['draft', 'submitted', 'accepted', 'rejected']);
/** The stage each kind belongs to, in the order a plan lists them. */
const STAGE = { 'name-reservation': 'formation', formation: 'formation', 'tax-id': 'formation', election: 'formation', publication: 'formation', 'foreign-qualification': 'qualification', 'annual-report': 'running', amendment: 'running', dissolution: 'dissolution', withdrawal: 'dissolution', other: 'running' };
const DUE_AFTER = ['formation', 'dissolution'];
/** What a draft's field reads from the files: its id → how (docs/company-substrate.md § the fields of a draft). */
export const FIELD_IDS = Object.freeze(['legal-name', 'trade-name', 'entity-form', 'home-jurisdiction', 'registered-agent', 'purpose', 'authorized-shares', 'incorporator', 'organizer', 'directors', 'officers', 'principal-office', 'mailing-address', 'county-state', 'formation-date', 'fiscal-year-end', 'responsible-party', 'tax-classification', 'llc-members', 'reason', 'employees', 'first-wages', 'activity', 'good-standing', 'business-here', 'dissolution-authorized', 'taxes-paid', 'effective-date', 'signature', 'text']);

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const CODE = /^(XX|[A-Z]{2}(-[A-Z0-9]{1,3}(-[0-9A-Z]{2,6})?)?(-[a-z0-9][a-z0-9-]{0,47})?)$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const web = u => typeof u === 'string' && /^https?:\/\/[^\s]+$/.test(u);
const money = (q, currency = 'USD') => `${formatQuantity(q, 2)} ${currency}`;
/** The company's filings: its papers of kind `filing`. */
export const filingsOf = company => (company?.papers ?? []).filter(x => x?.kind === 'filing');

// ── the company's part ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The problems with a company's filing papers, registered agents and dissolution date, as sentences (empty: valid).
 * Every paper's own fields are ./company-papers.js's to check.
 */
export function validateFormation(c) {
    const out = [];
    if (!plain(c)) return out;
    if (c.entity?.dissolved !== undefined && c.entity?.dissolved !== null && !validDate(c.entity.dissolved)) out.push('entity.dissolved must be a date (YYYY-MM-DD) or null.');
    (c.papers ?? []).forEach((f, i) => {
        if (!plain(f) || f.kind !== 'filing') return;
        const at = `paper ${i + 1} (a filing)`;
        if (!CODE.test(f.jurisdiction ?? '')) out.push(`${at} must name its jurisdiction by code.`);
        if (f.status !== undefined && !FILING_STATUSES.includes(f.status)) out.push(`${at} status must be one of ${FILING_STATUSES.join(', ')}.`);
        for (const k of ['submitted', 'accepted', 'due']) if (f[k] !== undefined && f[k] !== null && f[k] !== '' && !validDate(f[k])) out.push(`${at} ${k} must be a date.`);
        if (f.rule !== undefined && !ID.test(f.rule)) out.push(`${at} rule must be a filing id of the catalog.`);
        if (['submitted', 'accepted', 'rejected'].includes(f.status) && !validDate(f.submitted)) out.push(`${at} is ${f.status}: say the day it was submitted.`);
    });
    if (c.registeredAgents !== undefined) {
        if (!Array.isArray(c.registeredAgents)) out.push('registeredAgents must be a list.');
        else c.registeredAgents.forEach((a, i) => {
            const at = `registered agent ${i + 1}`;
            if (!plain(a)) return void out.push(`${at} must be an object.`);
            if (!CODE.test(a.jurisdiction ?? '')) out.push(`${at} jurisdiction must be a code.`);
            if (!text(a.name)) out.push(`${at} must have a name.`);
            if (a.since !== undefined && a.since !== null && a.since !== '' && !validDate(a.since)) out.push(`${at} since must be a date.`);
        });
    }
    return out;
}

// ── the catalog's part ──────────────────────────────────────────────────────────────────────────────────────────────
function checkSources(sources, where, out) {
    if (!Array.isArray(sources) || !sources.length) return void out.push(`${where} must cite at least one source.`);
    for (const s of sources) if (!plain(s) || !web(s.url) || !text(s.title) || !validDate(s.checked)) out.push(`${where}: each source has a url, a title and a checked date.`);
}
/** The problems of one jurisdiction file's `formation` section (absent: none), as sentences. */
export function validateFormationRules(section, where = 'formation') {
    const out = [];
    if (section === undefined) return out;
    if (!plain(section)) return [`${where} must be an object.`];
    if (section.names !== undefined) {
        const n = section.names;
        if (!plain(n)) out.push(`${where}.names must be an object.`);
        else {
            if (n.designators !== undefined && (!plain(n.designators) || !Object.values(n.designators).every(l => Array.isArray(l) && l.length && l.every(text)))) out.push(`${where}.names.designators maps a form id to the words its name may end with.`);
            if (n.search !== undefined && (!plain(n.search) || !web(n.search.url) || !text(n.search.title))) out.push(`${where}.names.search must have a url and a title.`);
            checkSources(n.sources, `${where}.names`, out);
        }
    }
    if (section.registeredAgent !== undefined) {
        const a = section.registeredAgent;
        if (!plain(a) || typeof a.required !== 'boolean') out.push(`${where}.registeredAgent must say whether one is required.`);
        else checkSources(a.sources, `${where}.registeredAgent`, out);
    }
    if (!Array.isArray(section.filings ?? [])) return [...out, `${where}.filings must be a list.`];
    const seen = new Set();
    for (const f of section.filings ?? []) {
        const at = `${where} filing "${f?.id}"`;
        if (!plain(f)) { out.push(`${where}: every filing must be an object.`); continue; }
        if (!ID.test(f.id ?? '') || seen.has(f.id)) out.push(`${at}: id must be unique lowercase letters, digits and hyphens.`);
        seen.add(f.id);
        if (!FILING_KINDS.includes(f.kind)) out.push(`${at}: kind must be one of ${FILING_KINDS.join(', ')}.`);
        if (!text(f.name)) out.push(`${at} must have a name.`);
        if (!Array.isArray(f.appliesTo) || !f.appliesTo.length || !f.appliesTo.every(text)) out.push(`${at}: appliesTo is ["*"] or a list of form ids.`);
        if (f.origin !== undefined && !['domestic', 'foreign'].includes(f.origin)) out.push(`${at}: origin is domestic or foreign.`);
        if (!text(f.authority)) out.push(`${at} must name its authority.`);
        if (!web(f.url)) out.push(`${at} must have the url where it is submitted.`);
        if (f.fee === undefined) out.push(`${at} must have a fee (null when it varies or was not read).`);
        else if (f.fee !== null && (!plain(f.fee) || !/^[A-Z]{3}$/.test(f.fee.currency ?? '') || (f.fee.fixed === undefined && f.fee.minimum === undefined && !text(f.fee.note)))) out.push(`${at}: fee has a currency and fixed, minimum or a note.`);
        if (!Array.isArray(f.fields) || !f.fields.every(x => plain(x) && FIELD_IDS.includes(x.id) && text(x.label))) out.push(`${at}: each field has an id of ${FIELD_IDS.join(', ')} and a label.`);
        if (f.attach !== undefined && (!Array.isArray(f.attach) || !f.attach.every(text))) out.push(`${at}: attach is a list of what goes with it.`);
        if (f.due !== undefined && (!plain(f.due) || !DUE_AFTER.includes(f.due.after) || !['months', 'days'].some(k => Number.isInteger(f.due[k])))) out.push(`${at}: due is { after: formation | dissolution, months?, days? }.`);
        checkSources(f.sources, at, out);
    }
    return out;
}

/** The `formation` sections of a place and every place above it, nearest first: [{ code, name, section }]. */
function sectionsOf(code, catalog) {
    try { return jurisdictionChain(code, c => catalog[c]).map(j => ({ code: j.code, name: j.name, section: j.formation ?? {}, file: j })); }
    catch { return null; }
}
/** The entity form's record in a place's chain (its name), or null. */
const formOf = (chain, id) => chain?.flatMap(x => x.file.entityForms ?? []).find(f => f.id === id) ?? null;
/** Whether a rule applies to the entity: yes, no, or unknown (the form is not recorded). */
function applies(rule, e) {
    if (rule.appliesTo.includes('*')) return 'yes';
    if (!e.form && !e.taxClassification) return 'unknown';
    return rule.appliesTo.includes(e.form) || rule.appliesTo.includes(e.taxClassification) ? 'yes' : 'no';
}

// ── a name ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Whether a name holds a word the place requires for the entity's form (Delaware: "Inc.", "LLC" …). → { state: ok |
 * missing | unknown, words, search, sources }. Whether the name is free is the registry's to say: `search` is its door.
 */
export function nameCheck(name, form, code, catalog) {
    const chain = sectionsOf(code, catalog), rules = chain?.find(x => x.section.names)?.section.names ?? null;
    const words = rules?.designators?.[form] ?? null, search = rules?.search ?? null, sources = rules?.sources ?? [];
    if (!words) return { state: 'unknown', why: form ? `the catalog does not say what a ${form}'s name must hold in ${code}` : 'the entity form is not recorded', words: null, search, sources };
    const n = ` ${String(name ?? '').toLowerCase().replace(/[,]/g, ' ').replace(/\s+/g, ' ').trim()} `;
    const holds = words.some(w => n.includes(` ${w.toLowerCase()} `) || n.endsWith(` ${w.toLowerCase()} `));
    return { state: holds ? 'ok' : 'missing', words, search, sources };
}

// ── the plan ────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The filing paper a company recorded for a rule, by the rule's id in that place. A filing the catalog does not list
 * names its kind as its rule (`rule="foreign-qualification"`).
 */
const recorded = (company, rule, code) => filingsOf(company).find(f => f.rule === rule.id && (!f.jurisdiction || f.jurisdiction === code)) ?? null;
function dueOf(rule, e) {
    if (!rule.due) return null;
    const from = rule.due.after === 'formation' ? e.formed : e.dissolved;
    if (!validDate(from)) return { unknown: `due after ${rule.due.after}, whose date is not recorded` };
    const d = parseDate(from);
    return { date: addDays(ymd(d.y, d.m + (rule.due.months ?? 0), d.d), rule.due.days ?? 0) };
}
function step(company, e, rule, place, extra = {}) {
    const filing = recorded(company, rule, place.code), a = applies(rule, e), due = dueOf(rule, e);
    let state = filing ? filing.status ?? 'draft' : 'todo';
    if (!filing && rule.kind === 'formation' && validDate(e.formed)) state = 'done';
    if (!filing && rule.kind === 'tax-id' && Object.keys(e.ids ?? {}).some(k => /^(ein|tax-id|fein)$/i.test(k))) state = 'done';
    return {
        key: `${place.code}:${rule.id}`, rule: rule.id, kind: rule.kind, stage: STAGE[rule.kind], name: rule.name, jurisdiction: place.code, jurisdictionName: place.name,
        authority: rule.authority, url: rule.url, fee: rule.fee, note: rule.note ?? null, sources: rule.sources, attach: rule.attach ?? [],
        state, ...(a === 'unknown' ? { applies: 'unknown', why: 'the entity form is not recorded' } : { applies: 'yes' }),
        ...(due?.date ? { due: due.date } : due?.unknown ? { dueUnknown: due.unknown } : {}), filing, ...extra,
    };
}
const OPTIONAL = new Set(['name-reservation']);
/** A step a place calls for that the catalog does not describe: its state is the company's record, else unknown. */
function uncatalogued(company, kind, code, placeName, name, why) {
    const filing = filingsOf(company).find(f => f.rule === kind && f.jurisdiction === code) ?? null;
    return { key: `${code}:${kind}`, kind, stage: STAGE[kind], name, jurisdiction: code, jurisdictionName: placeName, state: filing ? filing.status ?? 'draft' : 'unknown', applies: 'unknown', why, sources: [], attach: [], filing };
}
/**
 * The company's plan: each filing its places ask, in order (forming, qualifying in each place it operates in, then
 * dissolving once `entity.dissolved` is recorded), with each step's state from the company's own record:
 * `todo` (nothing recorded), `draft`, `submitted`, `accepted`, `rejected`, or `done` (the file states the fact it
 * gives: a formation date, a tax id). → { stage, steps, agents, name, problems }.
 */
export function formationPlan(company, catalog) {
    const e = company?.entity, problems = [];
    if (!e) return { stage: 'unknown', steps: [], agents: [], name: null, problems: ['the company names no entity: record where it is formed (or will be) and its form'] };
    const home = sectionsOf(e.jurisdiction, catalog);
    if (!home) return { stage: 'unknown', steps: [], agents: [], name: null, problems: [`jurisdiction "${e.jurisdiction}" is not in the catalog`] };
    const homeCodes = new Set(home.map(x => x.code)), steps = [], seen = new Set();
    const dissolving = validDate(e.dissolved);
    const take = (rule, place, extra) => {
        const k = `${place.code}:${rule.id}`;
        if (seen.has(k) || applies(rule, e) === 'no') return;
        seen.add(k);
        steps.push(step(company, e, rule, place, extra));
    };
    // Forming and dissolving: the domestic rules of the place of formation and the places above it.
    for (const place of home)
        for (const rule of place.section.filings ?? []) {
            if (rule.origin === 'foreign') continue;
            if (STAGE[rule.kind] === 'dissolution' && rule.kind !== 'withdrawal' && !dissolving) continue;
            if (rule.kind === 'withdrawal') continue;
            if (STAGE[rule.kind] === 'running') continue;
            take(rule, place, OPTIONAL.has(rule.kind) ? { optional: true } : {});
        }
    // Qualifying where it operates: the foreign rules of each place outside the place of formation; withdrawing from
    // each once it dissolves.
    const abroad = [];
    for (const code of e.operatesIn ?? []) {
        if (homeCodes.has(code)) continue;
        const chain = sectionsOf(code, catalog);
        if (!chain) { problems.push(`jurisdiction "${code}" is not in the catalog`); continue; }
        const rules = chain.filter(p => !homeCodes.has(p.code)).flatMap(p => (p.section.filings ?? []).filter(r => r.origin === 'foreign').map(r => [r, p]));
        const qualify = rules.filter(([r]) => r.kind === 'foreign-qualification' && applies(r, e) !== 'no');
        if (!qualify.length) steps.push(uncatalogued(company, 'foreign-qualification', code, chain[0].name, `qualify to do business in ${chain[0].name}`, `the catalog lists no qualification filing for a ${e.form ?? 'company'} formed elsewhere`));
        for (const [r, p] of qualify) take(r, p);
        if (dissolving) {
            const withdraw = rules.filter(([r]) => r.kind === 'withdrawal' && applies(r, e) !== 'no');
            for (const [r, p] of withdraw) take(r, p);
            if (!withdraw.length) steps.push(uncatalogued(company, 'withdrawal', code, chain[0].name, `withdraw from ${chain[0].name}`, 'the catalog lists no withdrawal filing for this place'));
        }
        abroad.push(code);
    }
    // A registered agent where a place requires one: the place of formation and each place it qualifies in.
    const agents = [];
    for (const code of [e.jurisdiction, ...abroad]) {
        const chain = sectionsOf(code, catalog), rule = chain?.find(x => x.section.registeredAgent)?.section.registeredAgent;
        if (!rule?.required) continue;
        const agent = (company.registeredAgents ?? []).find(a => a.jurisdiction === code) ?? null;
        agents.push({ jurisdiction: code, jurisdictionName: chain[0].name, state: agent ? 'done' : 'todo', agent, note: rule.note ?? null, sources: rule.sources });
    }
    const order = { formation: 0, qualification: 1, dissolution: 2 };
    steps.sort((a, b) => order[a.stage] - order[b.stage]);
    const formed = validDate(e.formed) || steps.some(s => s.kind === 'formation' && s.state === 'accepted');
    const stage = dissolving ? (steps.filter(s => s.stage === 'dissolution').every(s => s.state === 'accepted' || s.state === 'done') ? 'dissolved' : 'dissolving') : formed ? 'formed' : 'forming';
    return { stage, steps, agents, name: nameCheck(e.name ?? company.name, e.form, e.jurisdiction, catalog), problems };
}

// ── a draft ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const fill = what => `[to fill: ${what}]`;
const fyeMonth = fye => { const m = /^(\d{2})-/.exec(fye ?? ''); return m ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+m[1] - 1] : null; };
const TAX_TYPE = { 'c-corporation': 'Corporation (Form 1120)', 's-corporation': 'Corporation, electing S status (Form 1120-S; file Form 2553)', partnership: 'Partnership', 'disregarded-entity': 'Disregarded entity: a single-member LLC', 'sole-proprietor': 'Sole proprietor' };

/**
 * One field's value from the company's files, or "to fill". `ctx`: { company, place, home, facts, people }. → { value, from }.
 * `from` names the file a value came from (`the company file`, `the cap table`, `the people folder`, `the catalog`).
 */
function fieldValue(field, ctx) {
    const { company, place, home, facts, people } = ctx, e = company.entity ?? {}, active = (people?.engagements ?? []).filter(x => !x.end);
    const file = v => ({ value: v, from: 'the company file' });
    const named = kind => [...new Set(active.filter(x => x.kind === kind).map(x => x.name ?? String(x.person ?? '').replace(/\.vcf$/i, '')))];
    switch (field.id) {
        case 'text': return { value: field.value ?? '', from: 'the catalog' };
        case 'legal-name': return file(e.name || company.name);
        case 'trade-name': return e.name && e.name !== company.name ? file(company.name) : { value: 'none', from: 'the company file' };
        case 'entity-form': { const f = formOf(home, e.form); return f ? { value: f.name, from: 'the catalog' } : { value: fill('the entity form'), from: null }; }
        case 'home-jurisdiction': return { value: `${home?.[0]?.name ?? e.jurisdiction} (${e.jurisdiction})`, from: 'the company file' };
        case 'registered-agent': {
            const a = (company.registeredAgents ?? []).find(x => x.jurisdiction === place.code);
            return a ? file([a.name, a.address].filter(Boolean).join(', ')) : { value: fill(`the registered agent's name and street address in ${place.name}`), from: null };
        }
        case 'purpose': return field.value ? { value: field.value, from: 'the catalog' } : company.about ? file(company.about) : { value: fill('what the company does'), from: null };
        case 'authorized-shares': {
            const classes = facts?.stockClasses?.value;
            if (!classes?.length) return { value: fill('the shares it may issue: each class, its number and par value'), from: null };
            return { value: classes.map(c => `${formatQuantity(c.authorized, 0)} shares of ${c.name}, ${c.par === null ? 'no par value' : `par value ${formatQuantity(c.par, 2)}`}`).join('; '), from: 'the cap table' };
        }
        case 'directors': case 'officers': {
            const list = named(field.id === 'directors' ? 'director' : 'officer');
            return list.length ? { value: list.join(', '), from: 'the people folder' } : { value: fill(`the ${field.id}' names and mailing addresses`), from: null };
        }
        case 'principal-office': case 'mailing-address': return company.postalAddress ? file(company.postalAddress) : { value: fill(field.id === 'principal-office' ? 'the principal office\'s street address' : 'the mailing address'), from: null };
        case 'formation-date': return validDate(e.formed) ? file(e.formed) : { value: fill('the day it was formed'), from: null };
        case 'business-here': return company.about ? file(company.about) : { value: fill(`the business it will do in ${place.name}`), from: null };
        case 'fiscal-year-end': { const m = fyeMonth(e.fiscalYearEnd); return m ? file(m) : { value: fill('the closing month of the accounting year'), from: null }; }
        case 'tax-classification': return TAX_TYPE[e.taxClassification] ? file(TAX_TYPE[e.taxClassification]) : { value: fill('the tax classification'), from: null };
        case 'responsible-party': return { value: '[the owner enters the responsible party\'s name and SSN or ITIN on the authority\'s own form; it is never written here]', from: null };
        case 'reason': return { value: field.value ?? 'Started new business', from: 'the catalog' };
        case 'employees': { const n = active.filter(x => x.kind === 'employee').length; return people ? { value: String(n), from: 'the people folder' } : { value: fill('the most employees expected in the next 12 months'), from: null }; }
        case 'first-wages': { const d = active.filter(x => x.kind === 'employee' && validDate(x.start)).map(x => x.start).sort()[0]; return d ? { value: d, from: 'the people folder' } : { value: fill('the first day wages are paid, or none'), from: null }; }
        case 'activity': return company.about ? file(company.about) : { value: fill('the principal activity'), from: null };
        case 'dissolution-authorized': return validDate(e.dissolved) ? file(e.dissolved) : { value: fill('the day the dissolution was authorized'), from: null };
        case 'effective-date': return { value: field.value ?? 'upon filing', from: field.value ? 'the catalog' : null };
        case 'good-standing': return { value: field.value ?? fill(`a certificate of good standing from ${home?.[0]?.name ?? e.jurisdiction}`), from: field.value ? 'the catalog' : null };
        case 'incorporator': case 'organizer': return { value: fill(`the ${field.id}'s name and mailing address`), from: null };
        case 'county-state': return { value: fill('the county and state of the principal office'), from: null };
        case 'llc-members': return { value: e.form === 'llc' ? fill('the number of members; organized in the United States?') : 'not an LLC', from: e.form === 'llc' ? null : 'the company file' };
        case 'taxes-paid': return { value: fill('that every tax due is paid and every report filed'), from: null };
        case 'signature': return { value: '[signed by a person: the owner signs and submits]', from: null };
        default: return { value: fill(field.label), from: null };
    }
}

/** A Markdown table cell: one line, no pipe. */
const cell = s => String(s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
const sourceLines = sources => (sources ?? []).map(s => `- ${s.title}: ${s.url} (read ${s.checked})`);
const feeText = fee => (fee ? amountText(fee) || fee.note || '' : 'not read here: see the authority');

/** The file a draft is written to: under the matters folder (else the company's own folder), `filings/`. */
export function draftPath(company, name, taken = new Set()) {
    const s = company.standard?.enabled ? company.standard : null, base = (s?.matters ?? (company.files ?? []).find(f => f.endsWith('/')) ?? '').replace(/\/?$/, '/');
    const stem = fileStem(name);
    let path = `${base === '/' ? '' : base}filings/${stem}.md`;
    for (let n = 2; taken.has(path); n++) path = `${base === '/' ? '' : base}filings/${stem} ${n}.md`;
    return path;
}

/**
 * A DRAFT of one filing a plan's step names: `{ path, text, filing }`. `filing` is the paper the company's code gets
 * (`<Paper kind="filing" title file jurisdiction rule status="draft"/>`). `ctx`: { company, catalog, step, facts, people, on, by, taken }.
 * Every field the files settle is filled and says where it came from; the rest says "to fill". It is a draft: it says
 * so on its first lines, names the authority's door, and is never submitted by the one who wrote it.
 */
export function draftFiling({ company, catalog, step: s, facts = {}, people = null, on, by = 'the company app', taken = new Set() }) {
    const e = company.entity ?? {}, home = sectionsOf(e.jurisdiction, catalog), chain = sectionsOf(s.jurisdiction, catalog) ?? [];
    const rule = chain.flatMap(p => p.section.filings ?? []).find(r => r.id === s.rule);
    if (!rule) throw Error(`the catalog has no filing "${s.rule}" for ${s.jurisdiction}`);
    const place = { code: s.jurisdiction, name: chain[0]?.name ?? s.jurisdiction };
    const ctx = { company, place, home, facts, people };
    const rows = rule.fields.map((f, i) => { const v = fieldValue(f, ctx); return `| ${i + 1} | ${cell(f.label)} | ${cell(v.value)} | ${cell(v.from ?? 'a person')} |`; });
    const name = nameCheck(e.name ?? company.name, e.form, s.jurisdiction, catalog);
    const before = [
        ...(rule.kind === 'formation' || rule.kind === 'name-reservation' || rule.kind === 'foreign-qualification'
            ? [name.state === 'missing' ? `- The name "${e.name ?? company.name}" holds none of the words ${place.name} asks for a ${e.form}: ${name.words.join(', ')}.` : name.state === 'ok' ? `- The name holds a word ${place.name} asks for (${name.words.join(', ')}).` : `- Whether the name holds the words ${place.name} asks for is unknown: ${name.why}.`,
                name.search ? `- Whether the name is free is the registry's to say: ${name.search.title}, ${name.search.url}.` : `- Whether the name is free is the registry's to say: ${rule.authority}.`]
            : []),
        `- Read every field; replace each "to fill"; check each value against the authority's current form.`,
        `- A person signs and submits it at ${rule.url}${rule.fee ? `, and pays the fee (${feeText(rule.fee)})` : ''}. Then record it in the company file: status "submitted", the day, and the confirmation the authority gives.`,
    ];
    const lines = [
        `# DRAFT: ${rule.name} (${place.name})`,
        '',
        `> A draft, written by ${by} on ${on} from the company's files and the jurisdiction catalog. It is not filed, not submitted and not paid, and it is not legal advice. The submit step is a person's: ${rule.authority}, ${rule.url}.`,
        '',
        `- Company: ${e.name || company.name} (${e.jurisdiction}${e.form ? `, ${e.form}` : ''})`,
        `- Filing: ${rule.name}, ${rule.kind}${s.due ? `, due ${s.due}` : ''}`,
        `- Authority: ${rule.authority}`,
        `- Fee: ${feeText(rule.fee)}`,
        ...(rule.note ? [`- Note: ${rule.note}`] : []),
        '',
        '## Fields',
        '',
        '| | field | value | from |',
        '|---|---|---|---|',
        ...rows,
        '',
        ...(rule.attach?.length ? ['## Attach', '', ...rule.attach.map(a => `- ${a}`), ''] : []),
        '## Before it is submitted',
        '',
        ...before,
        '',
        '## Sources',
        '',
        ...sourceLines(rule.sources),
        '',
    ];
    const path = draftPath(company, `${place.code} ${rule.name}`, taken);
    return { path, text: lines.join('\n'), filing: { kind: 'filing', title: rule.name, file: path, jurisdiction: place.code, rule: rule.id, status: 'draft' } };
}

/**
 * A DRAFT of a recurring filing (an annual report, a franchise tax), from a deadline that `priced` (./company-filing-taxes.js)
 * carries with its computation: the facts it read, each step of the arithmetic, and the sources. → { path, text, filing }.
 */
export function draftAnnualFiling({ company, entry, facts = {}, on, by = 'the company app', taken = new Set() }) {
    const c = entry.computed, e = company.entity ?? {}, period = entry.date.slice(0, 4);
    const factRows = Object.entries(facts).filter(([, f]) => f && f.value !== undefined).map(([k, f]) => `| ${cell(k)} | ${cell(Array.isArray(f.value) ? f.value.map(x => `${x.name}: ${formatQuantity(x.authorized, 0)}${x.par === null ? '' : ` at ${formatQuantity(x.par, 2)}`}`).join('; ') : typeof f.value === 'bigint' ? formatQuantity(f.value, 2) : String(f.value))} | ${cell(f.from)}${f.note ? ` (${cell(f.note)})` : ''} |`);
    const lines = [
        `# DRAFT: ${entry.name} (${entry.jurisdictionName ?? entry.jurisdiction}), due ${entry.date}`,
        '',
        `> A draft, written by ${by} on ${on} from the company's files and the jurisdiction catalog. It is not filed, not submitted and not paid, and it is not legal or tax advice. The submit step is a person's: ${entry.authority}, ${entry.url}.`,
        '',
        `- Company: ${e.name || company.name} (${e.jurisdiction}${e.form ? `, ${e.form}` : ''})`,
        `- Amount: ${c?.amount !== null && c?.amount !== undefined ? money(c.amount, c.currency) : c?.atMost ? `unknown, at most ${money(c.atMost, c.currency)}` : amountText(entry.amount) || 'unknown'}`,
        ...(entry.note ? [`- Note: ${entry.note}`] : []),
        '',
        '## The facts read',
        '',
        '| fact | value | from |',
        '|---|---|---|',
        ...(factRows.length ? factRows : ['| none | | |']),
        '',
        ...(c ? ['## The computation', '', ...c.lines.map(l => `- ${l.text}: ${money(l.amount, c.currency)}`), ...(c.lacks?.length ? [`- Not known: ${c.lacks.join(', ')}. Give them to compute the amount.`] : []), ...c.notes.map(n => `- ${n}`), ''] : []),
        '## Before it is submitted',
        '',
        '- Check every fact against the books and the cap table at the year\'s end, and the computation against the authority\'s own calculator.',
        `- A person submits it and pays at ${entry.url}. Then record it in the company file: status "submitted", the day, and the confirmation.`,
        '',
        '## Sources',
        '',
        ...sourceLines([...(entry.sources ?? []), ...(c?.sources ?? [])]),
        '',
    ];
    const path = draftPath(company, `${period} ${entry.jurisdiction} ${entry.name}`, taken);
    return { path, text: lines.join('\n'), filing: { kind: 'filing', title: entry.name, file: path, jurisdiction: entry.jurisdiction, rule: entry.id, period, due: entry.date, status: 'draft' } };
}

/** The company with one more filing paper (a draft's record), or with the paper of that file replaced. */
export function withFiling(company, filing) {
    const papers = [...(company.papers ?? [])], at = papers.findIndex(x => x?.kind === 'filing' && x.file === filing.file);
    if (at >= 0) papers[at] = { ...papers[at], ...filing };
    else papers.push(filing);
    return { ...company, papers };
}
