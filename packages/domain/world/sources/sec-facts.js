import { json } from './text.js';
import { cik10, secHeaders } from './sec.js';

/** The facts a company script reads when it names none: revenue, profit, diluted EPS, the balance sheet, share count. */
export const DEFAULT_CONCEPTS = Object.freeze([
    'us-gaap:Revenues',
    'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax',
    'us-gaap:NetIncomeLoss',
    'us-gaap:EarningsPerShareDiluted',
    'us-gaap:Assets',
    'us-gaap:Liabilities',
    'us-gaap:CashAndCashEquivalentsAtCarryingValue',
    'dei:EntityCommonStockSharesOutstanding',
]);
/** Where a concept named without its taxonomy is looked for, in order. */
const TAXONOMIES = ['us-gaap', 'ifrs-full', 'dei', 'srt'];

function lookup(facts, name) {
    const [taxonomy, concept] = name.includes(':') ? name.split(':') : [TAXONOMIES.find(t => facts[t]?.[name]), name];
    const body = taxonomy && facts[taxonomy]?.[concept];
    return body ? { taxonomy, concept, body } : null;
}

/**
 * One company's XBRL facts (EDGAR companyfacts). Every reported value is a record; the same period reported again in a
 * later filing is a new record (the accession is in the key), so a restatement stays beside what it restates.
 */
export default {
    id: 'sec-facts',
    describe: 'SEC XBRL financial facts of one company (companyfacts): revenue, net income, EPS, assets …',
    classes: ['sec.fact.*'],
    terms: 'sec',
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '6h',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { cik: 'string', concepts: 'string[]?' },
    requests({ cik }, { secrets } = {}) {
        return [{ url: `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10(cik)}.json`, headers: secHeaders(secrets) }];
    },
    parse({ cik, concepts = DEFAULT_CONCEPTS }, responses) {
        const id = cik10(cik), records = [], seen = new Set();
        for (const response of responses) {
            const body = json(response);
            for (const name of concepts) {
                const found = lookup(body.facts ?? {}, name);
                if (!found) continue;
                const { taxonomy, concept, body: c } = found;
                for (const [unit, facts] of Object.entries(c.units ?? {})) {
                    for (const f of facts) {
                        const period = f.start ? `${f.start}/${f.end}` : f.end;
                        const key = `${taxonomy}:${concept}:${unit}:${period}:${f.accn}`;
                        if (seen.has(key) || typeof f.val !== 'number') continue;
                        seen.add(key);
                        records.push({
                            key,
                            class: `sec.fact.${concept}`,
                            at: f.end,
                            title: `${body.entityName} ${c.label ?? concept} ${f.fp === 'FY' || !f.fp ? '' : `${f.fp} `}FY${f.fy ?? '?'} (${period}): ${f.val} ${unit}`,
                            about: `cik:${id}`,
                            data: { cik: id, company: body.entityName, taxonomy, concept, label: c.label ?? null, unit, start: f.start ?? null, end: f.end, value: f.val, accession: f.accn, form: f.form, fy: f.fy ?? null, fp: f.fp ?? null, filed: f.filed, frame: f.frame ?? null },
                        });
                    }
                }
            }
        }
        // A later filing that reports another value for the same concept, unit and period restates it: that record is revised.
        const first = new Map();
        for (const r of [...records].sort((a, b) => a.data.filed.localeCompare(b.data.filed))) {
            const period = `${r.data.taxonomy}:${r.data.concept}:${r.data.unit}:${r.data.start ?? ''}/${r.data.end}`;
            if (!first.has(period)) first.set(period, r.data.value);
            else if (first.get(period) !== r.data.value) r.quality = { status: 'revised' };
        }
        return records;
    },
};
