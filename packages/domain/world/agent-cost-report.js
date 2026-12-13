/**
 * WHAT A HOST REPORTS OF ITS AGENTS' COST (docs/agent-clis.md § a host's cost report; pure). `GET /agents/cost` runs on
 * a host only, so a host sends the platform one summary per agent per UTC day, and the platform keeps it as a vanilla
 * file of the account's Drive: `hosts/<host id>/agent-cost.csv`. A dashboard opens that file.
 *
 * A row holds numbers and labels only: the day, the agent's id, its harness, its sign-in's label (never a credential),
 * turns, tokens, the cost with how it was found, and the share of the weekly window and of its cap. Never a turn's
 * text: {@link reportRowsOf} reads only these fields, and {@link reportProblem} refuses a row with any other field.
 * The host and the api worker both read this module, so the columns are stated once.
 */

/** The file of a host's report, in the folder `hosts/<host id>/` of the account's Drive. */
export const REPORT_FILE = 'agent-cost.csv';
/** The folder of the hosts' reports, at the account's Drive root. */
export const REPORT_FOLDER = 'hosts';
/** How many UTC days back a report reaches, today included. */
export const REPORT_DAYS = 30;
/** How often a host sends its report when nothing asks for it. */
export const REPORT_EVERY_MS = 6 * 3600_000;

/**
 * The columns, in the file's order. `cost`: measured (the CLI's own figure), estimated (tokens at a list price, or a
 * share of a plan) or unknown. `costWay`: reported, catalog, plan-day, plan-split, plan-window, or unknown. `weeklyUsed`:
 * the rise of the sign-in's weekly window across the agent's turns of the day (a fraction of the window); `weeklyCap`:
 * the usage policy's weekly cap of the sign-in; `capShare`: weeklyUsed of weeklyCap.
 */
