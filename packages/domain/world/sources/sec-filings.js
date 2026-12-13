import { json } from './text.js';

/** EDGAR writes acceptanceDateTime with .000: the second is its resolution. */
const ACCEPTED_CLOCK = Object.freeze({ sd: 500 });
import { cik10, secHeaders } from './sec.js';

/** "8-K" → "8-k", "SC 13G/A" → "sc-13g-a": a form as one segment of a dotted class. */
const formSlug = form => form.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-|-$/g, '');

/** The class of a filing: its form, and for an 8-K each item in the order EDGAR gives them. */
export function filingClass(form, items) {
    const list = /^8-K/i.test(form) ? items : [];
    return `sec.filing.${formSlug(form)}${list.map(n => `.item-${n}`).join('')}`;
}

/**
 * How far before `since` a read keeps filings: EDGAR lists a filing soon after it accepts it, but not always in the
 * order it accepted them, so a filing accepted just before the newest one a read saw may appear only at the next read.
 */
const SINCE_SLACK_MS = 7 * 86_400_000;

/**
 * One company's EDGAR filings from its submissions JSON (`filings.recent`: the last 1000 filings or the last year,
 * whichever is more). Key: the accession number. `forms` keeps only those forms, exactly as EDGAR writes them. A read
 * keeps the filings accepted from a week before `since`: a first read starts 30 days back (`start`), or at the
 * source's own `since`, not the whole list (about 500 filings for a large filer, 7 596 companies).
 */
export default {
    id: 'sec-filings',
    describe: 'SEC EDGAR filings of one company (submissions JSON); 8-K items in the class',
    classes: ['sec.filing.*'],
    terms: 'sec',
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '15m',
    start: '30d',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { cik: 'string', forms: 'string[]?' },
    requests({ cik }, { secrets } = {}) {
        return [{ url: `https://data.sec.gov/submissions/CIK${cik10(cik)}.json`, headers: secHeaders(secrets) }];
    },
    parse({ cik, forms }, responses, { since } = {}) {
        const from = since ? Date.parse(since) - SINCE_SLACK_MS : null;
        const keep = forms?.length ? new Set(forms.map(f => f.toUpperCase())) : null;
        const id = cik10(cik), records = [];
        for (const response of responses) {
            const body = json(response), recent = body.filings?.recent;
            if (!recent?.accessionNumber) throw new Error('sec-filings: no filings.recent in the answer');
            recent.accessionNumber.forEach((accession, i) => {
                const form = recent.form[i];
                if (keep && !keep.has(form.toUpperCase())) return;
                if (from !== null && Date.parse(recent.acceptanceDateTime[i]) < from) return;
                const items = (recent.items[i] ?? '').split(',').map(s => s.trim()).filter(s => /^\d+\.\d+$/.test(s));
                const description = recent.primaryDocDescription[i] || null;
                const document = recent.primaryDocument[i] ? `https://www.sec.gov/Archives/edgar/data/${Number(id)}/${accession.replace(/-/g, '')}/${recent.primaryDocument[i]}` : null;
                const shownItems = /^8-K/i.test(form) && items.length ? ` item${items.length > 1 ? 's' : ''} ${items.join(', ')}` : '';
                const sameAsForm = !description || description.toUpperCase().replace(/^FORM\s+/, '') === form.toUpperCase();
                records.push({
                    key: accession,
                    class: filingClass(form, items),
                    at: recent.acceptanceDateTime[i],
                    title: `${body.name} ${form}${shownItems}${sameAsForm ? '' : `: ${description}`} (filed ${recent.filingDate[i]})`,
                    about: `cik:${id}`,
                    data: { cik: id, company: body.name, accession, form, filedAt: recent.acceptanceDateTime[i], filingDate: recent.filingDate[i], reportDate: recent.reportDate[i] || null, items, document, description, size: recent.size[i] },
                    quality: { clock: ACCEPTED_CLOCK },
                });
            });
        }
        return records;
    },
};
