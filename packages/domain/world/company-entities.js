/**
 * A GROUP OF LEGAL ENTITIES (docs/company-substrate.md § entities). Each entity is its own company file, with its own
 * entity, books (hledger) and cap table (OCF). A company names its subsidiaries by ref: `<Subsidiary file ownership
 * since method>`. This module reads the tree those refs make, checks the declared ownership against each subsidiary's
 * cap table, checks the intercompany rule, and consolidates the books. Everything is computed on view; nothing derived
 * is written. Pure: no DOM, no storage, no network.
 *
 * The intercompany rule: a balance between two entities of the group is kept in both journals under an account with
 * the segment `Intercompany:<the other entity's legal name>`. For each pair, the two entities' intercompany balances
 * with each other sum to zero (the balance-sheet accounts and the income accounts each).
 *
 * Fractions are exact integers of 10⁻⁸ (as the books' amounts are): `ownership` "62.5" is 0.625.
 */
import { resolveRef, parseQuantity, validDate, balances, accountType, convert, deadlines } from './company.js';

export const SUBSIDIARY_METHODS = Object.freeze(['full', 'equity', 'cost']);
const ONE = 10n ** 8n;
const HUNDRED = 100n * ONE;
const text = s => typeof s === 'string' && s.trim().length > 0;

/** `n / d` rounded half away from zero. */
function divRound(n, d) {
    const neg = (n < 0n) !== (d < 0n), x = n < 0n ? -n : n, a = d < 0n ? -d : d;
    let r = x / a;
    if ((x % a) * 2n >= a) r += 1n;
    return neg ? -r : r;
}
/** An amount times a fraction (both of 10⁻⁸). */
export const share = (amount, fraction) => divRound(amount * fraction, ONE);
/** A percentage as text ("62.5") → the fraction of 10⁻⁸ (62_500_000n), or null when it is not more than 0 and at most 100. */
export function ownershipFraction(percent) {
    const q = parseQuantity(String(percent ?? '').trim(), '.');
    if (q === null || q <= 0n || q > HUNDRED) return null;
    return q / 100n;
}
/** The consolidation method: the declared one, else by ownership (more than 50 full, 20 or more equity, else cost). */
export function methodOf(sub) {
    if (SUBSIDIARY_METHODS.includes(sub?.method)) return sub.method;
    const f = ownershipFraction(sub?.ownership);
    if (f === null) return null;
    return f > ONE / 2n ? 'full' : f * 5n >= ONE ? 'equity' : 'cost';
}

/** The problems with a company's `subsidiaries` (absent: none), as sentences. */
export function validateSubsidiaries(c) {
    if (c?.subsidiaries === undefined) return [];
    if (!Array.isArray(c.subsidiaries)) return ['subsidiaries must be a list.'];
    const out = [], files = new Set();
    c.subsidiaries.forEach((s, i) => {
        const at = `subsidiary ${i + 1}`;
        if (!s || typeof s !== 'object') return void out.push(`${at} must be an object.`);
        if (!text(s.file)) out.push(`${at} file must be a ref to its company file.`);
        else if (files.has(s.file)) out.push(`${at} names ${s.file} a second time.`);
        else files.add(s.file);
        if (ownershipFraction(s.ownership) === null) out.push(`${at} ownership must be a percentage more than 0 and at most 100 ("100", "62.5").`);
        if (s.since !== undefined && s.since !== null && !validDate(s.since)) out.push(`${at} since must be a date (YYYY-MM-DD).`);
        if (s.method !== undefined && s.method !== null && !SUBSIDIARY_METHODS.includes(s.method)) out.push(`${at} method must be one of ${SUBSIDIARY_METHODS.join(', ')}.`);
    });
    return out;
}

/** An entity's legal name: its `<Entity name>`, else the company's name. */
export const legalName = company => company?.entity?.name || company?.name || null;

/**
 * The tree of entities from the company at `path` down: `load(path)` → Promise<company document | null> (a path in the
 * same drive, from the drive's root). → { entities: [{ path, company, name, parent, ownership, fraction, effective,
 * method, since, depth }], problems }. The first entity is the top (`parent` null, effective 1). A cycle, a file named
 * twice, a file that is missing or declares no company is a problem; the rest of the tree still reads. `above`: a
 * subsidiary's ref may name a file above the top file's folder (the path then starts with `../`; `load` reads it).
 */
