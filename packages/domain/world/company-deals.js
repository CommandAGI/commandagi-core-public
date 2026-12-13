/**
 * A COMPANY'S DEALS: ITS SALES PIPELINE (docs/formats.md § companies, "deals"). A deal is one `<Deal>` element of the
 * company's code: who it is with (`counterparty`: a card ref or a row of `relationships/relationships.csv`), its stage,
 * its worth as the file states it, when it is expected to close, who owns it, where the facts came from, and each
 * stage change as a `<DealMove>` (from, to, when, by whom). This module checks the deals, lays them out by stage with
 * the counterparties the relationships name, weights each open deal by its chance, makes the forecast by expected
 * close month, computes the conversion between stages from the recorded moves, finds the stale deals, and lists what
 * the deals make fall due. Computed on view, never written. Pure: no DOM, no storage, no network.
 *
 * THE RISK-ADJUSTED VALUE. Each open stage has a win probability: the company's `<Pipeline>` lists its open stages in
 * order with theirs, else the defaults below apply. A deal may state its own `probability`, with a
 * `probabilityReason`. The deal's weighted value is its probability × its value. `won` is 1 and `lost` is 0.
 *
 * Amounts of different currencies are never added: every total is by currency. A deal with no value is one whose
 * worth is unknown, never one worth nothing, and every total says how many deals it left out.
 */
import { validDate, parseQuantity, resolveRef, SCALE } from './company.js';