export const REPORT_COLUMNS = Object.freeze(['day', 'agent', 'harness', 'signIn', 'turns', 'tokensIn', 'tokensOut', 'tokensCached', 'costUsd', 'cost', 'costWay', 'costWhy', 'weeklyUsed', 'weeklyCap', 'capShare']);
const NUMBERS = new Set(['turns', 'tokensIn', 'tokensOut', 'tokensCached', 'costUsd', 'weeklyUsed', 'weeklyCap', 'capShare']);
const COSTS = new Set(['measured', 'estimated', 'unknown']);
const WAYS = new Set(['reported', 'catalog', 'plan-day', 'plan-split', 'plan-window', 'unknown']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const HARNESS = /^[a-z][a-z0-9-]{0,31}$/;
/** A label a person reads: no line break, no control character. */
const LABEL = /^[^\u0000-\u001f\u007f]{0,200}$/;
/** At most this many rows: 30 days of 200 agents. */
export const REPORT_MAX_ROWS = 6000;

/** How a member cost row (agent-cost.js `memberCosts`) was priced → { cost, costWay, costWhy }. */
function wayOf(r) {
    if (r.spendUsd === null || r.spendUsd === undefined)
        return { cost: 'unknown', costWay: 'unknown', costWhy: r.pricing?.why ?? r.planWhy ?? null };
    if (r.basis === 'api') return r.pricing?.catalog ? { cost: 'estimated', costWay: 'catalog', costWhy: null } : { cost: 'measured', costWay: 'reported', costWhy: null };
    const way = r.basis === 'own turns' ? 'plan-window' : r.basis === 'split' ? 'plan-split' : 'plan-day';
    return { cost: 'estimated', costWay: way, costWhy: r.plan?.name ? `a share of ${r.plan.name}` : null };
}
const round = (x, places) => (typeof x === 'number' && Number.isFinite(x) ? Number(x.toFixed(places)) : null);

/**
 * The report's rows from the member cost rows of each day (pure). `days`: [{ day: 'YYYY-MM-DD', members: memberCosts
 * rows of that day }]. A member with no turn that day has no row. → rows in day, then agent order.
 */
export function reportRowsOf(days) {
    const out = [];
    for (const { day, members } of days ?? []) {
        for (const r of members ?? []) {
            if (!r.turns) continue;
            const weeklyCap = typeof r.caps?.weekly === 'number' ? r.caps.weekly : null;
            const weeklyUsed = r.accountWeekly === null || r.accountWeekly === undefined ? null : round(r.agentWeekly ?? 0, 4);
            out.push({
                day, agent: r.member, harness: r.cli, signIn: r.signIn ?? null, turns: r.turns,
                tokensIn: r.tokens?.input ?? 0, tokensOut: r.tokens?.output ?? 0, tokensCached: r.tokens?.cached ?? 0,
                costUsd: round(r.spendUsd, 6), ...wayOf(r),
                weeklyUsed, weeklyCap, capShare: weeklyUsed !== null && weeklyCap ? round(weeklyUsed / weeklyCap, 4) : null,
            });
        }
    }
    return out.sort((a, b) => (a.day === b.day ? (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0) : a.day < b.day ? -1 : 1));
}

/** Why a row cannot be part of a report, or null (pure). A field outside the columns is refused by name. */
export function reportProblem(row, i = 0) {
    const at = `row ${i + 1}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) return `${at} is not an object`;
    const extra = Object.keys(row).filter(k => !REPORT_COLUMNS.includes(k));
    if (extra.length) return `${at} has ${extra.join(', ')}: a report holds only ${REPORT_COLUMNS.join(', ')} (never a turn's text)`;
    if (!DAY.test(String(row.day))) return `${at}: day is YYYY-MM-DD`;
    if (!ID.test(String(row.agent))) return `${at}: agent is an agent's id`;
    if (!HARNESS.test(String(row.harness))) return `${at}: harness is a CLI's id (claude, codex, gemini …)`;
    for (const k of ['signIn', 'costWhy']) if (row[k] !== null && row[k] !== undefined && (typeof row[k] !== 'string' || !LABEL.test(row[k]))) return `${at}: ${k} is a label of at most 200 characters on one line`;
    for (const k of NUMBERS) if (row[k] !== null && row[k] !== undefined && !(typeof row[k] === 'number' && Number.isFinite(row[k]) && row[k] >= 0)) return `${at}: ${k} is a number of at least 0, or empty`;
    if (!COSTS.has(row.cost)) return `${at}: cost is measured, estimated or unknown`;
    if (!WAYS.has(row.costWay)) return `${at}: costWay is ${[...WAYS].join(', ')}`;
    return null;
}

const cell = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** The report's file text: the header, then one line a row. */
export function reportCsv(rows) {
    return [REPORT_COLUMNS.join(','), ...rows.map(r => REPORT_COLUMNS.map(k => cell(r[k])).join(','))].join('\n') + '\n';
}

/** The cells of a CSV text's lines (quoted cells may hold commas, quotes and line breaks). */
function csvLines(text) {
    const lines = [];
    let line = [], v = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { v += '"'; i++; }
            else if (ch === '"') quoted = false;
            else v += ch;
        }
        else if (ch === '"') quoted = true;
        else if (ch === ',') { line.push(v); v = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            line.push(v); lines.push(line); line = []; v = '';
        }
        else v += ch;
    }
    if (v || line.length) { line.push(v); lines.push(line); }
    return lines.filter(l => l.some(c => c !== ''));
}
/** A report file's rows, read by its header (pure). Empty cells are null; the number columns are numbers. */
export function parseReportCsv(text) {
    const [head, ...lines] = csvLines(String(text ?? ''));
    if (!head) return [];
    return lines.map(cells => Object.fromEntries(head.filter(k => REPORT_COLUMNS.includes(k)).map(k => {
        const s = cells[head.indexOf(k)] ?? '';
        return [k, s === '' ? null : NUMBERS.has(k) ? Number(s) : s];
    })));
}