export async function readGroup({ path, company = undefined, load, above = false }) {
    const entities = [], problems = [], seen = new Map();
    async function visit(at, parent, sub, effective, depth, stack) {
        const c = depth === 0 && company !== undefined ? company : await load(at).catch(() => null);
        if (!c) return void problems.push(`${at}: no company there`);
        const index = entities.length;
        const fraction = sub ? ownershipFraction(sub.ownership) : ONE;
        entities.push({
            path: at, company: c, name: legalName(c), parent, depth,
            ownership: sub ? sub.ownership : null, fraction, effective, method: sub ? methodOf(sub) : 'top', since: sub?.since ?? null
        });
        seen.set(at, index);
        for (const s of c.subsidiaries ?? []) {
            const r = resolveRef(at, s.file, { above });
            if (!r?.path) { problems.push(`${at}: ${s.file} is not a path in this drive`); continue; }
            if (stack.includes(r.path)) { problems.push(`${at}: ${s.file} is a cycle (it owns a company above it)`); continue; }
            if (seen.has(r.path)) { problems.push(`${at}: ${s.file} is named a second time in the group`); continue; }
            const f = ownershipFraction(s.ownership);
            await visit(r.path, index, s, f === null ? null : effective === null ? null : share(effective, f), depth + 1, [...stack, r.path]);
        }
    }
    await visit(path, null, null, ONE, 0, [path]);
    return { entities, problems };
}

/**
 * The parent's share of a subsidiary's outstanding stock as its cap table (`readCapTable`'s result) says it, by the
 * parent's legal name among the stakeholders → the fraction of 10⁻⁸, or null when the cap table names no such holder
 * or has no stock outstanding.
 */
export function capTableOwnership(cap, parentName) {
    const out = cap?.totals?.outstanding ?? 0n;
    if (!parentName || out === 0n) return null;
    const held = (cap.holders ?? []).filter(h => h.name === parentName).reduce((a, h) => a + h.stock, 0n);
    return held === 0n ? null : divRound(held * ONE, out);
}

/** The group entity's name that an account names after an `Intercompany` or `Investments` segment, or null. */
function counterparty(account, names, word) {
    const segs = String(account).split(':'), i = segs.indexOf(word);
    if (i < 0 || i + 1 >= segs.length) return null;
    const who = segs.slice(i + 1).join(':');
    return names.find(n => n === who || who.startsWith(`${n}:`)) ?? null;
}

/**
 * The group's books consolidated in `base` (docs/company-substrate.md § entities). `entities`: in the order of
 * `readGroup`, each `{ name, journal, method, effective, fraction, parent }` (`journal` from `parseJournal`, or null
 * when the entity keeps none). Balances are as of `to`; revenue, expenses and net income for [from, to]. Signs as a
 * person reads them (liabilities, revenue positive). → {
 *   base, assets, liabilities, netAssets, revenue, expenses, netIncome,
 *   nci: { netAssets, netIncome }, owners: { netAssets, netIncome },
 *   eliminated: [{ entity, account, amount, kind: 'intercompany' | 'investment', with }],
 *   pairs: [{ a, b, balance, income }], investments: [{ holder, of, carried, share, difference }],
 *   equityMethod: [{ name, share }], cost: [name], unpriced: [{ entity, commodity }], noBooks: [name], problems
 * }. Never written to a file.
 */