/** The stages, in the order a pipeline shows them, when the company declares no `<Pipeline>`. The last two are closed. */
export const DEAL_STAGES = Object.freeze(['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
export const CLOSED_STAGES = Object.freeze(['won', 'lost']);
/** The default win probability of each open stage, as decimal text (a `<Pipeline>` overrides them). */
export const DEFAULT_PROBABILITIES = Object.freeze({ lead: '0.1', qualified: '0.25', proposal: '0.5', negotiation: '0.75' });
/** Days with no change after which an open deal is stale, when the `<Pipeline>` states no `staleDays`. */
export const DEFAULT_STALE_DAYS = 30;

// company.js imports this module, so SCALE is read when a function runs, not when the module loads.
const one = () => 10n ** BigInt(SCALE);
const text = s => typeof s === 'string' && s.trim().length > 0;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;
const optionalDate = v => v === undefined || v === null || v === '' || validDate(v);
const quantity = v => (v === undefined || v === null || v === '' ? null : parseQuantity(String(v), '.'));
/** A probability as BigInt at SCALE, or null when it is not one (0 to 1). */
const chance = v => { const q = quantity(v); return q !== null && q >= 0n && q <= one() ? q : null; };
const validInstant = s => typeof s === 'string' && INSTANT.test(s) && !Number.isNaN(Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s));

/**
 * The company's stages: its open stages in order, each with its probability (BigInt at SCALE) and whether the file
 * declared it, then `won` and `lost`; and the days after which a deal is stale.
 * → { open: [{ id, label, probability, declared }], ids, declared, staleDays }
 */
export function stagesOf(company) {
    const p = company?.pipeline, listed = Array.isArray(p?.stages) && p.stages.length ? p.stages : null;
    const open = listed
        ? listed.map(s => ({ id: s.id, label: text(s.label) ? s.label : null, probability: chance(s.probability), declared: true }))
        : Object.entries(DEFAULT_PROBABILITIES).map(([id, q]) => ({ id, label: null, probability: chance(q), declared: false }));
    const days = Number(p?.staleDays);
    return { open, ids: [...open.map(s => s.id), ...CLOSED_STAGES], declared: !!listed, staleDays: Number.isInteger(days) && days > 0 ? days : DEFAULT_STALE_DAYS };
}

/** What is wrong with the company's pipeline and deals, each as one sentence; [] when nothing is. */
export function validateDeals(c) {
    const out = [];
    if (c?.pipeline !== undefined) {
        const p = c.pipeline;
        if (!p || typeof p !== 'object' || Array.isArray(p)) out.push('pipeline must be an object.');
        else {
            if (p.staleDays !== undefined && !(Number.isInteger(Number(p.staleDays)) && Number(p.staleDays) > 0)) out.push('pipeline staleDays must be a whole number of days, more than 0.');
            const seen = new Set();
            (Array.isArray(p.stages) ? p.stages : []).forEach((s, i) => {
                const at = `pipeline stage ${i + 1}`;
                if (!text(s?.id) || !ID.test(s.id)) out.push(`${at} id must be lower-case letters, digits and dashes.`);
                else if (CLOSED_STAGES.includes(s.id)) out.push(`${at}: ${s.id} closes every pipeline and is not listed.`);
                else if (seen.has(s.id)) out.push(`${at}: the stage ${s.id} is listed twice.`);
                else seen.add(s.id);
                if (chance(s?.probability) === null) out.push(`${at} probability must be a number from 0 to 1.`);
            });
        }
    }
    if (c?.deals === undefined) return out;
    if (!Array.isArray(c.deals)) return [...out, 'deals must be a list.'];
    const { ids } = stagesOf(c), seen = new Set();
    c.deals.forEach((d, i) => {
        const at = `deal ${i + 1}`;
        if (!d || typeof d !== 'object' || Array.isArray(d)) return void out.push(`${at} must be an object.`);
        if (!text(d.id) || !ID.test(d.id)) out.push(`${at} id must be lower-case letters, digits and dashes.`);
        else if (seen.has(d.id)) out.push(`${at}: the id ${d.id} is used twice.`);
        else seen.add(d.id);
        if (!text(d.title)) out.push(`${at} title must be text.`);
        if (!ids.includes(d.stage)) out.push(`${at} stage must be one of ${ids.join(', ')}.`);
        if (d.value !== undefined && parseQuantity(String(d.value), '.') === null) out.push(`${at} value must be an amount (decimal text or a number).`);
        if (d.value !== undefined && !text(d.currency)) out.push(`${at} names a value and no currency.`);
        for (const k of ['expected', 'closed', 'since']) if (!optionalDate(d[k])) out.push(`${at} ${k} must be a date (YYYY-MM-DD).`);
        if (CLOSED_STAGES.includes(d.stage) && d.expected && d.closed === undefined) out.push(`${at} is ${d.stage} and still expects a close: record the day it closed.`);
        if (d.probability !== undefined && chance(d.probability) === null) out.push(`${at} probability must be a number from 0 to 1.`);
        if (d.probability !== undefined && !text(d.probabilityReason)) out.push(`${at} states its own probability and no probabilityReason: say why.`);
        if (d.probability === undefined && d.probabilityReason !== undefined) out.push(`${at} gives a probabilityReason and no probability.`);
        for (const k of ['counterparty', 'owner', 'source', 'note']) if (d[k] !== undefined && !text(d[k])) out.push(`${at} ${k} must be text.`);
        if (d.moves !== undefined && !Array.isArray(d.moves)) out.push(`${at} moves must be a list.`);
        (Array.isArray(d.moves) ? d.moves : []).forEach((m, j) => {
            const mat = `${at} move ${j + 1}`;
            if (!ids.includes(m?.to)) out.push(`${mat} to must be one of ${ids.join(', ')}.`);
            if (m?.from !== undefined && !ids.includes(m.from)) out.push(`${mat} from must be one of ${ids.join(', ')}.`);
            if (!validInstant(m?.at)) out.push(`${mat} at must be a time (an ISO 8601 instant, or YYYY-MM-DD).`);
        });
    });
    return out;
}

/**
 * Who a deal is with, from the relationships the folder keeps (`readRelationships`): the row whose id or card the
 * deal's `counterparty` names, else the card itself. `{ name, card, relationship, roles, status, publicPage }`;
 * `name` is the counterparty text when nothing names it, and `known` says whether a relationship was found.
 */
export function counterpartyOf(deal, relationships = []) {
    const who = deal?.counterparty;
    if (!text(who)) return null;
    const card = /\.vcf$/i.test(who) ? who : null;
    const r = relationships.find(x => x.id === who || (card && x.card && cardsMatch(x.card, card)));
    if (r) return { known: true, name: r.name ?? r.id, card: r.card ?? card, relationship: r.id, roles: r.roles ?? [], status: r.status ?? null, publicPage: r.publicPage ?? null };
    return { known: false, name: card ? card.split('/').pop().replace(/\.vcf$/i, '') : who, card, relationship: null, roles: [], status: null, publicPage: null };
}
const cardsMatch = (a, b) => a.replace(/^(\.\/|relationships\/)/, '') === b.replace(/^(\.\/|relationships\/)/, '');

/** Σ of the deals' values by currency ({ [currency]: BigInt at SCALE }), and how many deals state no value. */
export function dealTotals(deals) {
    const by = {};
    let unknown = 0;
    for (const d of deals) {
        const q = quantity(d.value);
        if (q === null || !text(d.currency)) { unknown++; continue; }
        by[d.currency] = (by[d.currency] ?? 0n) + q;
    }
    return { by, unknown };
}
/** Σ of the deals' weighted values by currency, and how many deals have no value or no probability. */
function weightedTotals(deals) {
    const by = {};
    let unknown = 0;
    for (const d of deals) {
        if (d.weighted === null) { unknown++; continue; }
        by[d.currency] = (by[d.currency] ?? 0n) + d.weighted;
    }
    return { by, unknown };
}

/**
 * A deal's chance and weighted value: its own probability when it states one, else its stage's (won 1, lost 0).
 * → { probability: BigInt at SCALE | null, from: 'deal' | 'stage' | 'closed', weighted: BigInt at SCALE | null }
 */
export function weightOf(deal, stages) {
    const own = deal.probability !== undefined ? chance(deal.probability) : null;
    const closed = deal.stage === 'won' ? one() : deal.stage === 'lost' ? 0n : null;
    const stage = stages.open.find(s => s.id === deal.stage)?.probability ?? null;
    const probability = closed ?? own ?? stage;
    const from = closed !== null ? 'closed' : own !== null ? 'deal' : 'stage';
    const value = quantity(deal.value);
    return { probability, from, weighted: value !== null && probability !== null && text(deal.currency) ? value * probability / one() : null };
}

/** The stages a deal passed through, oldest first: where it started, then each recorded move's `to`. */
function pathOf(deal) {
    const moves = (Array.isArray(deal.moves) ? deal.moves : []).filter(m => validInstant(m?.at)).slice().sort((a, b) => a.at.localeCompare(b.at));
    if (!moves.length) return [deal.stage];
    return [...(moves[0].from ? [moves[0].from] : []), ...moves.map(m => m.to)];
}

/**
 * The conversion between stages, from the recorded moves: for each open stage, the deals that entered it, how many
 * moved on to a later stage or won, how many were lost from it, and how many are still there; and of those that
 * entered it and closed since, how many were won (to set beside the stage's declared probability).
 * → [{ stage, entered, advanced, lost, still, closed, won }]
 */
export function conversion(deals, stages) {
    const rank = new Map(stages.open.map((s, i) => [s.id, i])), out = stages.open.map(s => ({ stage: s.id, entered: 0, advanced: 0, lost: 0, still: 0, closed: 0, won: 0 }));
    for (const d of deals) {
        const path = pathOf(d);
        for (const row of out) {
            const i = path.indexOf(row.stage);
            if (i < 0) continue;
            row.entered++;
            const next = path[i + 1];
            if (next === undefined) row.still++;
            else if (next === 'lost') row.lost++;
            else if (next === 'won' || (rank.get(next) ?? -1) > rank.get(row.stage)) row.advanced++;
            if (CLOSED_STAGES.includes(d.stage)) { row.closed++; if (d.stage === 'won') row.won++; }
        }
    }
    return out;
}

/** The day a deal last changed: its latest recorded move, else the day it opened; null when neither is stated. */
function lastChangeOf(deal) {
    const days = [...(Array.isArray(deal.moves) ? deal.moves : []).map(m => (validInstant(m?.at) ? m.at.slice(0, 10) : null)), validDate(deal.since) ? deal.since : null].filter(Boolean);
    return days.length ? days.sort().at(-1) : null;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * The open deals' value by the month each is expected to close: raw and weighted, by currency. A deal with no
 * expected close is in the last row, `month: null`. It is a forecast: what is expected, never what happened.
 * → [{ month: 'YYYY-MM' | null, count, totals, weighted }]
 */
export function forecast(rows) {
    const months = new Map();
    for (const d of rows.filter(r => r.open)) {
        const m = validDate(d.expected) ? d.expected.slice(0, 7) : null;
        if (!months.has(m)) months.set(m, []);
        months.get(m).push(d);
    }
    return [...months.entries()].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
        .map(([month, list]) => ({ month, count: list.length, totals: dealTotals(list), weighted: weightedTotals(list) }));
}

/**
 * The pipeline: each stage with its deals (each with its counterparty resolved, its chance and weighted value, its
 * last change and whether it is late or stale), the open, won and lost totals (the open ones weighted too), the
 * forecast by expected close month, the conversion between stages, and the problems. `on` is today (YYYY-MM-DD).
 * → { stages, deals, open: { count, totals, weighted }, won, lost, forecast, conversion, moves, staleDays, declared, problems }
 */
export function pipeline(company, { relationships = [], on } = {}) {
    const problems = validateDeals(company), deals = Array.isArray(company?.deals) ? company.deals : [], st = stagesOf(company);
    const openIds = st.open.map(s => s.id);
    const rows = deals.map((d, i) => {
        const open = openIds.includes(d.stage), last = lastChangeOf(d), quiet = last && on ? daysBetween(last, on) : null;
        return {
            ...d, index: i, counterparty: counterpartyOf(d, relationships), ...weightOf(d, st), open,
            late: !!(on && open && validDate(d.expected) && d.expected < on),
            lastChange: last, quietDays: quiet, stale: open ? (quiet === null ? null : quiet >= st.staleDays) : false,
        };
    });
    const stages = st.ids.map(stage => {
        const list = rows.filter(r => r.stage === stage), s = st.open.find(x => x.id === stage);
        return { stage, label: s?.label ?? null, probability: s ? s.probability : stage === 'won' ? one() : 0n, declared: s?.declared ?? false, deals: list, totals: dealTotals(list), weighted: weightedTotals(list) };
    });
    const open = rows.filter(r => r.open), won = rows.filter(r => r.stage === 'won'), lost = rows.filter(r => r.stage === 'lost');
    return {
        stages, deals: rows,
        open: { count: open.length, totals: dealTotals(open), weighted: weightedTotals(open) },
        won: { count: won.length, totals: dealTotals(won) }, lost: { count: lost.length, totals: dealTotals(lost) },
        forecast: forecast(rows), conversion: conversion(deals, st),
        moves: deals.reduce((n, d) => n + (Array.isArray(d.moves) ? d.moves.length : 0), 0),
        staleDays: st.staleDays, declared: st.declared, problems,
    };
}

/**
 * What the deals make fall due: each open deal's expected close in [from, to], in the shape `deadlines()` returns
 * (docs/company-substrate.md § how an area joins). `ref` is the company file itself: the deal lives in its code.
 */
export function dealDeadlines(company, { from, to, file = null } = {}) {
    const out = [], openIds = stagesOf(company).open.map(s => s.id);
    for (const d of Array.isArray(company?.deals) ? company.deals : []) {
        if (!openIds.includes(d.stage) || !validDate(d.expected) || d.expected < from || d.expected > to) continue;
        out.push({ key: `deal:${d.id}:${d.expected}`, id: `deal-${d.id}`, date: d.expected, name: `${d.title}: expected to close`, jurisdiction: '', jurisdictionName: null, authority: null, url: null, amount: null, note: d.note ?? null, sources: [], applies: 'yes', source: 'deals', ref: file, deal: d.id });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/** The relationships of the folder by the role each plays (`customer`, `supplier`, `investor` …), each role's rows. */
export function relationshipsByRole(relationships = []) {
    const by = new Map();
    for (const r of relationships) for (const role of (r.roles?.length ? r.roles : ['other'])) {
        if (!by.has(role)) by.set(role, []);
        by.get(role).push(r);
    }
    return [...by.entries()].map(([role, rows]) => ({ role, rows })).sort((a, b) => b.rows.length - a.rows.length || a.role.localeCompare(b.role));
}

/** The company file's ref to the relationships folder: the first `relationships/relationships.csv` under its folders
 *  (`files={["./"]}`, the company file's own folder, is every path). */
export function relationshipsFile(company, all = []) {
    const dirs = (company?.files ?? []).map(f => resolveRef('x', f)?.path).filter(p => p !== undefined && p !== null).map(p => (p === '' ? '' : p.replace(/\/?$/, '/')));
    return all.find(p => /(^|\/)relationships\/relationships\.csv$/.test(p) && dirs.some(d => d === './' || d === '' || p.startsWith(d))) ?? null;
}