export function consolidate(entities, { from, to, base }) {
    const names = entities.map(e => e.name).filter(Boolean);
    const out = {
        base, assets: 0n, liabilities: 0n, netAssets: 0n, revenue: 0n, expenses: 0n, netIncome: 0n,
        nci: { netAssets: 0n, netIncome: 0n }, owners: { netAssets: 0n, netIncome: 0n },
        eliminated: [], pairs: [], investments: [], equityMethod: [], cost: [], unpriced: [], noBooks: [], problems: []
    };
    // Each entity's accounts in `base`, with what each account is.
    const read = entities.map(e => {
        if (!e.journal) { out.noBooks.push(e.name); return null; }
        const valued = (per, at) => {
            const v = convert(Object.fromEntries(per), e.journal, { to: at, base });
            for (const c of v.unpriced) if (!out.unpriced.some(u => u.entity === e.name && u.commodity === c)) out.unpriced.push({ entity: e.name, commodity: c });
            return v[base];
        };
        const rows = (bal, at) => [...bal].map(([account, per]) => ({
            account, type: accountType(e.journal, account), amount: valued(per, at),
            ic: counterparty(account, names.filter(n => n !== e.name), 'Intercompany'),
            inv: counterparty(account, names.filter(n => n !== e.name), 'Investments')
        }));
        return { position: rows(balances(e.journal, { to }), to), period: rows(balances(e.journal, { from, to }), to) };
    });
    const isBalanceSheet = t => ['A', 'C', 'L', 'E'].includes(t), isIncome = t => ['R', 'X'].includes(t);
    // Net assets of an entity, its investments in group entities left out (they are replaced by those entities' own).
    const figures = (r, { dropInvestments }) => {
        let assets = 0n, liabilities = 0n, revenue = 0n, expenses = 0n;
        for (const x of r.position) {
            if (dropInvestments && x.inv && (x.type === 'A' || x.type === 'C')) continue;
            if (x.type === 'A' || x.type === 'C') assets += x.amount;
            else if (x.type === 'L') liabilities -= x.amount;
        }
        for (const x of r.period) {
            if (x.type === 'R') revenue -= x.amount;
            else if (x.type === 'X') expenses += x.amount;
        }
        return { assets, liabilities, netAssets: assets - liabilities, revenue, expenses, netIncome: revenue - expenses };
    };
    const full = i => entities[i].method === 'top' || entities[i].method === 'full';
    // The intercompany rule, for every pair of the group that both keep books.
    for (let i = 0; i < entities.length; i++)
        for (let j = i + 1; j < entities.length; j++) {
            if (!read[i] || !read[j]) continue;
            const sum = (other, pick, rows) => rows.filter(x => x.ic === entities[other].name && pick(x.type)).reduce((a, x) => a + x.amount, 0n);
            const balance = sum(j, isBalanceSheet, read[i].position) + sum(i, isBalanceSheet, read[j].position);
            const income = sum(j, isIncome, read[i].position) + sum(i, isIncome, read[j].position);
            const any = [...read[i].position, ...read[j].position].some(x => x.ic === entities[i].name || x.ic === entities[j].name);
            if (!any) continue;
            out.pairs.push({ a: entities[i].name, b: entities[j].name, balance, income });
            if (balance !== 0n) out.problems.push({ key: 'intercompanyBalance', a: entities[i].name, b: entities[j].name, amount: balance });
            if (income !== 0n) out.problems.push({ key: 'intercompanyIncome', a: entities[i].name, b: entities[j].name, amount: income });
        }
    entities.forEach((e, i) => {
        const r = read[i];
        if (e.method === 'cost' || e.effective === null || e.method === null) { if (e.method !== 'top') out.cost.push(e.name); return; }
        if (!r) return;
        const own = figures(r, { dropInvestments: true });
        if (e.method === 'equity') { out.equityMethod.push({ name: e.name, share: share(own.netAssets, e.effective) }); return; }
        if (!full(i)) return;
        // Eliminated: balances with entities that are consolidated in full, and investments in them.
        for (const x of r.position) {
            const other = entities.findIndex(o => o.name === (x.ic ?? x.inv));
            if (other < 0 || !full(other) || x.amount === 0n) continue;
            if (x.ic && isBalanceSheet(x.type)) out.eliminated.push({ entity: e.name, account: x.account, amount: x.amount, kind: 'intercompany', with: x.ic });
            if (x.inv && (x.type === 'A' || x.type === 'C')) {
                out.eliminated.push({ entity: e.name, account: x.account, amount: x.amount, kind: 'investment', with: x.inv });
                const sub = entities[other], subFigures = read[other] ? figures(read[other], { dropInvestments: true }) : null;
                const owned = sub.parent === i && sub.fraction !== null && subFigures ? share(subFigures.netAssets, sub.fraction) : null;
                out.investments.push({ holder: e.name, of: sub.name, carried: x.amount, share: owned, difference: owned === null ? null : x.amount - owned });
            }
        }
        const ic = rows => rows.filter(x => {
            const other = entities.findIndex(o => o.name === x.ic);
            return other >= 0 && full(other);
        });
        let assets = 0n, liabilities = 0n, revenue = 0n, expenses = 0n;
        for (const x of r.position) {
            const gone = (x.ic && ic([x]).length) || (x.inv && entities.some((o, k) => o.name === x.inv && full(k)));
            if (gone) continue;
            if (x.type === 'A' || x.type === 'C') assets += x.amount;
            else if (x.type === 'L') liabilities -= x.amount;
        }
        for (const x of r.period) {
            if (x.ic && ic([x]).length) continue;
            if (x.type === 'R') revenue -= x.amount;
            else if (x.type === 'X') expenses += x.amount;
        }
        out.assets += assets; out.liabilities += liabilities; out.revenue += revenue; out.expenses += expenses;
        // The minority's part of what this entity holds of its own (its investments in the group are counted at theirs).
        if (e.method !== 'top') {
            out.nci.netAssets += own.netAssets - share(own.netAssets, e.effective);
            out.nci.netIncome += own.netIncome - share(own.netIncome, e.effective);
        }
    });
    out.netAssets = out.assets - out.liabilities;
    out.netIncome = out.revenue - out.expenses;
    out.owners = { netAssets: out.netAssets - out.nci.netAssets, netIncome: out.netIncome - out.nci.netIncome };
    return out;
}

/** The account in `entity`'s journal that holds its intercompany balance with `other`, by the side it is on. */
export const intercompanyAccount = (side, other) => `${side === 'receivable' ? 'Assets' : 'Liabilities'}:Intercompany:${other}`;

/**
 * What falls due for each entity of the group, from its own jurisdiction and the places it operates in
 * (`deadlines()` per entity): `entities` from `readGroup`, `catalogOf(entity)` → that entity's catalog (code → file).
 * → [{ entity, path, due, unknown, problems }], in the group's order.
 */
export function groupDeadlines(entities, catalogOf, { from, to, peopleOf = () => null }) {
    return entities.map(e => ({ entity: e.name, path: e.path, ...deadlines(e.company, catalogOf(e), { from, to, people: peopleOf(e) }) }));
}
